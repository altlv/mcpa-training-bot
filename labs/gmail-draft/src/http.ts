/**
 * Streamable HTTP entry, port 3002 - strict modern, exactly like the weather lab.
 */
import {
  createMcpHandler,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createServer } from "node:http";
import { createGmailServer } from "./server.js";
import { GmailClient } from "./gmail.js";
import { config } from "./env.js";
// The account may be unknown until consent: the id_token tells us who signed in.
import { accountFromIdToken, loadTokens } from "./auth.js";

const PORT = Number(process.env.PORT ?? 3002);

/** Configured mailbox if given, otherwise whoever consented (learned from the id_token). */
function resolvedAccount(): string {
  return config().mailbox || accountFromIdToken(loadTokens());
}

const handler = createMcpHandler(
  () => createGmailServer({ gmail: new GmailClient(resolvedAccount()), account: resolvedAccount() }),
  {
  legacy: "reject",
});

const httpServer = createServer(toNodeHandler(handler));

// Loopback only: a lab server spawns processes and holds credentials, so it must not be
// reachable from the network. HOST=0.0.0.0 can override it deliberately.
httpServer.listen(PORT, process.env.HOST ?? "127.0.0.1", () => {
  console.error("gmail-draft (Streamable HTTP) listening on http://127.0.0.1:" + PORT + "/mcp");
  console.error("  latest revision " + LATEST_PROTOCOL_VERSION + "; supported " + SUPPORTED_PROTOCOL_VERSIONS.join(", "));
  console.error("  upstream: https://gmail.googleapis.com (drafts.create only)");
  console.error(
    "  acting as: " + (resolvedAccount() || "[unknown until you consent - the account comes from the id_token]"),
  );
  console.error("  blast radius: create_draft only - no send, no read, no delete");
});