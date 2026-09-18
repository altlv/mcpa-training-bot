# gmail-draft — MCP lab: OAuth 2.1 + an external API (protocol era: modern, 2026-07-28)

**Purpose:** the first lab whose data lives in someone else's system. Every other lab
talks to our own code; this one talks to Gmail, and therefore has to answer to OAuth,
scopes, tokens and a blast radius.

## Blast radius — read this first

- The **only endpoint this lab calls** is `users.drafts.create`.
- There is **no send, read, delete or modify code anywhere**, so no tool can expose one.
- `npm test` asserts no send-capable tool is listed; `npm run mutate` proves that assertion
  bites (one mutation renames the tool to a sending-sounding name and must be caught).
- Honest caveat: the `gmail.compose` scope **permits sending**. Containment here is
  *code-level* plus a **throwaway mailbox**, not a scope restriction — there is no Gmail
  scope that allows drafting while forbidding sending.

## What it is

| File | Role |
|---|---|
| `src/server.ts` | the definition: one tool, `create_draft` |
| `src/gmail.ts` | the single endpoint, and the `GmailApi` seam the tests inject |
| `src/auth.ts` | OAuth 2.1 + PKCE, loopback redirect, token store (`.tokens.json`, gitignored) |
| `src/tests/fake-stdio.ts` | **test-only** spawnable harness with a fake Gmail. There is no production stdio entry: a Gmail server is HTTP + OAuth |
| `src/http.ts` | Streamable HTTP on **3002**, `legacy: "reject"` |
| `src/auth-cli.ts` | the one-off consent run |
| `src/auth-status.ts` | prints key **names** only — never values |

Dependencies: `@modelcontextprotocol/server` + `@modelcontextprotocol/node` (v2), `zod`.

## Which mailbox this lab acts as

`LAB_MAILBOX` in `.env` is the account this lab represents, and it is now used three ways:

| Where | Why it matters |
|---|---|
| `login_hint` on the consent URL | consent cannot silently happen as the **wrong** Google account |
| the `From:` header of every draft | the draft is attributed to the declared account, not to whoever the token happens to belong to |
| the `gmail://account` resource | any client can see which mailbox this server acts as |

It is **never learned from an API call** — this lab does not read the profile
(`users.getProfile` is outside the blast radius). `npm run auth:status` reports it, so a blank
value is caught *before* you consent; the HTTP entry logs it at startup alongside the upstream.

## Google Cloud console setup — required before consent

**This is the part that has nothing to do with our code, and it is where every hour was lost.**
The tests and the HTTP entry run without any of it; only `npm run auth` (real consent against
a real mailbox) needs a configured Google project. Work through it in this order — the steps
depend on each other, and doing them in the wrong project is the classic trap.

| # | In the console | What it is for |
|---|---|---|
| 1 | **Create or pick a project**, and note its **project ID** (`my-project-12345`, not the number) | goes in `GOOGLE_PROJECT_ID`; preflight uses it to print links and to catch a project mismatch |
| 2 | **Enable the Gmail API** — *APIs & Services → Library → Gmail API* | without it `drafts.create` fails after consent, not before |
| 3 | **Branding** — app name, user support email, developer contact | the app name is shown on the consent screen; the console will not let you create a client until it is set |
| 4 | **Audience** — *External*, publishing status *Testing* | a personal Google account cannot use an *Internal* app |
| 5 | **Audience → Test users → add the mailbox you will consent as** | in *Testing*, only listed accounts may consent; anyone else gets `403 access_denied` |
| 6 | **Data access → add scope** `https://www.googleapis.com/auth/gmail.compose` | the minimum that allows creating a draft |
| 7 | **Clients → Create client → *Web application***, redirect URI **exactly** `http://127.0.0.1:3002/callback` | the loopback listener `npm run auth` starts; character for character, including the port |
| 8 | Copy the client ID and secret straight into `.env` | never through a chat, an issue or a screenshot |

Then, in the lab:

```powershell
Copy-Item .env.sample .env     # fill GOOGLE_PROJECT_ID, CLIENT_ID, CLIENT_SECRET, LAB_MAILBOX
npm install
npm run build
npm run auth:check             # preflight - do this BEFORE opening a browser
```

`npm run auth:check` is the guard for exactly the traps below. It reports env keys by **name**
only, checks the redirect is loopback and free, **asks Google whether the client still exists**,
prints the project **number** embedded in your client ID, and prints console links for the
project in `GOOGLE_PROJECT_ID`. It ends either `preflight clean` or a list of what to fix.

### The traps, and what each one looks like

| Symptom | Cause | Fix |
|---|---|---|
| preflight: `Google rejects this client (invalid_client / deleted_client)` | the client was deleted, or id and secret are from different clients | create a new client (step 7) and replace **both** values |
| consent: `403 access_denied`, mailbox looks fine | the mailbox is not in **Test users**, *or* it was added in a **different project** | check the project number preflight prints against the project's info page, then add the test user **there** |
| consent: `redirect_uri_mismatch` | trailing slash, `localhost` instead of `127.0.0.1`, or the wrong port | the registered URI must equal `GOOGLE_REDIRECT_URI` exactly |
| the console keeps sending you back to a naming screen | branding (step 3) is incomplete — the app has no name | finish branding first, then create the client |
| consent worked a week ago, now it fails | in *Testing*, refresh tokens expire after ~7 days | run `npm run auth` again; this is Google's rule, not a bug here |
| `EADDRINUSE` on 3002 during consent | `npm run start:http` is already holding the port | stop it; consent and the server cannot share the port |

## Run it

```powershell
npm test                # wire tests against the fake Gmail - no network, no token, no console setup
npm run mutate
npm run auth:check      # preflight (see above)
npm run auth:status     # env keys by NAME only, then token state
npm run auth            # prints a URL; consent in the browser; holds port 3002 while listening
npm run start:http      # do not run this while `npm run auth` is waiting - same port
```

## Experiments — one row per thing worth watching

| Call | What you should see |
|---|---|
| `create_draft` with a valid address | a draft id and *"Nothing was sent."* — verify in the throwaway mailbox's Drafts |
| `create_draft` with `to: "not-an-address"` | `isError:true`, *"must look like an email address"* |
| `create_draft` with `body` omitted | `isError:true` |
| `tools/list` | `create_draft`, and nothing that could send, read or delete |
| call it again after the access token expires | `auth.ts` refreshes silently from the stored refresh token |
| revoke the app at myaccount.google.com | the next call fails on the token — the failure mode the lab exists to show |
| `GET`/`DELETE` on the HTTP endpoint | `405`, as in the weather lab |

## Primitives this lab exposes

| Primitive | What |
|---|---|
| **Tools** | `create_draft`, `create_draft_from_template` — both drafts-only, by construction |
| **Resources** | `gmail://templates` (the index) plus one per template — data, no Gmail call, no side effect |
| **Prompts** | `intro_email` (three-way introduction) and `follow_up_email` (bulleted call follow-up) — the two from the reference sample |

The same templates exist **three times over, on purpose**: as **resources** you can read, as
**prompts** that turn them into messages, and as **tool input** where
`create_draft_from_template` substitutes the `{placeholders}`. One piece of data, three doors —
which is the tools-vs-resources distinction the exam leans on. Blast radius is unchanged: still
no send, read or delete anywhere in the code.

## Coverage map — which era is tested where

| Suite | Era | Transport | Covers |
|---|---|---|---|
| `src/tests/gmail.test.ts` | legacy (`initialize`) | test-only stdio harness + **fake Gmail** | tool inventory and blast radius, a valid draft, both validation refusals, stdout discipline, the account resource, the shipped client's method set |

The HTTP entry is not covered by the suite; `npm run labs:check` exercises it instead.

## Moving from the throwaway to a real mailbox

The lab is built so this is a **config change, not a rewrite**:

| Step | Why |
|---|---|
| Add the real address to the consent screen's **test users** | in *Testing* status only listed accounts may consent |
| Set `LAB_MAILBOX` to it | drives `login_hint`, the `From:` header, and `gmail://account` |
| Delete `.tokens.json` and run `npm run auth` again | the old token belongs to the throwaway account and will not work for another mailbox |
| `npm run auth:status` | expect `tokens: present` and the new mailbox named |

Two traps worth knowing before you do it:

- **Refresh tokens expire after ~7 days in *Testing* status**, for any account — so a personal mailbox means re-consenting weekly. Publishing the app removes that, but `gmail.compose` is a *restricted* scope, which means Google verification; rarely worth it for a local lab.
- **The scope is broader than the code.** `gmail.compose` permits sending; containment here is that no send code exists. Pointing this at a mailbox you care about raises the cost of getting that wrong — which is the argument for the next item.

Deliberately **not built yet**: a recipient **allowlist** (`DRAFT_TO_ALLOWLIST`) so a stray address cannot become a draft at all. That is a real capability, so it would need its own test plus a mutation, like everything else in these labs.

## Asking before writing: `compose_from_template` (MRTR)

`create_draft_from_template` takes every argument up front. `compose_from_template` takes only
the recipient and **asks**:

1. **which template** — the choices are this server's own templates (`gmail://templates`);
2. **that template's placeholders** — the second schema is built from the first answer, so the
   questions differ per template;
3. then it writes the draft and returns `structuredContent` (`draftId`, `template`, `subject`).

The choice travels between rounds in a **sealed `requestState`**, never in a server-side session,
so any instance can serve the retry. Over HTTP each round is `resultType: "input_required"`; over
the legacy stdio test harness the same code becomes a server→client `elicitation/create` request —
one tool, both eras. `src/tests/gmail.test.ts` walks the whole exchange, answering both rounds.

## Not covered — declared, so silence is not read as coverage

- **The live Google round trip** (consent, refresh, `drafts.create`): manual only. A test
  would either need the network or a recorded fixture, and a fixture would not prove the
  real flow.
- **The "no tokens stored yet" path**: once tokens exist it would start calling Google, so a
  test for it would be non-deterministic.
- **The MCP-spec authorization layer** — `401` + `WWW-Authenticate`, RFC 9728 resource
  metadata, audience validation, `403 insufficient_scope`. This lab is stage (i)
  (server-side tokens); wrapping it as a resource server is the outstanding stage (ii).
- **Anything outside Windows + Node 24.**

## Environment notes

- `.env` and `.tokens.json` are gitignored. Never paste their contents anywhere — not into a
  chat, not into an issue.
- In **Testing** publishing status, Google expires refresh tokens after roughly a week:
  expect to re-consent periodically.
- This lab owns port **3002**, for both the HTTP entry and the consent listener. The full port
  list lives in one place: `labs/README.md` → **Ports**.
- `.env` is read at startup only: change it and restart. `npm run auth:status` and
  `npm run auth:check` print key **names** and derived facts (project number, lengths), never
  values.