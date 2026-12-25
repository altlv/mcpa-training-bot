# MCPA Training Bot

**A self-contained study environment for the Model Context Protocol Associate (MCPA)
certification — and a working MCP playground, because the fastest way to learn a protocol is
to speak it.**

---

## What is this project?

A single Node.js repo, running entirely on localhost, that prepares one person for the MCPA
exam in three ways at once:

**1. It quizzes you.** A curated bank of exam-style questions — chapter by chapter, including
scenario-reasoning items — served as a practice **exam mode** (delayed feedback, real
conditions) and a **training mode** (instant feedback with the study assistant beside the
question). Every result is scored per domain, so weak areas surface instead of being guessed at.

**2. It looks things up for you, in context.** A study **assistant** — not a tutor, and the
distinction is deliberate — searches the cheat sheet, the study notes and the official JSON-RPC
and MCP specifications (BM25 over a locally built index), shows the question's explanation, and
offers related questions to test yourself on. It answers the message in front of it: it does
not track what you keep getting wrong, decide what you should study next, or run a quiz at you.
Adding an AI provider key gives it the question, your answer and the recent exchange, which
makes the explanations conversational — still an assistant, with better prose.

**3. It *is* an MCP system, so you can read the protocol off the wire.** The project ships its
own MCP server, plus a set of protocol **labs** — small, self-contained servers, one per
transport and protocol generation, that you drive from a browser page and watch every JSON-RPC
message in both directions, including the failures: bad arguments, upstream API errors,
version mismatches, OAuth refusals. Certification questions about `isError`, `initialize`,
Streamable HTTP headers or scope gating stop being trivia once you have watched them happen.

### What is in the repo

| Part | What it is |
|---|---|
| `src/`, `public/` | the Express web app — quiz and exam API, the study assistant, spec search, the lab page |
| `src/mcp/server.js` | this project's **own MCP server** (stdio): study tools, resources and prompts any MCP host can connect to |
| `labs/` | the protocol labs — weather over stdio and Streamable HTTP, a full local OAuth 2.1 setup that needs no external account, and a Gmail draft server that does (it needs a Google Cloud project: setup and traps in `labs/gmail-draft/README.md`) |
| `data/questions/` | the question bank, one JSON file per chapter and question type |
| `data/topics.json` | the study topics: a curated grouping of the bank's fine-grained tags into a menu a learner can actually read |
| `docs/learning-notes/` | the study material: cheat sheet, scenario-reasoning guide, visual notebook, learning log |
| `docs/reference/` | extracts of the MCP specification the labs and notes are checked against |
| `test/`, `e2e/`, `scripts/` | the suites, the Playwright E2E tests, and the mutation checks that prove the suites bite |

### Who it is for

One learner on one machine. Nothing is exposed off the PC, no account or database is needed,
and no data leaves the laptop unless you add an AI provider key. It is a study tool, not a
product — but it is built and tested as if it were one, because that is the part that teaches.

**Built with MCP, for learning MCP.**

> **No counts in this README, on purpose.** Question, tool and test totals rot within a
> commit or two — they had already drifted out of sync across these docs. The source of
> truth is the code and the live commands: `src/mcp/server.js` for MCP surfaces,
> `src/routes/` plus Swagger at `/api-docs` for HTTP endpoints, `npm test` for tests.

**Which document answers what:** `ARCHITECTURE.md` — how it fits together and where the
boundaries are · `PLAN.md` — phases, the Setup & Run runbook, what is proven and what is not ·
`labs/README.md` — the labs, their ports and what each one demonstrates · `TODO.md` — the
short list. Anything under `docs/` marked **HISTORICAL** describes the past on purpose.

### Protocol Lab

`/labs.html` opens on **Challenge**: you see one message, predict what comes back (a result,
`isError: true`, a JSON-RPC error, a question, or nothing), and a real server settles it. Pick
the weather server for the current revision; it needs `npm install && npm run build` in
`labs/weather-modern` first. The quiz bot works straight away.

**Explore**, one click away, is the full wire view: pick a lab, and every JSON-RPC message in
both directions lands in a transcript. Which labs exist, on which era and port, and what each one proves:
**`labs/README.md`** — that file owns the lab list and the port table, so this one does not
repeat them.

Two things worth knowing before you open the page:

- the labs span both protocol generations — legacy `initialize` and modern 2026-07-28 — and a
  2025-era client is *refused* by the strict modern labs on purpose
- the nav bar's **MCP Inspector** button launches the real Inspector against the selected
  lab (it shells out to `npx`, so the first launch downloads it)

---

## Quick Start

### Preconditions

Everything runs **on this machine, on localhost** — nothing is exposed off the PC.
Long-running or interactive processes (web app, MCP server, Inspector) must be started
in **your own terminal**, not from an agent/automation session: when that session ends it
may reap the process, leaving a browser tab behind that answers *"connection refused"*.

- **Node.js v18+** (v24+ recommended)
- Working directory = repo root
- **Dependencies installed** — `npm install` must have been run; it creates
  `node_modules\` (verify with `Test-Path node_modules`). Without it the MCP server dies
  on startup with `Cannot find module '@modelcontextprotocol/sdk/server/mcp.js'`. The labs
  have their own: `npm install` inside `labs/weather-modern` (and `labs/gmail-draft`).
- **Spec index built** — `npm run build:specs` (needs internet; the index is gitignored)
- **Content present** — `data\questions\` (question bank),
  `docs\learning-notes\EXAM-CHEAT-SHEET.md` (cheat-sheet resource and search source),
  `data\results\` (read by the weak-areas tool)
- **Optional `.env`** — copy from `.env.sample`; without any keys the bot still works
  (rule-based chat + BM25 search). `.env.sample` lists the supported providers.

### Setup & Run

```powershell
cd mcpa-training-bot

# 1. Install dependencies (required, once)
npm install

# 2. Optional: add an AI provider key
Copy-Item .env.sample .env

# 3. Run the web app -> http://localhost:3000
npm start
```

The web app owns port `3000`. Every other port in this project — one per HTTP lab, plus the
Inspector's three — is listed in one place, `labs/README.md` → **Ports**.

The ordered runbook — install → check samples → stdio smoke test → Inspector → web app →
full test sweep, with the failure modes already hit — lives in `PLAN.md` →
**"Setup & Run (localhost)"**. Note that `npx` fetches the Inspector and Playwright on
demand; neither is a `package.json` dependency.

### AI Configuration (Optional)

The bot works without AI, but responses are better with a provider:

```env
# Pick one:
OPENAI_API_KEY=sk-...        # Uses gpt-4o-mini
OPENROUTER_API_KEY=sk-or-... # Uses llama-3.3-70b
GROQ_API_KEY=gsk_...         # Uses llama-3.3-70b-versatile
XAI_API_KEY=xai-...          # Uses grok-3-mini

# Or use local Ollama:
OLLAMA_BASE_URL=http://localhost:11434/v1
```

> **Note:** `npm install` works out of the box. The `.npmrc` file handles dependency conflicts automatically.

---

## Two Modes

### 📝 Exam Mode (`/`)
- Take quizzes without help
- Delayed feedback (after submit)
- Simulates real exam conditions
- Results with per-topic scoring

### 🎓 Training Mode (`/training.html`)
- Split screen: quiz + study assistant
- Instant feedback after each answer
- The assistant explains the answer and finds the matching spec and cheat-sheet passages
- Quick buttons: "Why is this the answer?" / "What concept?"
- Model selector with provider status indicator

---

## API Endpoints

`src/routes/` is the authoritative list — one file per area, all mounted in `src/server.js`:

| Route file | Serves |
|------------|--------|
| `exam.js`, `quiz.js` | Quiz/exam flow: start session, submit answers, topics, tags, single question |
| `chat.js` | Teaching chat: message, context, quick actions, history, provider info |
| `models.js` | AI provider status and key validation (never exposes keys) |
| `specs.js` | Official JSON-RPC/MCP spec search and index status |
| `labs.js` | Protocol Lab backend: start/stop a lab, send a message, stream the transcript |

**Swagger UI at `/api-docs` is *not* that list.** `docs/openapi.yaml` describes the quiz
endpoints only (health, tags, quiz start/submit, single question); chat, exam, models, specs
and labs have never been added to it. Use it for the quiz API, read `src/routes/` for
everything else. If a row above disagrees with the code, the code wins.

The raw MCP protocol messages are a different thing again: see
[Seeing the raw messages](#seeing-the-raw-messages) below.

---

## MCP Server

The project includes an MCP server (`src/mcp/server.js`, stdio transport) exposing
teaching tools. `src/mcp/server.js` is the source of truth for what exists today.

### Seeing the raw messages

The fastest way to see the protocol itself is the MCP Inspector — run it **from your own
terminal** and watch the history pane, which shows every JSON-RPC message in both
directions:

```
npx @modelcontextprotocol/inspector node src/mcp/server.js
```

Walk `initialize` → `tools/list` → `tools/call` → `resources/list` / `resources/read` →
`prompts/list` / `prompts/get`. The browser equivalent, with a catalogue of deliberate
failures and the modern era alongside this legacy one, is `/labs.html` — see
`labs/README.md`.

### What it exposes

Search tools over the cheat sheet and question bank, weak-area analysis from saved results,
a quiz tool that **elicits** your answer mid-call, `mcpa://` resources (cheat sheet, exam
domains, glossary) and teaching prompts.

No list here on purpose — it has gone stale twice. Ask the server:

```bash
npx @modelcontextprotocol/inspector node src/mcp/server.js   # tools/list, resources/list, prompts/list
```

---

## Running Tests

**`npm start` must already be running in another terminal.** `test/chat.test.js` and
`test/exam.test.js` drive the real app over HTTP on port 3000 instead of starting their own
server; without it they fail with `ECONNREFUSED`, which looks like a broken suite and is not.

```bash
# All unit + integration tests (includes the Protocol Lab backend, which starts real labs)
npm test

# Individual suites
npm run test:data        # Question bank validation
npm run test:api         # API endpoint tests
npm run test:mcp         # MCP server tests
npm run test:labs-routes # Protocol Lab backend over HTTP
npm run test:docs        # Documented ports and paths must match the code

# Do the tests bite? Break one rule at a time and require a failure
npm run mutate:app

# Are the labs alive? Starts each one and speaks the protocol to it
npm run labs:check

# Unit + integration + Playwright E2E
npm run test:all
```

Each lab has its own `npm test` and `npm run mutate` inside `labs/<lab>/`.

---

## MCPA Exam Domains

| Domain | Weight |
|--------|--------|
| Interactions & Execution | 26% |
| Security & Governance | 24% |
| Use Cases & Ecosystem | 20% |
| MCP Fundamentals | 16% |
| Architecture & Components | 14% |

---

## What You'll Learn

By using this bot, you'll master:
- **MCP Protocol** — Architecture, tools, resources, prompts
- **Security** — OAuth 2.1, attack patterns, token validation
- **Transport** — stdio vs Streamable HTTP
- **JSON-RPC 2.0** — Message formats, error codes
- **Ecosystem** — Inspector, Extensions, Registry
- **Scenario Reasoning** — Tester-oriented problem solving

---

## Tech Stack

- **Backend:** Node.js + Express
- **AI:** OpenAI-compatible API (OpenAI, OpenRouter, Groq, xAI, Ollama)
- **Search:** BM25 text search with stemming
- **MCP Server:** `@modelcontextprotocol/sdk` v1.30.0
- **Testing:** `node:test` (built-in) + Playwright (E2E)
- **Frontend:** Vanilla HTML/CSS/JS
- **Data:** JSON files (no database required)

---

**Happy Learning!** 🚀
