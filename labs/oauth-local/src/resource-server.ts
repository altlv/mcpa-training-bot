/**
 * Protected MCP server (OAuth 2.1 resource server) for the OAuth lab.
 * Streamable HTTP, protocol revision 2026-07-28 only.
 *
 * Built from the SDK's own resource-server helpers:
 *   oauthMetadataResponse   serves RFC 9728 Protected Resource Metadata (+ the AS metadata)
 *   requireBearerAuth       401 / 403 with the WWW-Authenticate challenge
 *   OAuthTokenVerifier      ours: signature, issuer, audience, expiry
 *   ctx.http.authInfo       how a tool learns who called it
 *
 * SCOPES
 *   every request           weather:read
 *   tools/call get_alerts   weather:read + weather:alerts   (read from the Mcp-Name header, before
 *                                                            the body is parsed - a 2026-07-28 HTTP feature)
 */
import { createServer } from "node:http";
import {
  McpServer,
  acceptedContent,
  inputRequired,
  OAuthError,
  OAuthErrorCode,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  oauthMetadataResponse,
  requireBearerAuth,
  type AuthInfo,
  type OAuthMetadata,
  type OAuthTokenVerifier,
} from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { z } from "zod";
import { ISSUER, RESOURCE_URL, RS_PORT, SCOPE_ALERTS, SCOPE_READ, authorizationServerMetadata, decodeSignedJwt } from "./shared.js";

const NWS_API_BASE = process.env.NWS_API_BASE ?? "https://api.weather.gov";
const RESOURCE = new URL(RESOURCE_URL);
const RESOURCE_METADATA_URL = getOAuthProtectedResourceMetadataUrl(RESOURCE);

const log = (line: string) => console.error(`RS  ${line}`);

// ---------------------------------------------------------------- token verification

/** Every check a resource server owes the spec, one line each. */
const verifier: OAuthTokenVerifier = {
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const claims = decodeSignedJwt(token);
    if (!claims) throw new OAuthError(OAuthErrorCode.InvalidToken, "token signature is invalid");
    if (claims.iss !== ISSUER) throw new OAuthError(OAuthErrorCode.InvalidToken, `token was issued by ${claims.iss}, not by ${ISSUER}`);
    if (claims.aud !== RESOURCE_URL) throw new OAuthError(OAuthErrorCode.InvalidToken, `token audience is ${claims.aud}, not this server (${RESOURCE_URL})`);
    return {
      token,
      clientId: claims.client_id,
      scopes: claims.scope.split(" ").filter(Boolean),
      expiresAt: claims.exp, // requireBearerAuth refuses tokens past this, and tokens without it
      resource: new URL(claims.aud),
      extra: { sub: claims.sub, iss: claims.iss },
    };
  },
};

/** Scopes needed for one HTTP request, decided from headers alone. */
function requiredScopesFor(mcpMethod: string | null, mcpName: string | null): string[] {
  const scopes = [SCOPE_READ];
  if (mcpMethod === "tools/call" && (mcpName === "get_alerts" || mcpName === "confirm_and_fetch_alerts")) scopes.push(SCOPE_ALERTS);
  return scopes;
}

// ---------------------------------------------------------------- the MCP server itself

/** Shared by the plain tool and the one that asks first - the scope gate is the same for both. */
async function fetchAlerts(stateCode: string) {
  try {
    const response = await fetch(`${NWS_API_BASE}/alerts/active?area=${encodeURIComponent(stateCode)}`, {
      headers: { "User-Agent": "weather-oauth-lab/1.0", Accept: "application/geo+json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      return { content: [{ type: "text" as const, text: `Weather API answered HTTP ${response.status}` }], isError: true };
    }
    const data = (await response.json()) as { features?: Array<{ properties: { event?: string; severity?: string; areaDesc?: string } }> };
    const features = data.features ?? [];
    const text = features.length === 0
      ? `No active alerts for ${stateCode}`
      : features.map((f) => `${f.properties.event ?? "Alert"} (${f.properties.severity ?? "?"}) - ${f.properties.areaDesc ?? ""}`).join("\n");
    return { content: [{ type: "text" as const, text }] };
  } catch (error) {
    return { content: [{ type: "text" as const, text: `Weather API unreachable: ${error instanceof Error ? error.message : error}` }], isError: true };
  }
}

function createProtectedServer(): McpServer {
  const server = new McpServer({ name: "weather-oauth-lab", version: "1.0.0" });

  server.registerTool(
    "whoami",
    {
      title: "Who am I, according to my token",
      description: "Show what the server learned from your access token (never the token itself)",
      inputSchema: z.object({}),
      outputSchema: z.object({
        client_id: z.string().describe("The OAuth client the token was issued to"),
        scopes: z.array(z.string()).describe("Scopes the token carries"),
        audience: z.string().describe("The MCP server the token is bound to (RFC 8707)"),
        subject: z.string().describe("Who approved the consent"),
        expires_at: z.string().describe("Token expiry, ISO 8601"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (_args, ctx) => {
      const auth = ctx.http?.authInfo;
      // Shaped to the declared outputSchema: a request without auth never reaches a handler.
      const summary = {
        client_id: auth?.clientId ?? "",
        scopes: auth?.scopes ?? [],
        audience: auth?.resource?.href ?? "",
        subject: String(auth?.extra?.sub ?? ""),
        expires_at: auth?.expiresAt ? new Date(auth.expiresAt * 1000).toISOString() : "",
      };
      return { content: [{ type: "text" as const, text: JSON.stringify(summary, null, 2) }], structuredContent: summary };
    },
  );

  server.registerTool(
    "get_alerts",
    {
      title: "Active alerts (needs weather:alerts)",
      description: "Active NWS weather alerts for a US state - needs the weather:alerts scope",
      inputSchema: z.object({ state: z.string().length(2).describe("Two-letter state code, e.g. CA") }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ state }) => fetchAlerts(state.toUpperCase()),
  );

  // Elicitation and scopes together: the scope gate answers 403 at the HTTP layer, BEFORE this
  // handler runs - so a client that lacks weather:alerts never even sees the question.
  server.registerTool(
    "confirm_and_fetch_alerts",
    {
      title: "Ask, then fetch alerts (needs weather:alerts)",
      description: "Ask the caller to confirm the state code, then fetch its alerts. Needs the same scope as get_alerts.",
      inputSchema: z.object({ state: z.string().length(2).describe("Two-letter state code, e.g. CA") }),
      annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ state }, ctx) => {
      const stateCode = state.toUpperCase();
      const answer = acceptedContent<{ confirm: boolean }>(ctx.mcpReq.inputResponses, "confirm");
      if (!answer) {
        return inputRequired({
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `Fetch active alerts for ${stateCode}? Your token already carries ${SCOPE_ALERTS}.`,
              requestedSchema: {
                type: "object",
                properties: { confirm: { type: "boolean", title: "Confirm", description: `Fetch alerts for ${stateCode}` } },
                required: ["confirm"],
              },
            }),
          },
        });
      }
      if (!answer.confirm) {
        return { content: [{ type: "text" as const, text: `Not confirmed - nothing fetched for ${stateCode}.` }] };
      }
      return fetchAlerts(stateCode);
    },
  );

  // ---------------------------------------------------------------- resources
  // Without these, resources/list answers "Method not found" and a client's Resources pane
  // looks broken rather than simply empty.

  server.registerResource(
    "scope-map",
    "weather://scopes",
    {
      title: "Which scope each tool needs",
      description: "The scope map this server enforces, and what a client sees when a scope is missing.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{
        uri: uri.href,
        mimeType: "text/markdown",
        text: [
          "# Scopes in this lab",
          "",
          "| Call | Scope required |",
          "|---|---|",
          "| every request to " + RESOURCE_URL + " | `" + SCOPE_READ + "` |",
          "| tools/call get_alerts | `" + SCOPE_READ + "` + `" + SCOPE_ALERTS + "` |",
          "",
          "The scope is decided from the `Mcp-Method` and `Mcp-Name` headers, before the body is parsed.",
          "",
          "A token without the scope gets `403` with `WWW-Authenticate: Bearer error=\"insufficient_scope\"`,",
          "naming the scopes needed. The client then re-authorizes for the union of old and new scopes",
          "(step-up), so nothing already granted is lost.",
          "",
          "Tokens are accepted only when issued by " + ISSUER + " and bound to this server as their audience.",
        ].join("\n"),
      }],
    }),
  );

  // ---------------------------------------------------------------- prompts

  server.registerPrompt(
    "explain_scope_error",
    {
      title: "Explain a scope error",
      description: "Turn a 401 or 403 from this server into an explanation and the next step.",
      argsSchema: z.object({
        challenge: z.string().describe("The WWW-Authenticate header you received, verbatim"),
      }),
    },
    ({ challenge }) => ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: [
            "An MCP server refused my call with this challenge:",
            "",
            challenge,
            "",
            "Read it against the MCP authorization spec and tell me:",
            "1. whether this is authentication (401, no or bad token) or authorization (403, scope)",
            "2. which scopes I must ask for next, quoting the scope parameter",
            "3. where the client discovers the authorization server from here",
            "4. what the client must NOT do (for example, reuse a token issued for another resource)",
            "",
            "Use weather://scopes for this server's scope map.",
          ].join("\n"),
        },
      }],
    }),
  );

  return server;
}


const mcp = createMcpHandler(() => createProtectedServer(), { legacy: "reject" });

const metadataOptions = {
  oauthMetadata: authorizationServerMetadata() as OAuthMetadata,
  resourceServerUrl: RESOURCE,
  scopesSupported: [SCOPE_READ], // the minimum for basic use; weather:alerts is requested by step-up
  resourceName: "Weather (OAuth lab)",
  dangerouslyAllowInsecureIssuerUrl: true, // local lab: the issuer is plain http on 127.0.0.1
};

const handler = {
  async fetch(request: Request): Promise<Response> {
    // 1. Discovery documents are public: a client must be able to read them before it has a token.
    const discovery = oauthMetadataResponse(request, metadataOptions);
    if (discovery) {
      log(`GET ${new URL(request.url).pathname} -> ${discovery.status}`);
      return discovery;
    }

    const url = new URL(request.url);
    if (url.pathname !== RESOURCE.pathname) return new Response("Not found", { status: 404 });

    // 2. Everything at the MCP endpoint needs a token with the right audience and scopes.
    const mcpMethod = request.headers.get("mcp-method");
    const mcpName = request.headers.get("mcp-name");
    const gate = requireBearerAuth({
      verifier,
      requiredScopes: requiredScopesFor(mcpMethod, mcpName),
      resourceMetadataUrl: RESOURCE_METADATA_URL,
    });
    const auth = await gate(request);
    if (auth instanceof Response) {
      log(`${request.method} ${mcpMethod ?? "-"} ${mcpName ?? ""} -> ${auth.status} ${auth.headers.get("www-authenticate") ?? ""}`);
      return auth;
    }

    // 3. Authorized: the MCP handler runs with the verified identity attached.
    const response = await mcp.fetch(request, { authInfo: auth });
    log(`${request.method} ${mcpMethod ?? "-"} ${mcpName ?? ""} client=${auth.clientId} -> ${response.status}`);
    return response;
  },
};

createServer(toNodeHandler(handler)).listen(RS_PORT, "127.0.0.1", () => {
  log(`protected MCP server listening on ${RESOURCE_URL}`);
  log(`  protected resource metadata: ${RESOURCE_METADATA_URL}`);
  log(`  trusts tokens from ${ISSUER}`);
});
