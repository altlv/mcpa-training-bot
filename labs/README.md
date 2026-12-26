# Labs — the protocol playground

Each lab isolates **one protocol generation and one transport**, so a transcript can be
read back to the era that produced it. `mcpa-bot` itself stays a single project: the
Express app, the question bank and the shipped (legacy-era) MCP server live where they
always have.

## The labs

| Lab | Era | Transport | Entry point |
|---|---|---|---|
| the shipped server, `src/mcp/server.js` | legacy (`initialize`) | stdio | `node src\mcp\server.js` |
| `labs/weather-modern/` | modern (2026-07-28) | stdio **and** Streamable HTTP | `node build\index.js` · `npm run start:http` |
| `open-meteo` — **not ours**, `https://open-meteo.caseyjhand.com/mcp` ([source](https://github.com/cyanheads/open-meteo-mcp-server)) | modern **and** legacy on one endpoint (dual-era) | remote Streamable HTTP, no auth, global weather via Open-Meteo | nothing to start — pick it on `/labs.html`, or the Inspector config |
| `labs/oauth-local/` | modern (2026-07-28) | Streamable HTTP :3003 **protected by OAuth 2.1**, with its own local authorization server :3004 — no external console | `npm start` in the lab, or pick it on `/labs.html` (starts both) |
| `labs/gmail-draft/` — offline parts run today; **live consent needs a Google Cloud project** (steps, traps and `npm run auth:check` in its README) | modern (2026-07-28) | **Streamable HTTP only**, OAuth 2.1 to Google — no stdio variant, because a Gmail MCP server *is* an HTTP service | `npm run start:http` (port 3002) |

### Two weather servers — and why a 2025 client fails against ours

| | `labs/weather-modern` HTTP :3001 (ours) | `open-meteo` (remote, third-party) |
|---|---|---|
| Protocol revisions | **2026-07-28 only** (`legacy: "reject"`) | 2026-07-28 via `server/discover`, **and** 2025 `initialize` |
| A 2025 client (e.g. the Inspector's default era `legacy`) | `400` + `-32022 Unsupported protocol version: 2025-11-25` — by design | served, with an `Mcp-Session-Id` |
| Upstream | `api.weather.gov` (US only) | `api.open-meteo.com` (global, keyless) |

So "wrong MCP protocol version" against our lab means the **client** speaks 2025: in the
Inspector set *Server Settings → Protocol Era → modern*, or launch with
`labs/mcp-inspector.config.json`, which already pins `protocolEra: "modern"`. Checked
2026-09-15 by probing both endpoints; the remote one can change without notice.

## What each lab demonstrates

Every lab now carries all four primitive kinds, so no pane in a client is ever empty — and each
shows elicitation in a different light. (No counts here on purpose: ask `tools/list`.)

| Lab | Tools | Resources | Prompts | Elicitation / multi-round-trip |
|---|---|---|---|---|
| quiz bot (stdio, legacy) | ✓ | ✓ | ✓ | `quiz_me` — the **legacy** shape: a server→client `elicitation/create` REQUEST, the tool call waiting on your answer |
| `weather-modern` (stdio + HTTP) | ✓ | ✓ | ✓ | one round, two rounds threaded by a sealed `requestState`, and one that never completes |
| `gmail-draft` (HTTP) | ✓ | ✓ | ✓ | `compose_from_template` — asks **which template**, then that template's placeholders: the second schema is built from the first answer |
| `oauth-local` (HTTP) | ✓ | ✓ | ✓ | `confirm_and_fetch_alerts` — the **scope gate answers 403 first**, so a client without `weather:alerts` is never even asked |

The same tool code produces `input_required` over the modern HTTP entries and an
`elicitation/create` request over the legacy stdio ones — the era boundary on one behaviour.
`/labs.html` can answer both: the MRTR helper retries under a new id, and the answer panel
responds to a server-initiated request.

## Driving them from the browser

`npm start` at the repo root, then open http://localhost:3000/labs.html and
switch to **Explore**. The backend
(`src/routes/labs.js`) only ever starts labs from its whitelist:

- **stdio labs** are spawned per session; the page sends `initialize`, waits for the reply,
  then sends `notifications/initialized`
- **HTTP labs** are started on demand when their port is free (an instance already listening
  is reused) and stopped with the session. The page opens with `server/discover`; each POST
  gets the `_meta` envelope plus `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name`, and the
  transcript shows them exactly as sent
- servers are grouped by protocol, 2025 first, easiest first in each group
- the steps are numbered in protocol order: handshake (or OAuth sign-in and `server/discover`),
  lists, calls (arguments pre-filled from the schema, editable before Send), elicitation or
  MRTR, cancellation, then failures — including live NWS 400/404s
- the transcript keeps each response with its request, along with anything the server asked
  meanwhile and every MRTR round. `public/js/lab-exchanges.js` holds the rules
- cancelling works only while a request is running, and only over stdio: over HTTP a client
  cancels by closing the response stream, so there is no message to send
- the page answers what a server asks: the MRTR helper retries under a new id, and a legacy
  `elicitation/create` request opens an answer panel

**The backend earns its trust the same way a lab does.** `npm run test:labs-routes` drives the
real app over HTTP — the whitelist refuses an unknown id and never leaks a command, the modern
envelope and `Mcp-Name` are added, a `401` is paired with the request that caused it, and an
authorization callback is refused when `state` was never issued or `iss` does not match.
`npm run mutate:app` removes one of those rules at a time and requires the suite to notice.

**This README earns its trust the same way.** `npm run test:docs` reads the port table above
back against the lab registry and the doctor, and checks every `/api` path and `.html` page the
live documents name against what `src/server.js` actually mounts. Two of the mutations in
`npm run mutate:app` move the Swagger mount and a lab's port, so a document that quietly stops
matching the code fails a suite instead of misleading a reader.

**Challenge**, the default view, asks you to predict each reply. The verdict is read from what the
server actually sent (`classify()` in `public/js/lab-challenges.js`), never from a stored answer.
`test/lab-challenges.test.js` plays every challenge against the real servers, so an explanation
that stops matching its server fails a suite. The weather half is skipped until that lab is built.
Each challenge lists the exam questions it demonstrates, and the practice exam's answer review
links a missed one straight to it (`/labs.html?challenge=<id>`).

**Not covered there, declared rather than implied:** the Explore half of `public/js/labs.js` (only
`e2e/lab-challenge.spec.js` opens it; its flow buttons are exercised by hand), the Inspector launcher (it shells out to `npx`), the gmail lab through
the backend (it needs real Google tokens), and a full OAuth happy path through the callback
(that needs a human consent click; the failure paths are what the suite pins down).

## Roadmap

| # | Lab | Transport / type | Covers | Status |
|---|---|---|---|---|
| A | `src/mcp/server.js` | stdio, legacy | control model, stdout discipline, capability direction | exists |
| B | `labs/weather-modern` | stdio + HTTP, modern | MRTR vs legacy server-requests, SEP-1303, era boundary, wire tests | built |
| C | same server, HTTP experiments | Streamable HTTP | `MCP-Protocol-Version`, `Mcp-Method`/`Mcp-Name`, `-32020`, no sessions, TTL | covered by `http.test.ts` |
| D | `labs/gmail-draft` | HTTP + OAuth 2.1 (server-side tokens) | OAuth flow, token handling, scope choice, blast radius | built — stage (ii), the MCP resource-server layer, is outstanding |
| E | doc-driven | — | ecosystem: extensions (opt-in both sides), tasks, MCP Apps, Skills, registry | planned |

## Ports

**This table is the single owner of the port list** — `README.md` and `PLAN.md` link here
rather than repeating it, and `test/docs.test.js` fails if it ever disagrees with the lab
registry in `src/routes/labs.js`. A stdio server has no port at all: it owns stdin/stdout.

| Port | Owner |
|---|---|
| 3000 | `mcpa-bot` Express web app |
| 3001 | `labs/weather-modern` (Streamable HTTP) |
| 3002 | `labs/gmail-draft` (Streamable HTTP) |
| 3003 | `labs/oauth-local` — the **resource server** (the MCP endpoint itself) |
| 3004 | `labs/oauth-local` — its **authorization server** (consent, token, metadata) |
| 6274 / 6275 / 6277 | MCP Inspector (UI / sandbox / proxy) — two Inspectors cannot share them |

Selecting the OAuth lab on `/labs.html` starts **both** 3003 and 3004; `npm run labs:check`
reports a port that is already busy instead of starting a second instance behind it.

## How a lab earns trust (adapted from `cc-pw-qe-harness`)

1. **A test proves behaviour.** Assert an observable outcome, never that code ran.
2. **A spec must notice its server failing.** `npm run mutate` breaks one behaviour at a
   time and refuses a suite that still passes. A skipped anchor is a hole too, so it fails.
3. **Exercised against something not written by us** — here: the real protocol on the
   wire, plus the live NWS API by hand (dated, because it can change).
4. **No inventory counts in documentation.** Point at the command instead: `npm test`,
   `npm run mutate`, `tools/list`.
5. **Blind spots declared in the artefact readers look at** — a "Not covered" section in
   each lab README, not a private note.
6. **Name the oracle.** A finding is a claim about *claims*, *internal consistency*, or
   *standards* — otherwise it is an opinion.

## Start-up check — before and after a session

`npm run labs:check` starts every lab and speaks the protocol to it: the shipped legacy
stdio server first, then each lab. Ports are owned per lab, and when a port is **already
held** the doctor does not start a second instance — it probes the running one and reports
whether it still answers. That is how a stale process gets caught instead of silently
shadowing the lab you think you are testing.

## Definition of done for a lab

A lab is finished when (adapted from `cc-pw-qe-harness`):

1. `src/server.ts` holds the definition; one entry file per transport; logs to stderr.
2. Its own folder and its own `package.json` — never shared dependencies across eras.
3. A port claimed in `labs/scripts/check-labs.mjs`, and the lab added to the doctor.
4. Wire-contract tests for every era it serves, with titles that state the behaviour.
5. `npm run mutate` proving those tests notice a fault — a skipped anchor fails the run.
6. A coverage map in the README: which suite covers which era and transport.
7. A "Not covered" section naming what no test exercises.
8. Findings that corrected our notes, each with the oracle that made it visible.

**Not yet at that bar:** the shipped legacy server (`src/mcp/server.js`) has tests but no
mutation check, no coverage map and no "Not covered" section — the next candidate for the
same treatment. Stage (ii) of the OAuth lab — the MCP resource-server layer — is not built.

## Conventions for a new lab

1. Its own folder and its **own `package.json`** — never share dependencies across eras;
   that is how a project starts lying about which SDK it uses.
2. `src/server.ts` = the definition; one entry file per transport.
3. Logs to **stderr**, always.
4. Wire-contract tests that spawn the built server, plus a mutation check.
5. One port, claimed in `labs/scripts/check-labs.mjs` (a stdio lab owns stdin/stdout instead),
   so two labs can never fight over it. A new lab must be added to the doctor.
6. A README with an experiments table and a "Not covered" section.