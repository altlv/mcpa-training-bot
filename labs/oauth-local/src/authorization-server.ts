/**
 * Local OAuth 2.1 authorization server for the MCP OAuth lab.
 *
 * No auth library on purpose: every rule the MCP authorization spec leans on is a few
 * visible lines below, so a failing test or a transcript points at one of them.
 *
 * ENDPOINTS
 *   GET  /.well-known/oauth-authorization-server  RFC 8414 metadata
 *   GET  /authorize                               consent page (PKCE S256 and resource REQUIRED)
 *   POST /authorize/decision                      approve / deny -> redirect with code|error + state + iss
 *   POST /token                                   code + code_verifier -> access token (JWT, aud = resource)
 *   POST /register                                Dynamic Client Registration (deprecated in 2026-07-28)
 *
 * NOT PRODUCTION: in-memory state, no user login (the "user" is whoever presses Approve),
 * HMAC-signed tokens, no refresh tokens.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  AS_PORT,
  ISSUER,
  OTHER_RESOURCE_URL,
  PRE_REGISTERED_CLIENTS,
  RESOURCE_URL,
  SCOPES,
  TOKEN_TTL_SECONDS,
  authorizationServerMetadata,
  signJwt,
} from "./shared.js";

type Client = { client_name: string; redirect_uris: string[] };
type PendingAuthorization = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scopes: string[];
  resource: string;
};
type CodeGrant = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource: string;
  expiresAt: number;
  used: boolean;
};

const registeredClients = new Map<string, Client>(Object.entries(PRE_REGISTERED_CLIENTS));
const pending = new Map<string, PendingAuthorization>();
const codes = new Map<string, CodeGrant>();

/** The MCP servers (resources) this AS issues tokens for. */
const KNOWN_RESOURCES = new Set([RESOURCE_URL, OTHER_RESOURCE_URL]);
const CODE_TTL_MS = 60_000;
const MAX_BODY_BYTES = 64 * 1024;

const log = (line: string) => console.error(`AS  ${line}`);

// ---------------------------------------------------------------- http helpers

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization, mcp-protocol-version",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...CORS });
  res.end(JSON.stringify(body));
}

function oauthError(res: ServerResponse, status: number, error: string, description: string): void {
  log(`  -> ${status} ${error}: ${description}`);
  sendJson(res, status, { error, error_description: description });
}

function redirect(res: ServerResponse, target: URL): void {
  res.writeHead(302, { location: target.href, "cache-control": "no-store" });
  res.end();
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function page(res: ServerResponse, status: number, title: string, bodyHtml: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} - OAuth lab</title>
<style>
  body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f3f6f6;color:#1f2a2a;margin:0;padding:40px 16px}
  main{max-width:520px;margin:0 auto;background:#fff;border-radius:12px;box-shadow:0 4px 18px rgba(0,0,0,.08);padding:28px}
  h1{font-size:1.3rem;margin:0 0 4px} .muted{color:#5f6f6f;font-size:.9rem} code{background:#eef3f3;padding:1px 5px;border-radius:4px}
  fieldset{border:1px solid #d6e0e0;border-radius:8px;margin:18px 0;padding:10px 14px} label{display:block;margin:6px 0}
  .row{display:flex;gap:10px;margin-top:18px} button{font:inherit;padding:9px 18px;border-radius:8px;border:1px solid #0f6b6b;cursor:pointer}
  .approve{background:#0f6b6b;color:#fff} .deny{background:#fff;color:#0f6b6b} .tag{font-size:.75rem;background:#fff3e0;color:#e65100;border-radius:10px;padding:1px 8px}
</style></head><body><main>${bodyHtml}</main></body></html>`);
}

// ---------------------------------------------------------------- clients

/**
 * Client ID Metadata Document: the client_id IS an https URL serving the client's own
 * metadata. Registered and pre-registered clients are looked up locally first.
 */
async function resolveClient(clientId: string): Promise<Client | null> {
  const known = registeredClients.get(clientId);
  if (known) return known;
  if (!clientId.startsWith("https://")) return null;
  try {
    const response = await fetch(clientId, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!response.ok) return null;
    const doc = (await response.json()) as { client_id?: string; client_name?: string; redirect_uris?: unknown };
    // The document must name itself, or any URL could stand in for any client.
    if (doc.client_id !== clientId || !Array.isArray(doc.redirect_uris)) return null;
    return { client_name: doc.client_name ?? clientId, redirect_uris: doc.redirect_uris.map(String) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- endpoints

async function handleAuthorize(res: ServerResponse, url: URL): Promise<void> {
  const q = url.searchParams;
  const clientId = q.get("client_id") ?? "";
  const redirectUri = q.get("redirect_uri") ?? "";
  const client = await resolveClient(clientId);

  // Until the client and its redirect_uri are trusted, errors are shown HERE and never
  // redirected: redirecting to an unverified URI would make this an open redirector.
  if (!client) {
    log(`GET /authorize client=${clientId || "(missing)"} -> 400 unknown client`);
    return page(res, 400, "Unknown client", `<h1>Unknown client</h1><p><code>${escapeHtml(clientId || "(missing)")}</code> is not registered.</p>`);
  }
  if (!client.redirect_uris.includes(redirectUri)) {
    log(`GET /authorize redirect_uri=${redirectUri} -> 400 not registered`);
    return page(res, 400, "Redirect URI not registered", `<h1>Redirect URI not registered</h1><p><code>${escapeHtml(redirectUri || "(missing)")}</code> is not one of this client's redirect URIs.</p>`);
  }

  const state = q.get("state");
  const fail = (error: string, description: string) => {
    const target = new URL(redirectUri);
    target.searchParams.set("error", error);
    target.searchParams.set("error_description", description);
    if (state) target.searchParams.set("state", state);
    target.searchParams.set("iss", ISSUER); // RFC 9207: error responses carry iss too
    log(`GET /authorize -> redirect error=${error}: ${description}`);
    redirect(res, target);
  };

  if (q.get("response_type") !== "code") return fail("unsupported_response_type", "only response_type=code is supported");
  const codeChallenge = q.get("code_challenge");
  if (!codeChallenge || q.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "PKCE is required: code_challenge with code_challenge_method=S256");
  }
  const resource = q.get("resource");
  if (!resource) return fail("invalid_request", "the resource parameter (RFC 8707) is required");
  if (!KNOWN_RESOURCES.has(resource)) return fail("invalid_target", `no tokens are issued for ${resource}`);
  const scopes = (q.get("scope") ?? SCOPES[0]).split(" ").filter(Boolean);
  const unknownScopes = scopes.filter((scope) => !SCOPES.includes(scope));
  if (unknownScopes.length > 0) return fail("invalid_scope", `unknown scope(s): ${unknownScopes.join(" ")}`);

  const requestId = randomUUID();
  pending.set(requestId, { clientId, clientName: client.client_name, redirectUri, state, codeChallenge, scopes, resource });
  log(`GET /authorize client=${clientId} resource=${resource} scope="${scopes.join(" ")}" -> consent page`);

  const checkboxes = scopes
    .map((scope) => `<label><input type="checkbox" name="scope" value="${escapeHtml(scope)}" checked> <code>${escapeHtml(scope)}</code></label>`)
    .join("");
  page(res, 200, "Authorize access", `
    <span class="tag">local OAuth lab</span>
    <h1>Authorize ${escapeHtml(client.client_name)}</h1>
    <p class="muted">client_id <code>${escapeHtml(clientId)}</code></p>
    <p>wants a token for the MCP server<br><code>${escapeHtml(resource)}</code></p>
    <form method="post" action="/authorize/decision">
      <input type="hidden" name="request_id" value="${requestId}">
      <fieldset><legend class="muted">Scopes to grant - untick one to try step-up authorization later</legend>${checkboxes}</fieldset>
      <div class="row">
        <button class="approve" name="decision" value="approve">Approve</button>
        <button class="deny" name="decision" value="deny">Deny</button>
      </div>
    </form>`);
}

async function handleDecision(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const form = new URLSearchParams(await readBody(req));
  const requestId = form.get("request_id") ?? "";
  const entry = pending.get(requestId);
  pending.delete(requestId);
  if (!entry) return page(res, 400, "Request expired", "<h1>This authorization request is unknown or was already answered.</h1>");

  const target = new URL(entry.redirectUri);
  if (entry.state) target.searchParams.set("state", entry.state);
  target.searchParams.set("iss", ISSUER); // RFC 9207: lets the client detect a mix-up between servers

  if (form.get("decision") !== "approve") {
    target.searchParams.set("error", "access_denied");
    target.searchParams.set("error_description", "the user denied the request");
    log("POST /authorize/decision -> denied");
    return redirect(res, target);
  }

  const granted = entry.scopes.filter((scope) => form.getAll("scope").includes(scope));
  if (granted.length === 0) {
    target.searchParams.set("error", "invalid_scope");
    target.searchParams.set("error_description", "no scope was granted");
    return redirect(res, target);
  }

  const code = randomBytes(24).toString("base64url");
  codes.set(code, {
    clientId: entry.clientId,
    redirectUri: entry.redirectUri,
    codeChallenge: entry.codeChallenge,
    scopes: granted,
    resource: entry.resource,
    expiresAt: Date.now() + CODE_TTL_MS,
    used: false,
  });
  target.searchParams.set("code", code);
  log(`POST /authorize/decision -> approved scope="${granted.join(" ")}", code issued`);
  redirect(res, target);
}

async function handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const form = new URLSearchParams(await readBody(req));
  if (form.get("grant_type") !== "authorization_code") {
    return oauthError(res, 400, "unsupported_grant_type", "only authorization_code is supported");
  }
  const code = form.get("code") ?? "";
  const grant = codes.get(code);
  if (!grant) return oauthError(res, 400, "invalid_grant", "unknown authorization code");
  if (grant.used) return oauthError(res, 400, "invalid_grant", "authorization code already used - codes are single-use");
  grant.used = true; // spent on first presentation, even if a later check fails

  if (Date.now() > grant.expiresAt) return oauthError(res, 400, "invalid_grant", "authorization code expired");
  if (form.get("client_id") !== grant.clientId) return oauthError(res, 400, "invalid_grant", "code was issued to a different client");
  if (form.get("redirect_uri") !== grant.redirectUri) return oauthError(res, 400, "invalid_grant", "redirect_uri differs from the authorization request");

  const verifier = form.get("code_verifier") ?? "";
  const computed = createHash("sha256").update(verifier).digest("base64url");
  if (computed !== grant.codeChallenge) {
    return oauthError(res, 400, "invalid_grant", "code_verifier does not match the code_challenge (PKCE)");
  }

  const resource = form.get("resource");
  if (resource && resource !== grant.resource) return oauthError(res, 400, "invalid_target", "resource differs from the authorization request");

  const now = Math.floor(Date.now() / 1000);
  const accessToken = signJwt({
    iss: ISSUER,
    sub: "lab-user",
    aud: grant.resource, // RFC 8707: the token is only good at the server it was requested for
    client_id: grant.clientId,
    scope: grant.scopes.join(" "),
    iat: now,
    exp: now + TOKEN_TTL_SECONDS,
    jti: randomUUID(),
  });
  log(`POST /token client=${grant.clientId} aud=${grant.resource} scope="${grant.scopes.join(" ")}" -> 200 access token`);
  sendJson(res, 200, { access_token: accessToken, token_type: "Bearer", expires_in: TOKEN_TTL_SECONDS, scope: grant.scopes.join(" ") });
}

async function handleRegister(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: { redirect_uris?: unknown; client_name?: unknown };
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return oauthError(res, 400, "invalid_client_metadata", "body must be JSON");
  }
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (redirectUris.length === 0 || redirectUris.some((uri) => !/^https?:\/\//.test(uri))) {
    return oauthError(res, 400, "invalid_redirect_uri", "redirect_uris must be a non-empty list of http(s) URLs");
  }
  const clientId = `dcr-${randomUUID()}`;
  const clientName = typeof body.client_name === "string" ? body.client_name : clientId;
  registeredClients.set(clientId, { client_name: clientName, redirect_uris: redirectUris });
  log(`POST /register -> 201 ${clientId} (Dynamic Client Registration is deprecated in 2026-07-28)`);
  sendJson(res, 201, {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });
}

// ---------------------------------------------------------------- server

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", ISSUER);
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      return res.end();
    }
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
      log("GET /.well-known/oauth-authorization-server -> 200");
      return sendJson(res, 200, authorizationServerMetadata());
    }
    if (req.method === "GET" && url.pathname === "/authorize") return await handleAuthorize(res, url);
    if (req.method === "POST" && url.pathname === "/authorize/decision") return await handleDecision(req, res);
    if (req.method === "POST" && url.pathname === "/token") return await handleToken(req, res);
    if (req.method === "POST" && url.pathname === "/register") return await handleRegister(req, res);
    if (req.method === "GET" && url.pathname === "/") {
      return page(res, 200, "OAuth lab", `<h1>OAuth lab authorization server</h1><p>Metadata: <a href="/.well-known/oauth-authorization-server">/.well-known/oauth-authorization-server</a></p>`);
    }
    sendJson(res, 404, { error: "not_found" });
  } catch (error) {
    oauthError(res, 500, "server_error", error instanceof Error ? error.message : String(error));
  }
});

server.listen(AS_PORT, "127.0.0.1", () => {
  log(`authorization server listening on ${ISSUER}`);
  log(`  issues tokens for ${[...KNOWN_RESOURCES].join(", ")}`);
});
