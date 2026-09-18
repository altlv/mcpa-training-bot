# MCPA Training Bot — Architecture

How the pieces fit and where the boundaries are. **No file trees and no inventories here** —
they went stale twice. `ls src/routes/` is the route list, `tools/list` is the tool list,
`npm test` is the test list.

---

## Processes

Four kinds of process, only the first of which is always running:

| Process | Started by | Speaks | Lifetime |
|---|---|---|---|
| **Web app** — Express, `src/server.js` | `npm start` | HTTP on `127.0.0.1:3000` | yours |
| **Shipped MCP server** — `src/mcp/server.js` | an MCP host (Inspector, Claude Desktop, Goose), or the lab page | JSON-RPC over **stdio** | the host's |
| **Lab servers** — `labs/*` | the lab page, or `npm start` in the lab | JSON-RPC over stdio or Streamable HTTP | the lab session's |
| **MCP Inspector** | `npx`, directly or from the lab page's nav button | its own UI + proxy | yours |

The web app never talks to the shipped MCP server in-process: the MCP server is a **separate
program** that re-reads the same files. That is deliberate — it is the boundary the
certification is about, and breaking it would hide every protocol mistake the labs exist to
show.

---

## The web app

```
Browser                    Express (src/server.js)            State
──────────────────────     ────────────────────────────       ──────────────────
index.html   (exam)   ───▶ /api        quiz.js, exam.js ───▶  questionService ─▶ data/questions/*.json
exam.html             ───▶                                                    ─▶ data/topics.json (study menu)
                                                                              ─▶ data/results/*.json
training.html (tutor) ───▶ /api/chat   chat.js          ───▶  chatService ────▶  cheat sheet + searchIndex (BM25)
                      ───▶ /api/models models.js        ───▶  modelConfig ────▶  .env keys (never returned)
                      ───▶ /api/specs  specs.js         ───▶  specIndexer ────▶  data/spec-index.json
labs.html    (wire)   ───▶ /api/labs   labs.js          ───▶  child processes (see below)
                           /api-docs   Swagger  ────────────▶ docs/openapi.yaml (quiz endpoints only)
```

**Boundaries that matter:**

- **Loopback only.** `src/server.js` binds `127.0.0.1` because the lab backend spawns
  processes and holds OAuth tokens. `HOST=0.0.0.0` overrides it deliberately.
- **Keys never leave the server.** `models.js` reports whether a key is defined, never its
  value.
- **Questions are answered by text, not by letter.** Letters are re-assigned by position when
  a quiz is prepared, so scoring compares option *text*; this survives re-lettering and
  multi-select ordering.
- **The question bank is loaded once at startup** and reset on reload — a second
  `loadQuestions()` must not double the bank.
- **Two vocabularies, deliberately.** The bank's tags are fine-grained because BM25 search and
  "related questions" need that precision — most tags name a single question. A learner picks
  from **topics** instead (`data/topics.json`): a curated grouping under the five exam domains,
  served by `/api/topics` and accepted by `/api/quiz/start` as `topics`. Every tag belongs to
  exactly one topic, and `test/data-integrity.test.js` fails if one is orphaned, so the menu
  cannot silently lose questions.

---

## The Protocol Lab backend (`src/routes/labs.js`)

The one part of the app that runs other people's code, so its rules are the interesting part:

- **A whitelist owns the labs.** A lab is startable only if it is in the registry, and the
  registry's `command`/`args` are never serialised to the browser. An unknown id is a 404.
- **stdio labs** are spawned per session; the page drives the legacy handshake.
- **HTTP labs** are started on demand *when their port is free* — an instance already
  listening is reused, never duplicated — and each child gets its own `PORT`, because it would
  otherwise inherit the app's 3000.
- **The modern era has no handshake.** Each POST is wrapped in the `_meta` envelope and
  carries `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` — the last mirrored from
  `params.name` **or** `params.uri`.
- **The transcript is the product.** Every message, in both directions, plus the headers as
  actually sent, streams to the browser over SSE.
- **OAuth is driven step by step.** The backend is the OAuth *client*: it issues `state`,
  checks it on the callback, checks RFC 9207 `iss`, and pairs a `401` with the request that
  provoked it. Tokens stay server-side.

What proves those rules: `npm run test:labs-routes`, and `npm run mutate:app`, which removes
one rule at a time and fails if the suite still passes.

---

## Design decisions

| Decision | Why |
|---|---|
| JSON files, no database | copy the folder and run; git-friendly diffs; the bank loads in well under a second |
| Rule-based chat, AI optional | works with no key and no network; the AI provider is swappable behind `chatService` |
| MCP server as a separate program | reusable by any host, and it keeps the protocol boundary honest |
| One folder + one `package.json` per lab | eras must not share an SDK, or the project starts lying about which one it uses |
| Instant feedback in training mode, delayed in exam mode | correction while the question is fresh vs. real exam conditions |

Historical decision records live in `docs/DECISIONS.md`; they describe the state at the time
they were written, not today's.

---

## Where to read next

`PLAN.md` — phases and the Setup & Run runbook · `labs/README.md` — the labs, their ports and
what each proves · `README.md` — what the product is and how to start it.
