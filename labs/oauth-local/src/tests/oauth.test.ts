/**
 * Wire-contract tests for the OAuth lab: every step of MCP authorization, and every failure
 * the resource server and authorization server must produce.
 *
 * Both servers are spawned on SCRATCH ports (3013 / 3014), so a running lab is never disturbed.
 * The consent page is driven with plain HTTP (GET the form, POST the decision) - no browser.
 *
 * DELIBERATELY NOT COVERED - silence must not read as coverage:
 *  - Client ID Metadata Documents (needs a public https URL to fetch)
 *  - refresh tokens (this AS issues none)
 *  - live NWS calls behind get_alerts (the tests only prove the scope gate lets the call through)
 *  - a real MCP client's OAuth implementation (the Inspector) - exercised by hand
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.AS_PORT = "3014";
process.env.RS_PORT = "3013";
process.env.NWS_API_BASE = "http://127.0.0.1:9"; // nothing listens: get_alerts must not need the internet here

const shared = await import("../shared.js");
const { ISSUER, RESOURCE_URL, OTHER_RESOURCE_URL, signJwt } = shared;

const here = path.dirname(fileURLToPath(import.meta.url));
const REDIRECT_URI = "http://127.0.0.1:3000/api/labs/oauth/callback";
const CLIENT_ID = "wire-view";
const METADATA_URL = "http://127.0.0.1:3013/.well-known/oauth-protected-resource/mcp";

const children: ChildProcess[] = [];

async function waitFor(url: string): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("server never started: " + url);
}

before(async () => {
  for (const file of ["authorization-server.js", "resource-server.js"]) {
    children.push(spawn(process.execPath, [path.join(here, "..", file)], { env: process.env, stdio: ["ignore", "ignore", "pipe"] }));
  }
  await waitFor(`${ISSUER}/.well-known/oauth-authorization-server`);
  await waitFor(METADATA_URL);
});

after(() => {
  for (const child of children) child.kill();
});

// ---------------------------------------------------------------- client helpers

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

type AuthorizeOptions = { scope?: string; resource?: string; grant?: string[]; deny?: boolean; challenge?: string | null; redirectUri?: string };

/** Runs /authorize and the consent decision; returns the redirect the client would receive. */
async function authorize(options: AuthorizeOptions = {}): Promise<{ status: number; location: URL | null; verifier: string }> {
  const { verifier, challenge } = pkce();
  const url = new URL(`${ISSUER}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("redirect_uri", options.redirectUri ?? REDIRECT_URI);
  url.searchParams.set("state", "state-123");
  url.searchParams.set("scope", options.scope ?? "weather:read");
  url.searchParams.set("resource", options.resource ?? RESOURCE_URL);
  if (options.challenge !== null) {
    url.searchParams.set("code_challenge", options.challenge ?? challenge);
    url.searchParams.set("code_challenge_method", "S256");
  }

  const consent = await fetch(url, { redirect: "manual" });
  if (consent.status !== 200) {
    const location = consent.headers.get("location");
    return { status: consent.status, location: location ? new URL(location) : null, verifier };
  }
  const html = await consent.text();
  const requestId = html.match(/name="request_id" value="([^"]+)"/)?.[1];
  assert.ok(requestId, "the consent page must carry a request id");

  const form = new URLSearchParams({ request_id: requestId, decision: options.deny ? "deny" : "approve" });
  for (const scope of options.grant ?? (options.scope ?? "weather:read").split(" ")) form.append("scope", scope);
  const decision = await fetch(`${ISSUER}/authorize/decision`, { method: "POST", body: form, redirect: "manual" });
  const location = decision.headers.get("location");
  return { status: decision.status, location: location ? new URL(location) : null, verifier };
}

/** The token request repeats the resource of the authorization request - a different one is invalid_target. */
async function exchange(code: string, verifier: string, resource: string = RESOURCE_URL) {
  const response = await fetch(`${ISSUER}/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: CLIENT_ID, code_verifier: verifier, resource }),
  });
  return { status: response.status, body: (await response.json()) as any };
}

/** The whole flow: consent + token exchange. */
async function login(options: AuthorizeOptions = {}): Promise<string> {
  const result = await authorize(options);
  const code = result.location?.searchParams.get("code");
  assert.ok(code, "expected an authorization code, got " + result.location);
  const token = await exchange(code, result.verifier, options.resource ?? RESOURCE_URL);
  assert.equal(token.status, 200, JSON.stringify(token.body));
  return token.body.access_token;
}

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "oauth-test", version: "1.0.0" },
  // Declared, or the server MUST refuse to ask (the capability gate the weather lab tests).
  "io.modelcontextprotocol/clientCapabilities": { elicitation: {} },
};

async function mcp(method: string, params: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  // Mcp-Name mirrors params.name (tools/call, prompts/get) OR params.uri (resources/read).
  const mcpName = typeof params.name === "string" ? params.name : typeof params.uri === "string" ? params.uri : null;
  if (mcpName !== null) headers["Mcp-Name"] = mcpName;
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(RESOURCE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
  });
  return { status: response.status, challenge: response.headers.get("www-authenticate") ?? "", body: await response.text() };
}

// ---------------------------------------------------------------- discovery

test("should answer 401 with a resource_metadata challenge when a request carries no token", async () => {
  const reply = await mcp("tools/list", {});
  assert.equal(reply.status, 401);
  assert.match(reply.challenge, /^Bearer /);
  assert.ok(reply.challenge.includes(`resource_metadata="${METADATA_URL}"`), "challenge was: " + reply.challenge);
});

test("should publish protected resource metadata naming this server and its authorization server", async () => {
  const response = await fetch(METADATA_URL);
  assert.equal(response.status, 200);
  const metadata = (await response.json()) as any;
  assert.equal(metadata.resource, RESOURCE_URL);
  assert.deepEqual(metadata.authorization_servers, [ISSUER]);
});

test("should advertise S256 PKCE and the iss response parameter in authorization server metadata", async () => {
  const metadata = (await (await fetch(`${ISSUER}/.well-known/oauth-authorization-server`)).json()) as any;
  assert.equal(metadata.issuer, ISSUER);
  assert.deepEqual(metadata.code_challenge_methods_supported, ["S256"]);
  assert.equal(metadata.authorization_response_iss_parameter_supported, true);
});

// ---------------------------------------------------------------- authorization endpoint

test("should refuse an authorization request without PKCE by redirecting invalid_request", async () => {
  const result = await authorize({ challenge: null });
  assert.equal(result.status, 302);
  assert.equal(result.location?.searchParams.get("error"), "invalid_request");
  assert.equal(result.location?.searchParams.get("iss"), ISSUER, "error redirects carry iss too (RFC 9207)");
});

test("should never redirect to a redirect_uri the client did not register", async () => {
  const result = await authorize({ redirectUri: "https://attacker.example/callback" });
  assert.equal(result.status, 400);
  assert.equal(result.location, null, "an unregistered redirect_uri must not receive a redirect");
});

test("should return code, state and iss when the user approves", async () => {
  const result = await authorize();
  assert.equal(result.status, 302);
  assert.ok(result.location?.searchParams.get("code"));
  assert.equal(result.location?.searchParams.get("state"), "state-123");
  assert.equal(result.location?.searchParams.get("iss"), ISSUER);
});

test("should redirect access_denied when the user denies consent", async () => {
  const result = await authorize({ deny: true });
  assert.equal(result.location?.searchParams.get("error"), "access_denied");
  assert.equal(result.location?.searchParams.get("code"), null);
});

// ---------------------------------------------------------------- token endpoint

test("should reject a wrong PKCE code_verifier with invalid_grant", async () => {
  const result = await authorize();
  const reply = await exchange(result.location!.searchParams.get("code")!, pkce().verifier);
  assert.equal(reply.status, 400);
  assert.equal(reply.body.error, "invalid_grant");
  assert.match(reply.body.error_description, /PKCE/);
});

test("should reject a replayed authorization code with invalid_grant", async () => {
  const result = await authorize();
  const code = result.location!.searchParams.get("code")!;
  assert.equal((await exchange(code, result.verifier)).status, 200);
  const replay = await exchange(code, result.verifier);
  assert.equal(replay.status, 400);
  assert.equal(replay.body.error, "invalid_grant");
});

// ---------------------------------------------------------------- resource server

test("should list tools when the token was issued for this server with its scope", async () => {
  const token = await login();
  const reply = await mcp("tools/list", {}, token);
  assert.equal(reply.status, 200, reply.body);
  assert.match(reply.body, /whoami/);
});

test("should expose the verified identity to the tool through authInfo, never the token", async () => {
  const token = await login();
  const reply = await mcp("tools/call", { name: "whoami", arguments: {} }, token);
  assert.equal(reply.status, 200);
  assert.match(reply.body, /wire-view/);
  assert.match(reply.body, /weather:read/);
  assert.ok(!reply.body.includes(token), "the tool must not echo the access token");
});

test("should refuse a token issued for a different MCP server (audience)", async () => {
  const token = await login({ resource: OTHER_RESOURCE_URL });
  const reply = await mcp("tools/list", {}, token);
  assert.equal(reply.status, 401);
  assert.match(reply.challenge, /invalid_token/);
});

test("should refuse a tampered token", async () => {
  const token = await login();
  const [header, , signature] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ iss: ISSUER, aud: RESOURCE_URL, client_id: CLIENT_ID, scope: "weather:read weather:alerts", sub: "x", iat: 0, exp: 9999999999, jti: "x" })).toString("base64url");
  const reply = await mcp("tools/list", {}, `${header}.${forged}.${signature}`);
  assert.equal(reply.status, 401);
});

test("should refuse a correctly signed token from another issuer", async () => {
  const now = Math.floor(Date.now() / 1000);
  const token = signJwt({ iss: "http://127.0.0.1:9999", sub: "x", aud: RESOURCE_URL, client_id: CLIENT_ID, scope: "weather:read", iat: now, exp: now + 60, jti: "x" });
  const reply = await mcp("tools/list", {}, token);
  assert.equal(reply.status, 401);
});

test("should refuse an expired token", async () => {
  const now = Math.floor(Date.now() / 1000);
  const token = signJwt({ iss: ISSUER, sub: "x", aud: RESOURCE_URL, client_id: CLIENT_ID, scope: "weather:read", iat: now - 120, exp: now - 60, jti: "x" });
  const reply = await mcp("tools/list", {}, token);
  assert.equal(reply.status, 401);
});

test("should answer 403 insufficient_scope naming weather:alerts when the token lacks it", async () => {
  const token = await login({ scope: "weather:read weather:alerts", grant: ["weather:read"] });
  const reply = await mcp("tools/call", { name: "get_alerts", arguments: { state: "CA" } }, token);
  assert.equal(reply.status, 403);
  assert.match(reply.challenge, /insufficient_scope/);
  assert.match(reply.challenge, /weather:alerts/);
  assert.ok(reply.challenge.includes(`resource_metadata="${METADATA_URL}"`));
});

test("should list the scope map as a resource and the scope-error prompt", async () => {
  const token = await login();
  const resources = await mcp("resources/list", {}, token);
  assert.equal(resources.status, 200, resources.body);
  assert.match(resources.body, /weather:\/\/scopes/);

  const read = await mcp("resources/read", { uri: "weather://scopes" }, token);
  assert.match(read.body, /weather:alerts/, "the scope map must name the step-up scope");

  const prompts = await mcp("prompts/list", {}, token);
  assert.equal(prompts.status, 200);
  assert.match(prompts.body, /explain_scope_error/);
});

test("should describe every tool with a title and annotations a client can display", async () => {
  const token = await login();
  const reply = await mcp("tools/list", {}, token);
  const tools = JSON.parse(reply.body).result.tools as any[];
  for (const tool of tools) {
    assert.ok(tool.title, `tool ${tool.name} has no title`);
    assert.ok(tool.annotations, `tool ${tool.name} has no annotations`);
  }
  const whoami = tools.find((tool) => tool.name === "whoami");
  assert.ok(whoami.outputSchema, "whoami promises structured output");
});

test("should return structuredContent from whoami, as its outputSchema promises", async () => {
  const token = await login();
  const reply = await mcp("tools/call", { name: "whoami", arguments: {} }, token);
  const structured = JSON.parse(reply.body).result.structuredContent;
  assert.ok(structured, "a declared outputSchema obliges the server to return structuredContent");
  assert.equal(structured.client_id, CLIENT_ID);
  assert.equal(structured.audience, RESOURCE_URL);
});

test("should refuse the asking tool with insufficient_scope before it ever asks", async () => {
  const token = await login({ scope: "weather:read weather:alerts", grant: ["weather:read"] });
  const reply = await mcp("tools/call", { name: "confirm_and_fetch_alerts", arguments: { state: "CA" } }, token);
  assert.equal(reply.status, 403, "the scope gate runs at the HTTP layer, before the handler");
  assert.match(reply.challenge, /insufficient_scope/);
  assert.match(reply.challenge, /weather:alerts/);
  assert.doesNotMatch(reply.body, /input_required/, "no question is asked to a client that lacks the scope");
});

test("should ask for confirmation once the token carries weather:alerts", async () => {
  const token = await login({ scope: "weather:read weather:alerts" });
  const reply = await mcp("tools/call", { name: "confirm_and_fetch_alerts", arguments: { state: "CA" } }, token);
  assert.equal(reply.status, 200);
  const result = JSON.parse(reply.body).result;
  assert.equal(result.resultType, "input_required");
  assert.ok(result.inputRequests.confirm, "it must ask the caller to confirm");
  assert.match(String(result.inputRequests.confirm.params.message), /CA/);
});

test("should complete the call after the caller confirms", async () => {
  const token = await login({ scope: "weather:read weather:alerts" });
  const reply = await mcp(
    "tools/call",
    {
      name: "confirm_and_fetch_alerts",
      arguments: { state: "CA" },
      inputResponses: { confirm: { action: "accept", content: { confirm: true } } },
    },
    token,
  );
  assert.equal(reply.status, 200);
  const result = JSON.parse(reply.body).result;
  assert.equal(result.resultType, "complete", "answering the question finishes the call");
  // The upstream is unreachable in the suite (NWS_API_BASE points at a dead port), which is
  // itself the proof the handler ran rather than being refused earlier.
  assert.match(String(result.content[0].text), /Weather API|alerts for CA/i);
});

test("should not fetch anything when the caller declines", async () => {
  const token = await login({ scope: "weather:read weather:alerts" });
  const reply = await mcp(
    "tools/call",
    {
      name: "confirm_and_fetch_alerts",
      arguments: { state: "CA" },
      inputResponses: { confirm: { action: "accept", content: { confirm: false } } },
    },
    token,
  );
  const result = JSON.parse(reply.body).result;
  assert.match(String(result.content[0].text), /Not confirmed/i);
});

test("should let the call through after step-up grants weather:alerts", async () => {
  const token = await login({ scope: "weather:read weather:alerts" });
  const reply = await mcp("tools/call", { name: "get_alerts", arguments: { state: "CA" } }, token);
  assert.equal(reply.status, 200, "the scope gate must pass; the tool itself may report the upstream as unreachable");
});
