# weather-modern — MCP lab (protocol era: modern, 2026-07-28)

**Purpose:** see the *correct* wire behaviour of every message shape — and every failure
mode — on the current protocol generation. This is the modern counterpart to the
legacy-era server that ships with `mcpa-bot` itself.

## What it is

- **SDK generation:** `@modelcontextprotocol/server` + `@modelcontextprotocol/node` (v2).
  Deliberately **not** `@modelcontextprotocol/sdk` 1.x, which is the legacy line.
- **One definition, two entries** — which is also what makes the tests possible:
  - `src/server.ts` — `createWeatherServer()`: tools only, no transport, no side effects
  - `src/index.ts` — **stdio**: the host spawns us; stdout is the JSON-RPC channel
  - `src/http.ts` — **Streamable HTTP** on port 3001, `legacy: "reject"` (strict modern:
    2025-era traffic is refused rather than quietly served)
- Tool groups (happy path · MRTR · errors) are mapped at the top of `server.ts`.
- `npm test` — wire-contract tests for **both** eras (see the coverage map below).
- `npm run mutate` — proves those tests would notice a fault, and reports the score.

## Run it

```powershell
npm install
npm test
npm run mutate

# stdio, under the Inspector (set Protocol Era = modern)
npx @modelcontextprotocol/inspector node build\index.js

# Streamable HTTP
npm run start:http          # http://127.0.0.1:3001/mcp
```

## Experiments — one row per shape worth watching

| Call | What you should see |
|---|---|
| `get_alerts` `state:"CA"` | plain result: the live active alerts from `api.weather.gov` |
| `get_forecast` Seattle `47.6062, -122.3321` | plain result: two live upstream calls (`/points` → the gridpoint forecast link it returns) |
| `get_alerts` `state:"ZZ"` | passes our schema (2 letters) but the **real API** answers `400`: a result with `isError:true`, *"Weather API answered HTTP 400: ... enumeration"* — an upstream failure, reported rather than swallowed |
| `get_forecast` London `51.5072, -0.1276` | the real API answers `404 InvalidPoint`: `isError:true`, *"... HTTP 404: Unable to provide data for requested point"* |
| `get_alerts` `state:"California"` | **not** `-32602`: a result with `isError:true`, `"Input validation error: ... exactly 2 characters"` (SEP-1303) |
| `get_alerts` with no arguments | `isError:true`, `"...expected string, received undefined"` |
| unknown tool name | `-32602` `"Tool <name> not found"` — a *protocol* error, unlike the two rows above |
| `always_fails` | `isError:true` — a result the model can read and self-correct from |
| `throws_unexpected` | `isError:true` (not `-32603`), and the session still answers afterwards |
| `confirm_and_fetch_alerts` over **stdio**, `capabilities: {}` | refuses: *"...did not declare the required capability"* — the spec's MUST is enforced |
| `confirm_and_fetch_alerts` over **stdio**, `elicitation` declared | the server emits an **`elicitation/create` request** (server→client, with its own `id`), and the tool call stays pending |
| `confirm_and_fetch_alerts` over **HTTP** | `resultType: "input_required"` with the elicitation embedded in `inputRequests` — MRTR, the modern shape |
| `two_round_forecast` over HTTP | two MRTR rounds threaded by a sealed `requestState` |
| `mrtr_never_completes` | the client gives up at its own round limit (`INPUT_REQUIRED_ROUNDS_EXCEEDED`) |
| HTTP: header/body version disagreement | `400` + `-32020` `HeaderMismatch` (the strict modern endpoint) |
| HTTP: `tools/call` without `Mcp-Name` | `400` + `-32020` naming the missing header |
| HTTP: `GET` / `DELETE` on the endpoint | `405` — no session stream to fetch, nothing to tear down |

## The finding worth the most: one tool, two eras, two wire shapes

Driving `confirm_and_fetch_alerts` over the stdio entry produced, in order:

- with a client that declares **no** elicitation capability → `isError:true`, *"Cannot
  request input 'confirm' (elicitation/create): the client on this 2025-era connection
  did not declare the required capability"*
- with `elicitation` declared → the server sends **`{"method":"elicitation/create","id":0}`**,
  a *server→client request* — the pre-2026-07-28 pattern, still legal in the legacy era
- and `server/discover` on this entry answers **`-32601 Method not found`**, confirming it
  serves the legacy era

Over **HTTP** the same tool returns `resultType: "input_required"` instead. Same tool code,
two protocol generations, two wire shapes — the era boundary visible in one transcript.

## Modern-only rules the tests pinned down

- **`tools/call` over HTTP MUST carry `Mcp-Name`** (sourced from `params.name`). Omit it and
  the server answers `-32020` describing the mismatch exactly — found by a failing test.
- **`MCP-Protocol-Version` MUST be present and MUST match the body's `_meta` value.** A
  disagreement is `-32020`; an absent header is refused outright, because the entry is
  `legacy: "reject"` — no silent fallback to 2025 serving.
- **`GET` and `DELETE` are `405`**: the modern era has no session to fetch or tear down.
- **MRTR** returns `input_required` with a sealed `requestState` — never a server-initiated
  request.

## Corrections to our study notes

Name the oracle that made each one visible (from the cc-pw-qe-harness `oracle-check`):
**Claims** (our docs said otherwise) and **Statutes and standards** (the spec says otherwise).

| Note said | Observed | Basis |
|---|---|---|
| invalid arguments → `-32602` | a result with `isError:true` (SEP-1303) | standards + runtime evidence; `-32602` is the unknown-tool case |
| `throws` → `-32603` internal error | contained as `isError:true`; session survives | standards |
| logging is a server feature | deprecated (SEP-2577); the documented replacement is *log to stderr* | standards |
| `initialize` is the handshake | gone in the modern era: per-request `_meta` + `server/discover`; this stdio entry does not serve it at all | standards |
| the HTTP header set is optional | `Mcp-Name` is REQUIRED on `tools/call`; missing → `-32020` | standards, found by a failing test |

## Primitives this lab exposes

| Primitive | What |
|---|---|
Every tool carries the fields a client displays: `title`, `description`, per-argument
descriptions and `annotations` (hints only — a client MUST NOT trust them unless it trusts the
server). `get_alerts` and `get_forecast` also declare an **`outputSchema`**, which is a
contract: a successful result MUST carry conforming `structuredContent`, and an error result
carries text only. Both halves are asserted by `wire.test.ts` and broken on purpose by
`npm run mutate`.

| Primitive | What |
|---|---|
| **Tools** | `get_alerts`, `get_forecast` — plus the MRTR and error-case tools listed above |
| **Resources** | `weather://alert-severity`, `units`, `alert-types`, `wind-scale`, `coordinates` — static reference text, no network call, **listed two to a page** |
| **Prompts** | `plan_outdoor_activity`, `explain_alert` — expand into messages, run nothing |

The prompts deliberately cite the resources, so a client that reads `weather://alert-severity`
first hands the model the same vocabulary the prompt is asking about. Tools act, resources
inform, prompts compose — three different doors onto the same subject.

## Paging

`resources/list` returns two resources and a `nextCursor`; send that back as `params.cursor` until a
reply has none. The SDK's own handler sends everything at once and ignores any cursor, so
`src/server.ts` replaces it with `src/paging.ts`. Two choices worth knowing:

- **The cursor names the last item sent, not an offset.** With an offset, adding or removing a
  resource between two requests would repeat or skip one.
- **A cursor this server did not issue gets `-32602`**, and that includes an empty string. The spec
  says SHOULD; answering with page one instead would send a client round in circles.

A cursor that is not even a string never reaches our code: SDK 2.0.0 rejects it while parsing, with
`-32603` where `-32602` would fit better. Observed, not tested, because it is not ours to fix.

The other lists fit on one page and still use the SDK's handlers, so they ignore cursors.

## Coverage map — which era is tested where

| Suite | Era | Transport | Covers |
|---|---|---|---|
| `src/tests/wire.test.ts` | legacy (`initialize`) | stdio | stdout discipline, tool inventory, `isError` vs `-32602`, the capability gate, the legacy server-request shape |
| `src/tests/http.test.ts` | **modern (2026-07-28)** | Streamable HTTP, own port | `server/discover` + `supportedVersions`, the `_meta` envelope, `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name`, `-32020`, refusal without a version header, `405` on `GET`/`DELETE`, **MRTR `input_required`**, sealed `requestState`, **paging to the end and refused cursors** |

The stdio entry serves the legacy era, so the modern tests deliberately target `src/http.ts`
and spawn it on a scratch port — a running lab on 3001 is never disturbed.

## Not covered — declared, so silence is not read as coverage

- **Per-request log opt-in**: `_meta["io.modelcontextprotocol/logLevel"]`, and log frames
  riding an SSE response.
- **Mirrored `Mcp-Param-*` headers** (SEP-2243), and `-32020` for a missing *required mirrored*
  header specifically.
- **`subscriptions/listen`** streams and **TTL / caching** semantics (SEP-2549).
- **Live NWS calls**: the tests never touch the network; network paths are exercised by hand.
- **Anything outside Windows + Node 24.**
- Cosmetic: the mutation check's per-mutation detail line depends on Node's reporter format,
  so it may report a verdict without naming the catching test.
- Not yet exercised by a test: the Inspector's own era negotiation (that is the client's side).

## Environment notes

- TypeScript here is **7.x**; the docs were written in the 5.x era and their `tsconfig.json`
  works unchanged.
- `node_modules` is not committed — `npm install` is always step one.
- Ports: **3001** this lab · 3000 the `mcpa-bot` web app · 6274/6275/6277 the Inspector.
- The HMAC key in `server.ts` is a lab placeholder; a real deployment reads it from the
  environment, and every instance that may receive an echoed `requestState` must share it.

## Reference material

`docs/reference/mcp-spec/` — the 2026-07-28 pages (stdio, Streamable HTTP, MRTR,
cancellation, tools, elicitation, deprecated, SEP-2577, Inspector protocol eras) and
`seps/sep-1303-input-validation-errors.md`. Sources: `docs/reference/mcp-spec/SOURCES.md`.