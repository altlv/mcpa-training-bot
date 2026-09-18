/**
 * TEST-ONLY stdio harness for the gmail lab.
 *
 * There is deliberately NO stdio entry in src/: a Gmail MCP server is an HTTP server
 * carrying OAuth tokens, so a local stdio variant would misrepresent the real
 * deployment. The wire tests still need a spawnable server backed by a fake Gmail
 * (no network, no token) - so that harness lives here, under tests/.
 */
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createGmailServer } from "../server.js";
import type { DraftInput, DraftResult, GmailApi } from "../gmail.js";
import { config } from "../env.js";

class FakeGmail implements GmailApi {
  private counter = 0;
  async createDraft(input: DraftInput): Promise<DraftResult> {
    this.counter += 1;
    return { draftId: "fake-draft-" + this.counter, messageId: "fake-msg-" + this.counter };
  }
}

async function main() {
  const server = createGmailServer({ gmail: new FakeGmail(), account: config().mailbox });
  await server.connect(new StdioServerTransport());
  console.error("gmail-draft test harness (stdio): stdout = JSON-RPC channel, stderr = logs [FAKE_GMAIL]");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});