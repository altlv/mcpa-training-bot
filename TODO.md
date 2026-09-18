# MCPA Training Bot — TODO

**Exam:** Sep 18, 2026
**Plan + runbook:** `PLAN.md` (Setup & Run, Labs, open todos). This file is the short list.

---

## 🔲 Before the exam
- [ ] Practice exam (Sep 16) → review misses in Training Mode
- [ ] Walk `/labs.html` once per lab: lifecycle → lists → invoke → failures
- [ ] Second practice exam, 80%+ (Sep 17)
- [ ] Cheat sheet read-through, rest

## 🔲 Repo
- [ ] Commit the labs + cleanup work (grouped commits)
- [ ] Decide: keep or remove the deprecated `logging` capability in `src/mcp/server.js`
- [x] Docs audit (Sep 18): `ARCHITECTURE.md` rewritten, Swagger path fixed, ports owned by
      `labs/README.md`, superseded docs marked HISTORICAL, `npm run test:docs` added
- [ ] Shipped MCP server: failure tests + mutation check (crash mid-session, timeout)

## 🔲 After the exam
- [ ] **Tutor elevation** (`PLAN.md` → 🎓): T0 assistant fixes → T1 answer-quality oracles →
      T2 learner model → T3 chat as an MCP client of our own server → T4 goal-directed
      sessions → T5 earn back the word "tutor". Today it is an assistant, and says so.
- [ ] Weak areas dashboard
- [ ] Weather client CLI · gmail (Google console setup, then recipient allowlist)
- [ ] Speed training mode · progress persistence · spaced repetition

---

## What we decided NOT to build
- ~~Vectra/RAG~~ — BM25 search is sufficient
- ~~SQLite~~ — JSON files work fine at this scale
- ~~Separate quiz + knowledge servers~~ — unified server is simpler

---
