/**
 * Streamable HTTP entry (modern era, 2026-07-28).
 *
 * Differences from the stdio entry that matter for the exam:
 *  - we listen on a port instead of owning stdin/stdout
 *  - every POST must carry MCP-Protocol-Version + Mcp-Method (+ Mcp-Name for
 *    tools/call, resources/read, prompts/get) and the headers must MATCH the
 *    body's _meta, else 400 + HeaderMismatch (-32020)
 *  - no sessions: no Mcp-Session-Id, no GET stream, no DELETE, no resumability
 *  - logs ride the request's own SSE stream (per-request log opt-in), not a session
 *  - `legacy: "reject"` = strict modern endpoint: 2025-era traffic is refused,
 *    which is what makes the era boundary visible instead of silently tolerated
 */
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createServer } from "node:http";
import { createWeatherServer } from "./server.js";

const PORT = Number(process.env.PORT ?? 3001);

const handler = createMcpHandler(() => createWeatherServer(), { legacy: "reject" });
const nodeHandler = toNodeHandler(handler);

const httpServer = createServer(nodeHandler);

// Loopback only: a lab server spawns processes and holds credentials, so it must not be
// reachable from the network. HOST=0.0.0.0 can override it deliberately.
httpServer.listen(PORT, process.env.HOST ?? "127.0.0.1", () => {
  console.error(`weather-modern (Streamable HTTP) listening on http://127.0.0.1:${PORT}/mcp`);
  // The SDK exports LATEST_PROTOCOL_VERSION, but it names the newest 2025 revision - not what this
  // strict endpoint serves - so the served revision is stated here instead.
  console.error("  serves revision 2026-07-28 only (legacy 2025 traffic is refused)");
  console.error("  no sessions, no GET/DELETE endpoint, logs ride the request stream");
});