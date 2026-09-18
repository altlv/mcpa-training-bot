#!/usr/bin/env node
/**
 * labs doctor - start every lab and prove it still answers.
 *
 * Why this exists: a lab that quietly stops working is worse than no lab, and a
 * stale process holding a lab's port is the failure we keep hitting. So this
 * checks both directions:
 *   - port free  -> start the lab, speak the protocol, expect a real reply
 *   - port busy  -> do NOT start a second one; probe the running instance and
 *                   report whether the older/earlier version still answers
 *
 * Ports are owned per lab (a stdio lab has none - it owns stdin/stdout instead).
 * Run from the repo root:  npm run labs:check
 */
import { spawn } from "node:child_process";
import { connect } from "node:net";

const isWindows = process.platform === "win32";

/** Reserved ports. A lab not listed here must not listen at all. */
const LABS = [
  {
    name: "legacy stdio (shipped mcpa server)",
    kind: "stdio",
    command: ["node", "src/mcp/server.js"],
    expectTool: "search_concepts",
    note: "no port: owns stdin/stdout",
  },
  {
    name: "weather-modern stdio",
    kind: "stdio",
    command: ["node", "labs/weather-modern/build/index.js"],
    expectTool: "get_alerts",
    note: "no port: owns stdin/stdout",
  },
  {
    name: "weather-modern http",
    kind: "http",
    port: 3001,
    command: ["node", "labs/weather-modern/build/http.js"],
    expectTool: "get_alerts",
    note: "",
  },
  {
    name: "gmail-draft http",
    kind: "http",
    port: 3002,
    command: ["node", "labs/gmail-draft/build/http.js"],
    expectTool: "create_draft",
    note: "",
  },
  {
    name: "oauth-local (AS :3004 + MCP)",
    kind: "oauth",
    port: 3003,
    asPort: 3004,
    command: ["node", "labs/oauth-local/build/resource-server.js"],
    asCommand: ["node", "labs/oauth-local/build/authorization-server.js"],
    note: "",
  },
];

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "labs-check", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": { elicitation: {} },
};

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1500, () => done(false));
  });
}

async function waitUntil(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timed out waiting for " + label);
}

function startProcess(command) {
  const [bin, ...args] = command;
  return spawn(bin === "node" ? process.execPath : bin, args, { stdio: ["pipe", "pipe", "pipe"] });
}

/** Speak the legacy handshake + tools/list over stdio and look for a tool name. */
async function stdioLab(lab) {
  const child = startProcess(lab.command);
  let buffer = "";
  const lines = [];
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      lines.push(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
    }
  });
  let stderr = "";
  child.stderr.on("data", (c) => { stderr += c.toString(); });

  const waitFor = async (match, timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (match(parsed)) return parsed;
        } catch { /* not a protocol line */ }
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("no reply" + (stderr ? " (stderr: " + stderr.trim().split("\n")[0] + ")" : ""));
  };

  try {
    child.stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "labs-check", version: "1.0.0" } },
    }) + "\n");
    await waitFor((m) => m.id === 1);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    const reply = await waitFor((m) => m.id === 2);
    const names = (reply.result?.tools ?? []).map((tool) => tool.name);
    return names.includes(lab.expectTool)
      ? { verdict: "OK", detail: "answered tools/list with " + lab.expectTool }
      : { verdict: "FAIL", detail: "tools/list did not include " + lab.expectTool };
  } catch (error) {
    return { verdict: "FAIL", detail: error.message };
  } finally {
    child.kill();
  }
}

/** One modern POST to a Streamable HTTP lab. */
async function httpProbe(lab) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch("http://127.0.0.1:" + lab.port + "/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/list",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: META } }),
      signal: controller.signal,
    });
    const body = await response.text();
    if (response.status !== 200) {
      return { verdict: "FAIL", detail: "HTTP " + response.status + " " + body.slice(0, 120) };
    }
    return body.includes(lab.expectTool)
      ? { verdict: "OK", detail: "answered tools/list with " + lab.expectTool }
      : { verdict: "FAIL", detail: "200 but no " + lab.expectTool + " in the body" };
  } catch (error) {
    return { verdict: "FAIL", detail: error.name === "AbortError" ? "no reply within 8s" : error.message };
  } finally {
    clearTimeout(timer);
  }
}

async function httpLab(lab) {
  const busy = await portInUse(lab.port);
  if (busy) {
    // Do not start a second one: probe what is already there. This is the
    // "is the older version still running?" case.
    const probe = await httpProbe(lab);
    return probe.verdict === "OK"
      ? { verdict: "RUNNING", detail: "port " + lab.port + " busy - the running instance still answers" }
      : { verdict: "FAIL", detail: "port " + lab.port + " busy but the instance does not answer: " + probe.detail };
  }

  const child = startProcess(lab.command);
  let stderr = "";
  child.stderr.on("data", (c) => { stderr += c.toString(); });

  try {
    await waitUntil(() => portInUse(lab.port), 10000, "port " + lab.port);
    const probe = await httpProbe(lab);
    if (probe.verdict !== "OK") {
      probe.detail += stderr ? " (stderr: " + stderr.trim().split("\n")[0] + ")" : "";
    }
    return probe;
  } catch (error) {
    return { verdict: "FAIL", detail: error.message };
  } finally {
    child.kill();
  }
}

/**
 * The OAuth lab is two processes. Healthy means: the AS publishes PKCE-capable metadata, and
 * the MCP server refuses an anonymous call with 401 + a resource_metadata challenge.
 */
async function oauthLab(lab) {
  const started = [];
  try {
    for (const [port, command] of [[lab.asPort, lab.asCommand], [lab.port, lab.command]]) {
      if (await portInUse(port)) continue;
      started.push(startProcess(command));
      await waitUntil(() => portInUse(port), 10000, "port " + port);
    }
    const metadata = await (await fetch("http://127.0.0.1:" + lab.asPort + "/.well-known/oauth-authorization-server")).json();
    if (!Array.isArray(metadata.code_challenge_methods_supported)) {
      return { verdict: "FAIL", detail: "authorization server metadata lists no PKCE methods" };
    }
    const reply = await fetch("http://127.0.0.1:" + lab.port + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: META } }),
    });
    const challenge = reply.headers.get("www-authenticate") || "";
    if (reply.status !== 401 || !challenge.includes("resource_metadata")) {
      return { verdict: "FAIL", detail: "expected 401 + resource_metadata, got " + reply.status };
    }
    return { verdict: started.length === 2 ? "OK" : "RUNNING", detail: "AS metadata served; anonymous call refused with 401 + resource_metadata" };
  } catch (error) {
    return { verdict: "FAIL", detail: error.message };
  } finally {
    for (const child of started) child.kill();
  }
}

const results = [];
for (const lab of LABS) {
  const result = lab.kind === "stdio" ? await stdioLab(lab) : lab.kind === "oauth" ? await oauthLab(lab) : await httpLab(lab);
  results.push({ lab, ...result });
}

console.log("\nlabs doctor");
console.log("===========");
for (const r of results) {
  const port = r.lab.port ? ":" + r.lab.port : "     ";
  console.log(r.verdict.padEnd(8) + r.lab.name.padEnd(36) + port + "  " + r.detail);
}
console.log("\nreserved ports: 3000 web app, 3001 weather-modern http, 3002 gmail-draft http, 3003/3004 oauth-local, 6274/6275/6277 Inspector");

const failures = results.filter((r) => r.verdict === "FAIL").length;
console.log(failures === 0 ? "all labs answered" : failures + " lab(s) failed - investigate before trusting the lab");
process.exit(failures > 0 ? 1 : 0);