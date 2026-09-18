# MCP reference — sources

Upstream documents vendored for offline reading and grepping. Nothing here is original
to this repo; the folder records *what* was fetched and *when*.

Retrieved: **2026-09-15** from modelcontextprotocol.io

## Revision

- Specification revision covered: **2026-07-28** (folder name)
- Reading tip: drop the `.md` on a source URL for the rendered page; keep it for raw markdown.

## Files

| Local file | Source |
|---|---|
| `2026-07-28/transports-stdio.md` | https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio.md |
| `2026-07-28/transports-streamable-http.md` | https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md |
| `2026-07-28/mrtr.md` | https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr.md |
| `2026-07-28/cancellation.md` | https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/cancellation.md |
| `2026-07-28/server-tools.md` | https://modelcontextprotocol.io/specification/2026-07-28/server/tools.md |
| `2026-07-28/client-elicitation.md` | https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation.md |
| `2026-07-28/inspector-protocol-eras.md` | https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/protocol-eras.md |
| `2026-07-28/inspector-configuration.md` | https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/configuration.md |
| `2026-07-28/deprecated.md` | https://modelcontextprotocol.io/specification/2026-07-28/deprecated.md |
| `2026-07-28/sep-2577-deprecate-roots-sampling-logging.md` | https://modelcontextprotocol.io/seps/2577-deprecate-roots-sampling-and-logging.md |
| `seps/sep-1303-input-validation-errors.md` | https://modelcontextprotocol.io/seps/1303-input-validation-errors-as-tool-execution-errors.md |

## Why these

- **The two transports** — how the handshake must look on stdio vs Streamable HTTP
- **MRTR** — the pattern that replaced server-initiated requests, with its `requestState` rules
- **Cancellation / tools / elicitation** — the surfaces every lab exercises
- **protocol-eras.md** — why the Inspector badges a `2025-06-18` session *Legacy*
- **deprecated.md** + **SEP-2577** — the status of roots, sampling and logging

## Staleness

The dated folder is deliberate: it records which revision was read. Do not overwrite a
dated folder — add a new one for a new revision.