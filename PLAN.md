# MCPA Training Bot — Plan

**Exam:** Sep 18, 2026
**Started:** Aug 13, 2026
**Daily Commitment:** 2+ hours

No inventory counts in this file (questions, tools, tests): they drift within a commit.
Ask the code instead — `npm test`, `tools/list`, `data/QUESTIONS-V2-README.md`.

---

## ✅ Completed

### Phase 1: Quiz Engine (Aug 13-20)
- [x] Express server + API + Swagger UI
- [x] Quiz GUI: tag selection, session, results, tag scoring
- [x] Scoring accuracy (single + multi-select)
- [x] Question letter re-assignment by position

### Phase 2: MCP Server (Aug 21)
- [x] MCP SDK + stdio transport (`src/mcp/server.js` holds the live list of tools, resources, prompts)
- [x] Resources: cheat-sheet, exam-domains, glossary · Prompts: teach-concept, compare
- [x] Test coverage: `npm run test:mcp`

### Phase 3: Teaching Assistant (Aug 22-23)
- [x] Chat service (rule-based, BM25 search, optional AI provider + model switcher)
- [x] Training mode UI (split screen: quiz + chat), instant feedback, quick actions

### Phase 4: Test Quality + Exam Mode (Aug 21 - Sep 12)
- [x] QA audit → fixes → E2E tests (Playwright)
- [x] Practice exam mode (`/exam.html`): 60 questions, 90 min, domain-weighted
- [x] Question bank curated to v2.1 (Sep 12): longest-option and letter bias removed,
      published domain weights — see `data/QUESTIONS-V2-README.md`

### Phase 5b: Study topics (Sep 18)
- [x] The picker offered the bank's raw tags — most of which name a single question, with
      near-duplicates (`transport`/`transports`, `era`/`eras`, `errors`/`error-codes`) — so the
      study menu was longer than the bank itself
- [x] `data/topics.json`: a curated layer *over* the tags, grouped by exam domain, served by
      `/api/topics` and accepted by `/api/quiz/start` as `topics`. Tags stay untouched: search
      and "related questions" still need the precision
- [x] Held to the code: every tag belongs to exactly one topic, no topic is empty, every
      question stays reachable — with mutations that orphan a tag and that stop the filter
      filtering

### Phase 5: Protocol Labs (Sep 15)
- [x] Web wire view `/labs.html`: send messages, watch both directions, per-lab flows
- [x] `labs/weather-modern`: stdio + Streamable HTTP, **live NWS API**, upstream errors as `isError:true`
- [x] `labs/gmail-draft`: HTTP + OAuth 2.1 to Google (live consent shelved, see below)
- [x] Cheat sheet corrected: tool-argument validation → `isError:true` (SEP-1303)

---

## 🎯 To the exam (Sep 16-18)

- [ ] Sep 16 — practice exam; review every miss with Training Mode's tutor
- [ ] Sep 16 — walk the Protocol Lab once per lab: lifecycle → lists → invoke → failures
- [ ] Sep 17 — second practice exam (target 80%+), weak areas only, cheat sheet read-through
- [ ] Sep 18 — light review, EXAM 🎯

---

## 🛠 Setup & Run (localhost, in *your own* terminal)

Everything binds to `127.0.0.1` / `localhost`. Start long-running processes (web app, MCP
server, Inspector) in **your own terminal**: a process started by an agent session may be
reaped when that session ends, leaving a stale tab that answers *"connection refused"*.

1. **Prerequisites** — Node v18+ (v24 recommended); working dir = repo root.
2. **Install** — `npm install` at the root; for the labs also `npm install` inside
   `labs/weather-modern` (and `labs/gmail-draft` if used). Without it nothing starts.
3. **Content** — `data/questions/*.json`, `docs/learning-notes/EXAM-CHEAT-SHEET.md`.
   `.env` is optional (`Copy-Item .env.sample .env`); without keys the chat is rule-based.
4. **Spec index** — `npm run build:specs` (fetches the JSON-RPC and MCP specs; needs
   internet; `data/spec-index.json` is gitignored). Required by `/api/specs` and its tests.
5. **Smoke tests** — `npm run test:data`, `npm run test:mcp`, `npm run labs:check`.
6. **Web app** — `npm start` → http://localhost:3000 (exam `/`, `/exam.html`,
   training `/training.html`, protocol lab `/labs.html`, Swagger `/api-docs`).
7. **Inspector (optional)** — `npx @modelcontextprotocol/inspector node src/mcp/server.js`,
   or all labs at once: `npx @modelcontextprotocol/inspector --config labs/mcp-inspector.config.json`.
8. **Full sweep** — `npm test` **with the web app already running** (the chat and exam suites
   speak to port 3000; without it they fail `ECONNREFUSED`). It includes
   `test/labs-routes.test.js`, which drives the Protocol Lab backend over HTTP and starts real
   labs, and `test/docs.test.js`, which holds these documents to the code;
   `npm run mutate:app` proves those tests bite;
   each lab has its own `npm test` + `npm run mutate`; `npm run test:all` adds Playwright E2E.

### Gotchas
- **Missing `node_modules`** → the MCP server exits with
  `Cannot find module '@modelcontextprotocol/sdk/server/mcp.js'`; the Inspector shows it as
  *"command output pipes did not close after 1s"*.
- **"Connection refused" in the Inspector** = its own proxy (6277) died; relaunch it.
- **A child process inherits `PORT`** — the labs route passes each HTTP lab its own port.
- `npx` fetches the Inspector and Playwright on demand; neither is in `package.json`.
- Ports are listed in one place only: `labs/README.md` → **Ports** (the web app owns 3000).

---

## 🔬 Labs

Goal: see *correct* wire behaviour, one message shape at a time, plus the failure modes —
on both protocol generations. Details and standards: `labs/README.md`.

| Lab | Era | Transport | On `/labs.html` |
|---|---|---|---|
| `src/mcp/server.js` (the quiz bot's own server) | legacy (`initialize`) | stdio | `mcpa shipped server` |
| `labs/weather-modern` | legacy over stdio, modern (2026-07-28) over HTTP | stdio + Streamable HTTP :3001 | both entries; HTTP started on demand |
| `open-meteo` (remote, not ours) | dual-era: 2026-07-28 + 2025 | Streamable HTTP, public, no auth | `open-meteo (remote Streamable HTTP)` |
| `labs/oauth-local` | modern | Streamable HTTP :3003 + local OAuth AS :3004 | `oauth lab · HTTP` — walk the 🔐 groups |
| `labs/gmail-draft` | modern | Streamable HTTP :3002 + OAuth 2.1 to Google | tests and tools run offline; **live consent needs a configured Google Cloud project** — steps and traps in `labs/gmail-draft/README.md`, checked by `npm run auth:check` |

A 2025 client against our strict :3001 lab gets `-32022 Unsupported protocol version` — by
design. In the Inspector pick Protocol Era `modern` (its default is `legacy`), or use the
open-meteo server, which serves both eras.

**Findings that corrected our notes** (basis: *claims* + *standards* oracles):
- invalid tool arguments → `isError:true` result (SEP-1303), not `-32602`
- unknown tool: v2 SDK → `-32602` protocol error; **SDK 1.x → `isError:true` whose text says -32602**
- a thrown tool error is contained as `isError:true` (not `-32603`); the session survives
- logging is deprecated (SEP-2577); the documented replacement is *log to stderr*
- the modern era has no `initialize`: per-request `_meta` + optional `server/discover`;
  over HTTP `Mcp-Name` mirrors `params.name` **or** `params.uri`, and a notification gets `202`
- an upstream API failure belongs in `isError:true` with the upstream status — a plain
  "failed to retrieve" text reads to the model like a successful empty answer
- **our own servers were thin where a client looks** (audited against a third-party server,
  Sep 18): no `title`, no `annotations`, no `outputSchema` anywhere, and the OAuth lab
  answered `Method not found` for `resources/list` and `prompts/list`. All filled in; a
  declared `outputSchema` obliges the server to return matching `structuredContent`, so both
  live weather tools and `whoami` now do, with tests and mutations holding them to it

### Failure catalogue (from the original sidequest)

| Failure | Where it is proven |
|---|---|
| Tool fails → `isError:true` | weather `wire.test.ts`; lab page |
| Invalid / missing arguments → `isError:true` | weather `wire.test.ts`; lab page (both SDKs) |
| Real upstream 400 / 404 → `isError:true` | weather `wire.test.ts` (fake NWS) + live on the lab page |
| Unknown tool / resource / prompt | weather `wire.test.ts`; lab page |
| `console.log` on stdout corrupts the channel | weather `wire.test.ts` + mutation |
| Header/body version mismatch → `-32020` | weather `http.test.ts` |
| Server exits mid-session | ❌ not covered |
| Handler never answers → client timeout | ❌ not covered |

### Open todos

- [ ] **Shipped server lab treatment** — failure tests for `src/mcp/server.js`, a mutation
      check, a "Not covered" section (the two ❌ rows above belong here)
- [ ] **Decide on logging in the shipped server** — it advertises the deprecated `logging`
      capability; keep as a labelled demo of a deprecated feature, or remove
- [x] **Docs audit** (Sep 18) — `ARCHITECTURE.md` rewritten around processes and boundaries
      (no file trees, no counts); the Swagger path corrected everywhere; `labs/README.md` made
      the single owner of the port table; superseded documents banner-marked HISTORICAL;
      `test/docs.test.js` now holds ports, documented paths and the no-counts rule to the code
- [ ] **gmail live consent — SHELVED 2026-09-15.** Google answers `403 access_denied` until the
      account is added under *Audience → Test users*. Console friction, not our code
- [x] **OAuth against a LOCAL authorization server** (Sep 15) — `labs/oauth-local`: consent,
      PKCE, `401` + `WWW-Authenticate`, RFC 9728 metadata, audience, `403 insufficient_scope`
      + step-up; drivable step by step on `/labs.html`, tested and mutation-checked
- [ ] **Client sample** (`labs/weather-client`) — CLI over stdio and HTTP printing each stage
- [ ] **gmail recipient allowlist** (`DRAFT_TO_ALLOWLIST`) with its own test + mutation
- [ ] **`labs:check` on port 3000** — report the PID of a stale `node src/server.js`

### Proven by a suite that would notice it breaking

- every lab: tools, resources, prompts and an elicitation/MRTR sample, each with `npm run mutate`
- every server's definition fields (title, description, annotations; `outputSchema` where
  structured output is promised, with `structuredContent` to match)
- the Protocol Lab backend (`npm run test:labs-routes` + `npm run mutate:app`): the command
  whitelist, the modern envelope, `Mcp-Name` from `params.name` **or** `params.uri`, a `401`
  paired with its request, and the callback's `state` / `iss` checks
- two documented facts (`npm run test:docs`): every port a lab reserves appears in the port
  table and nowhere else invents one, and every `/api` path and `.html` page named in the live
  documents is actually mounted or present. `npm run mutate:app` moves the Swagger mount and a
  lab's port to prove those tests bite

### Not proven (claims nobody has checked yet)

- `public/js/labs.js` itself: no DOM tests, exercised by hand
- whether the docs' *prose* still describes the design — `test/docs.test.js` checks ports,
  paths and counts, and no test can check a paragraph
- the Inspector launcher endpoint: it shells out to `npx`, so a test would download the Inspector
- the gmail lab through the page backend, and its live Google round trip
- per-request log opt-in, mirrored `Mcp-Param-*` headers, `subscriptions/listen`, TTL/caching
- the gmail lab's live Google round trip and its MCP authorization layer
- the Inspector's own era negotiation (client side) — done by hand only
- `auth:check` (gmail preflight) — human-run, not in a suite
- live NWS calls are exercised by hand on the lab page; the suite uses a fake NWS on purpose

---

## 🎓 Tutor elevation (after the exam)

**Where it stands (assessed Sep 18, oracle: *claims* — the product's own wording against its
observed behaviour).** The chat is a **study assistant**, not a tutor, and the docs and the
training UI now say so. It retrieves well and responds to the message in front of it. It has no
learner model, no goal, no tools and no follow-through: `explainAnswer` returns the same text
whether you ask *"why is this correct"* or *"why is **A** wrong"*, and the rule-based path never
reads the conversation history it stores.

Measured on the current bank, to be re-measured after each step:

| Symptom | Where |
|---|---|
| `**Related concepts:**` printed with no bullets (only `cheat-sheet` hits render under it) | `chatService.explainAnswer` |
| *"What concept is this testing?"* reduced to a tag list plus a domain line (kebab-case tags vs prose cheat sheet) | `chatService.identifyConcept` → `searchCheatSheetLegacy` |
| every message dials Ollama first when no provider is configured, then falls back | `modelConfig.getActiveProvider` fallback + `chatService.getAIClient` |
| a follow-up ("give me an example of that") is searched literally | `chatService.processMessage`, rule-based branch |
| a misconception stated as fact is answered with material, never a correction | `searchAndExplain` |

### The idea

**The agentic pieces already exist — on the wrong side of a boundary.** `get_weak_areas`,
`get_questions_by_tag`, `get_similar_questions` and `quiz_me` (which already elicits an answer
mid-call) live in `src/mcp/server.js`; the chat lives in `chatService.js`; they do not talk. The
elevation is to make **the chat service an MCP client of this project's own server** — which is
also the most on-theme thing this repo could build, and gives the labs a client sample for free.

### Steps, each shippable on its own

- [ ] **T0 — assistant fixes, no architecture change.** Point the explanation at the option the
      student actually picked; only print a section header when a bullet follows; search tag
      *words* through BM25 instead of literal line matching; do not build an AI client unless a
      provider is really configured; resolve a pronoun follow-up against the previous message.
- [ ] **T1 — answer-quality oracles.** Tests that assert *content*, not shape: the tools-vs-
      resources answer must say `model-controlled`; the `-32602`-for-bad-arguments question must
      answer `isError`; a wrong answer must name the student's own option. Plus a mutation run
      that proves they bite. (Today every chat test is structural — the tutor's quality is
      unproven, and that is the real blocker on calling it anything.)
- [ ] **T2 — learner model.** Read `data/results/` at session start, so the assistant knows the
      per-domain history before the first message. Same computation `get_weak_areas` already
      does; decide whether the chat calls the tool or shares the service underneath.
- [ ] **T3 — chat as an MCP client.** A client seam in `chatService` that speaks to
      `src/mcp/server.js` (stdio, legacy era) and can call a tool, with the transcript visible.
      This is where "agentic" starts: a turn may now *do* something, not only answer.
- [ ] **T4 — goal-directed sessions.** "You are at 52% on Security; we are doing six of those" —
      the assistant picks the next question from the learner model, asks it via `quiz_me`,
      grades it, and revisits what was missed. Needs turn-spanning state: what it asked, what
      you missed, what it will come back to.
- [ ] **T5 — earn the word.** Only once T1–T4 hold under their own suites: restore "tutor" in
      `README.md` and `public/training.html`, and record the assessment that justifies it.

**Definition of done (same bar as a lab):** each step has a suite asserting behaviour, a
mutation proving the suite bites, and a "Not covered" line naming what nobody checked. The word
"tutor" goes back into the product only at T5 — the naming follows the capability, not the
intention.

**Deliberately out of scope:** cloud accounts, a database, and anything that sends study data
off the machine. A learner model is a JSON file read from `data/results/`.

---

## Backlog (after the exam)
- [ ] Weak areas dashboard (results over time) — shares the learner model with **T2** above
- [ ] Speed training mode · progress persistence · spaced repetition

---

## What We Built vs Original Plan

| Original Plan | What Actually Happened |
|---------------|----------------------|
| Vectra/RAG for knowledge retrieval | BM25 search over cheat sheet, notes and questions |
| SQLite for progress tracking | JSON result files |
| Separate quiz + knowledge servers | Unified server is simpler |
| 3 questions per page | 1 question per page (better for training) |
| AI-powered chat only | Rule-based chat with optional AI provider |
| MCP learned from docs | Protocol labs: watch the wire, break it on purpose |

---
