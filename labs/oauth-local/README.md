# oauth-local — MCP authorization lab (protocol revision 2026-07-28)

**Purpose:** see what MCP authorization looks like on the wire — discovery, consent, PKCE,
the token, and every refusal — without any external identity provider or console.

## What it is

Two small processes on localhost:

| Process | Port | Role | Built from |
|---|---|---|---|
| `src/authorization-server.ts` | 3004 | OAuth 2.1 authorization server: metadata, consent page, token endpoint | plain Node, **no auth library** — every rule is a visible line |
| `src/resource-server.ts` | 3003 | protected MCP server (Streamable HTTP, 2026-07-28 only) | SDK v2: `oauthMetadataResponse`, `requireBearerAuth`, `ctx.http.authInfo` |

Tools: `whoami` (scope `weather:read`) shows what the server verified from your token — it
declares an `outputSchema`, so it returns the same answer as `structuredContent`;
`get_alerts` (scopes `weather:read` + `weather:alerts`) calls the live NWS API.

Resource `weather://scopes` is the scope map this server enforces, and prompt
`explain_scope_error` turns a `401`/`403` challenge into an explanation and the next step —
so the Resources and Prompts panes of a client have something to show instead of
`Method not found`.

**Lab only:** in-memory state, no user login (whoever presses *Approve* is the user), tokens
signed with a shared HMAC key (a real AS signs with a private key and publishes a JWKS).

## Run it

```powershell
cd labs/oauth-local
npm install
npm test          # the whole flow and every refusal, over plain HTTP
npm run mutate    # proves the tests notice each removed security check
npm start         # both servers (or pick "oauth lab · HTTP" on /labs.html - it starts them)
```

On `http://localhost:3000/labs.html` pick **oauth lab · HTTP** and walk the 🔐 groups.
With the Inspector: `npx @modelcontextprotocol/inspector --config labs/mcp-inspector.config.json`
→ `oauth-local-http` (start the lab first with `npm start`).

## The flow

```mermaid
sequenceDiagram
    participant C as Client (the labs page)
    participant B as Browser tab
    participant M as MCP server :3003
    participant A as Authorization server :3004
    C->>M: POST /mcp tools/list (no token)
    M-->>C: 401 WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp", scope="weather:read"
    C->>M: GET protected resource metadata (RFC 9728)
    M-->>C: resource, authorization_servers, scopes_supported
    C->>A: GET /.well-known/oauth-authorization-server (RFC 8414)
    A-->>C: endpoints, S256, iss parameter supported
    C->>B: open /authorize?…&code_challenge&state&resource
    B->>A: consent page → Approve
    A-->>B: 302 to callback ?code&state&iss
    B->>C: callback: check state, check iss (RFC 9207)
    C->>A: POST /token code + code_verifier + resource
    A-->>C: access_token (JWT, aud = http://127.0.0.1:3003/mcp)
    C->>M: POST /mcp + Authorization: Bearer …
    M-->>C: 200
```

## Experiments — one row per shape worth watching

| Do this | What you should see | Which check |
|---|---|---|
| call without a token | `401` + `WWW-Authenticate: Bearer resource_metadata=… scope=…` | resource server |
| read the `resource_metadata` URL | `resource` = the audience, `authorization_servers` = `[http://127.0.0.1:3004]` | RFC 9728 |
| authorize without PKCE | redirect `error=invalid_request` (with `iss`) | AS: PKCE required |
| authorize with an unregistered `redirect_uri` | `400` page, **no redirect** | AS: no open redirector |
| Deny on the consent page | redirect `error=access_denied&state&iss` | AS |
| wrong `code_verifier` | token endpoint `400 invalid_grant` (PKCE) | AS |
| reuse a code | `400 invalid_grant` — single-use | AS |
| token for `http://127.0.0.1:3999/mcp` | token issued, but this server answers `401 invalid_token` | RS: audience (RFC 8707) |
| edit the token payload | `401 invalid_token` — signature | RS |
| untick `weather:alerts`, call `get_alerts` | `403` + `error="insufficient_scope"`, `scope` naming it | RS: per-tool scope |
| authorize again after the 403 | consent asks for the **union** of scopes (step-up) | client |

## Coverage map

| Suite | Covers |
|---|---|
| `src/tests/oauth.test.ts` | discovery documents, the 401 challenge, PKCE required + verified, registered redirect URIs, deny, single-use codes, `state` + `iss` on the redirect, audience, issuer, signature, expiry, `403 insufficient_scope`, step-up passing the gate, `authInfo` reaching the tool without the token |
| `npm run mutate` | removes one check at a time (audience, issuer, per-tool scope, `resource_metadata`, PKCE, single-use codes, redirect registration, `iss`) and requires a failing suite |
| `npm run labs:check` (repo root) | both processes start; the MCP endpoint answers an anonymous call with `401` + `resource_metadata` |

## Not covered — declared, so silence is not read as coverage

- **Client ID Metadata Documents**: implemented in the AS (an `https` client_id is fetched and must name itself) but untested — it needs a public https URL.
- **Dynamic Client Registration** (`POST /register`): implemented, deprecated in 2026-07-28, untested.
- **Refresh tokens, token revocation, OpenID Connect discovery**: not built.
- **The labs page's client flow** (`src/routes/labs.js`): exercised by hand, not by a suite.
- **A real client's OAuth** (the Inspector): by hand only.
- **Live NWS calls** behind `get_alerts`: the suite only proves the scope gate lets the call through.

## Findings worth remembering

- The resource server can decide the required scope **before parsing the body**: 2026-07-28
  Streamable HTTP carries `Mcp-Method` / `Mcp-Name` headers.
- The token request must repeat the authorization request's `resource`; a different one is
  `invalid_target` — found by a failing test whose helper always sent this server's URL.
- `requireBearerAuth` refuses a token without `expiresAt`, so a verifier must always set it.
