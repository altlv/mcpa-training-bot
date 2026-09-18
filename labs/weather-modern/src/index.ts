/**
 * stdio entry: the host spawns this process and speaks JSON-RPC over its
 * standard streams. stdout is the protocol channel - nothing else may be
 * written there (spec: basic/transports/stdio); logs go to stderr.
 */
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createWeatherServer } from "./server.js";

async function main() {
  const server = createWeatherServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("weather-modern (stdio) running: stdout = JSON-RPC channel, stderr = logs");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});