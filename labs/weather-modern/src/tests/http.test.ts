/**
 * Modern-era (2026-07-28) wire-contract tests, driven against the HTTP entry.
 *
 * The stdio entry serves the LEGACY era (it answers -32601 to server/discover), so
 * these tests deliberately target src/http.ts, where the current revision lives.
 *
 * They spawn the built HTTP entry on a SCRATCH port (never the lab's 3001), so a
 * running lab can be left alone while the suite executes.
 *
 * DELIBERATELY NOT COVERED:
 *  - per-request log opt-in (`_meta["io.modelcontextprotocol/logLevel"]`) and SSE log frames
 *  - mirrored `Mcp-Param-*` headers (SEP-2243) and `-32020` for *missing* mirrored headers
 *  - subscriptions/listen streams, TTL/caching semantics
 *  - the Inspector's own era negotiation (that is the client's side, done by hand)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = path.resolve(here, "../..");
const SERVER = path.join(LAB_ROOT, "build", "http.js");
const PORT = Number(process.env.WIRE_TEST_PORT ?? 3011);
const ENDPOINT = "http://127.0.0.1:" + PORT + "/mcp";

const REVISION = "2026-07-28";

type Probe = { status: number; body: string; contentType: string };

const META = {
  "io.modelcontextprotocol/protocolVersion": REVISION,
  "io.modelcontextprotocol/clientInfo": { name: "wire-test", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": { elicitation: {} },
};

async function post(
  method: string,
  params: Record<string, unknown>,
  options: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<Probe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": REVISION,
        "Mcp-Method": method,
        // The spec REQUIRES Mcp-Name on tools/call, resources/read and prompts/get,
        // sourced from params.name (or params.uri) - omit it and the server answers -32020.
        ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
        ...(options.headers ?? {}),
      },
      body: JSON.stringify(options.body ?? { jsonrpc: "2.0", id: 1, method, params: { _meta: META, ...params } }),
      signal: controller.signal,
    });
    return { status: response.status, body: await response.text(), contentType: String(response.headers.get("content-type")) };
  } finally {
    clearTimeout(timer);
  }
}

/** Start the HTTP entry on the scratch port and wait until it answers. */
async function withServer(run: () => Promise<void>): Promise<void> {
  const child = spawn(process.execPath, [SERVER], {
    cwd: LAB_ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (c) => { stderr += c.toString(); });

  const deadline = Date.now() + 15000;
  let ready = false;
  while (Date.now() < deadline && !ready) {
    try {
      await fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      ready = true;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    assert.ok(ready, "the HTTP entry never started. stderr: " + stderr.trim().split("\n")[0]);
    await run();
  } finally {
    child.kill();
  }
}

test("should answer a modern probe with the revisions it supports when the client sends server/discover", async () => {
  await withServer(async () => {
    const probe = await post("server/discover", {});
    assert.equal(probe.status, 200);
    assert.match(probe.body, /supportedVersions/);
    assert.match(probe.body, new RegExp(REVISION.replace(/\./g, "\\.")));
  });
});

test("should list tools for a modern request carrying the envelope", async () => {
  await withServer(async () => {
    const probe = await post("tools/list", {});
    assert.equal(probe.status, 200);
    assert.match(probe.body, /get_alerts/);
  });
});

test("should refuse a POST whose protocol-version header disagrees with its body", async () => {
  await withServer(async () => {
    const probe = await post("tools/list", {}, { headers: { "MCP-Protocol-Version": "2025-06-18" } });
    assert.equal(probe.status, 400);
    assert.match(probe.body, /-32020|mismatch/i);
  });
});

test("should refuse a POST that carries no version header at all", async () => {
  await withServer(async () => {
    const probe = await post("tools/list", {}, { headers: { "MCP-Protocol-Version": "" } });
    assert.ok(probe.status === 400 || probe.status === 406, "expected a refusal, got " + probe.status);
  });
});

test("should refuse GET on the endpoint because modern has no session stream", async () => {
  await withServer(async () => {
    const response = await fetch(ENDPOINT, { method: "GET" });
    assert.equal(response.status, 405);
  });
});

test("should refuse DELETE on the endpoint because modern has no session to tear down", async () => {
  await withServer(async () => {
    const response = await fetch(ENDPOINT, { method: "DELETE" });
    assert.equal(response.status, 405);
  });
});

test("should return input_required for a tool that needs confirmation when the client declared elicitation", async () => {
  await withServer(async () => {
    const probe = await post("tools/call", { name: "confirm_and_fetch_alerts", arguments: { state: "NY" } });
    assert.equal(probe.status, 200);
    assert.match(probe.body, /input_required/, "expected MRTR, not the legacy server-request pattern");
    assert.match(probe.body, /elicitation\/create/);
  });
});

test("should carry a sealed requestState when a tool needs a second round", async () => {
  await withServer(async () => {
    const probe = await post("tools/call", { name: "two_round_forecast", arguments: { location: "Seattle" } });
    assert.match(probe.body, /requestState/);
    const match = probe.body.match(/"requestState"\s*:\s*"([^"]+)"/);
    assert.ok(match, "requestState must be present as a string");
    assert.ok(match[1].length > 20, "requestState should look sealed, not empty");
  });
});