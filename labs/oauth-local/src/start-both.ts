/** `npm start`: run the authorization server and the protected MCP server together. */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const children = ["authorization-server.js", "resource-server.js"].map((file) =>
  spawn(process.execPath, [path.join(here, file)], { stdio: "inherit" }),
);

const stop = () => {
  for (const child of children) child.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) child.on("exit", (code) => { if (code) stop(); });
