/**
 * Wire-contract tests for the modern-era weather lab (v2 SDK).
 *
 * These SPAWN the built stdio server and speak newline-delimited JSON-RPC at it,
 * so every assertion is about the protocol, not about our objects.
 *
 * Standards applied (from the cc-pw-qe-harness project):
 *  - a test proves behaviour: each case asserts an observable outcome
 *  - titles read "should <behaviour> when <condition>"
 *  - no inventory counts anywhere; name the command instead
 *  - a fresh server process per test - no shared mutable state
 *  - mutations must be caught: npm run mutate proves these assertions bite
 *
 * DELIBERATELY NOT COVERED - silence must not read as coverage:
 *  - MRTR "input_required" (the modern wire shape): unreachable over this stdio
 *    entry, which serves the legacy era (server/discover answers -32601 here).
 *    Covered instead by the HTTP entry.
 *  - the Streamable HTTP entry as a whole: headers, 400s, 405s, no sessions.
 *  - live NWS network calls: these tests must not depend on the internet.
 *  - anything outside Windows + Node 24.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// build/tests/wire.test.js  ->  ../../build/index.js
const SERVER = path.resolve(here, "../../build/index.js");

type Msg = Record<string, any>;

class StdioPeer {
  private child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
  lines: string[] = [];
  private buffer = "";
  private stderr = "";

  constructor() {
    this.child.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString();
      let at: number;
      while ((at = this.buffer.indexOf("\n")) >= 0) {
        this.lines.push(this.buffer.slice(0, at));
        this.buffer = this.buffer.slice(at + 1);
      }
    });
    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString();
    });
  }

  send(message: Msg): void {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  /** Bounded poll, not a sleep: it returns as soon as the line arrives. */
  async waitFor(match: (m: Msg) => boolean, timeoutMs = 10000): Promise<Msg> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const line of this.lines) {
        let parsed: Msg;
        try {
          parsed = JSON.parse(line) as Msg;
        } catch {
          continue;
        }
        if (match(parsed)) return parsed;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("timed out waiting for a reply. stderr was:\n" + this.stderr);
  }

  parsedLines(): Msg[] {
    return this.lines.map((line) => JSON.parse(line) as Msg);
  }

  /** Legacy-era handshake. `clientCapabilities` decides what the server may ask us. */
  async handshake(clientCapabilities: Record<string, unknown> = {}): Promise<void> {
    this.send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: clientCapabilities,
        clientInfo: { name: "wire-test", version: "1.0.0" },
      },
    });
    await this.waitFor((m) => m.id === 1);
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async callTool(id: number, name: string, args: Record<string, unknown>): Promise<Msg> {
    this.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    return this.waitFor((m) => m.id === id);
  }

  stop(): void {
    this.child.kill();
  }
}

const REGISTERED_TOOLS = [
  "get_alerts",
  "get_forecast",
  "confirm_and_fetch_alerts",
  "two_round_forecast",
  "mrtr_never_completes",
  "always_fails",
  "throws_unexpected",
];

type FakeRoute = { status: number; body: unknown };

/**
 * A stand-in for api.weather.gov, so the upstream paths are tested without the internet.
 * The spawned server inherits NWS_API_BASE from this process. The response shapes are
 * copied from the live API (2026-09-15): problem+json with a status, title/detail and
 * parameterErrors.
 */
async function withFakeNws(routes: (base: string) => Record<string, FakeRoute>, run: () => Promise<void>): Promise<void> {
  let table: Record<string, FakeRoute> = {};
  const fake = createServer((req, res) => {
    const route = table[String(req.url)] ?? { status: 404, body: { title: "Not Found", status: 404 } };
    res.writeHead(route.status, {
      "content-type": route.status === 200 ? "application/geo+json" : "application/problem+json",
    });
    res.end(JSON.stringify(route.body));
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + (fake.address() as AddressInfo).port;
  table = routes(base);

  const previous = process.env.NWS_API_BASE;
  process.env.NWS_API_BASE = base;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.NWS_API_BASE;
    else process.env.NWS_API_BASE = previous;
    fake.close();
  }
}

test("should return the upstream alerts as a plain result when the weather API answers 200", async () => {
  await withFakeNws(
    () => ({
      "/alerts/active?area=CA": {
        status: 200,
        body: { features: [{ properties: { event: "Heat Advisory", severity: "Moderate", areaDesc: "Inland Empire" } }] },
      },
    }),
    async () => {
      const peer = new StdioPeer();
      try {
        await peer.handshake();
        const reply = (await peer.callTool(20, "get_alerts", { state: "ca" })) as any;
        assert.equal(reply.result.isError, undefined, "a successful lookup must not be flagged as an error");
        assert.match(String(reply.result.content[0].text), /Heat Advisory/);
      } finally {
        peer.stop();
      }
    },
  );
});

test("should return isError true naming the HTTP status when the weather API rejects the state code", async () => {
  await withFakeNws(
    () => ({
      "/alerts/active?area=ZZ": {
        status: 400,
        body: {
          title: "Bad Request",
          status: 400,
          parameterErrors: [{ parameter: "query.area[0]", message: "Does not have a value in the enumeration" }],
        },
      },
    }),
    async () => {
      const peer = new StdioPeer();
      try {
        await peer.handshake();
        const reply = (await peer.callTool(21, "get_alerts", { state: "ZZ" })) as any;
        assert.equal(reply.error, undefined, "an upstream failure is an execution error, not a protocol error");
        assert.equal(reply.result.isError, true);
        assert.match(String(reply.result.content[0].text), /HTTP 400/);
        assert.match(String(reply.result.content[0].text), /enumeration/, "the API's own detail must reach the model");
      } finally {
        peer.stop();
      }
    },
  );
});

test("should return isError true when the forecast point is outside NWS coverage", async () => {
  await withFakeNws(
    () => ({
      "/points/51.5072,-0.1276": {
        status: 404,
        body: { title: "Data Unavailable For Requested Point", status: 404, detail: "Unable to provide data for requested point 51.5072,-0.1276" },
      },
    }),
    async () => {
      const peer = new StdioPeer();
      try {
        await peer.handshake();
        const reply = (await peer.callTool(22, "get_forecast", { latitude: 51.5072, longitude: -0.1276 })) as any;
        assert.equal(reply.result.isError, true);
        assert.match(String(reply.result.content[0].text), /HTTP 404/);
        assert.match(String(reply.result.content[0].text), /Unable to provide data/);
      } finally {
        peer.stop();
      }
    },
  );
});

test("should follow the points link to the forecast when both upstream calls succeed", async () => {
  await withFakeNws(
    (base) => ({
      "/points/47.6062,-122.3321": { status: 200, body: { properties: { forecast: base + "/gridpoints/SEW/125,68/forecast" } } },
      "/gridpoints/SEW/125,68/forecast": {
        status: 200,
        body: { properties: { periods: [{ name: "Tonight", temperature: 0, temperatureUnit: "F", shortForecast: "Clear" }] } },
      },
    }),
    async () => {
      const peer = new StdioPeer();
      try {
        await peer.handshake();
        const reply = (await peer.callTool(23, "get_forecast", { latitude: 47.6062, longitude: -122.3321 })) as any;
        assert.equal(reply.result.isError, undefined);
        const text = String(reply.result.content[0].text);
        assert.match(text, /Tonight/);
        assert.match(text, /Temperature: 0°F/, "a zero reading is a value, not 'Unknown'");
      } finally {
        peer.stop();
      }
    },
  );
});

test("should emit nothing but valid JSON-RPC on stdout when the client lists tools", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    await peer.waitFor((m) => m.id === 2);

    assert.ok(peer.lines.length > 0, "expected at least one stdout line");
    // A stray console.log lands here and JSON.parse throws - the exact failure
    // the spec forbids on stdout.
    for (const parsed of peer.parsedLines()) {
      assert.equal(parsed.jsonrpc, "2.0", "every stdout line must be JSON-RPC 2.0");
    }
  } finally {
    peer.stop();
  }
});

test("should name every registered tool when the client lists tools", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const reply = (await peer.waitFor((m) => m.id === 2)) as any;
    const names: string[] = reply.result.tools.map((tool: any) => tool.name);
    for (const expected of REGISTERED_TOOLS) {
      assert.ok(names.includes(expected), "tools/list is missing: " + expected);
    }
  } finally {
    peer.stop();
  }
});

test("should advertise a title and annotations for every tool a client would display", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const reply = (await peer.waitFor((m) => m.id === 2)) as any;
    for (const tool of reply.result.tools) {
      assert.ok(tool.title, `tool ${tool.name} has no title for a client to show`);
      assert.ok(tool.description, `tool ${tool.name} has no description`);
      assert.ok(tool.annotations, `tool ${tool.name} declares no annotations`);
      assert.equal(typeof tool.annotations.readOnlyHint, "boolean", `tool ${tool.name} has no readOnlyHint`);
    }
    // Only the two live lookups promise structured output.
    const withOutput = reply.result.tools.filter((tool: any) => tool.outputSchema).map((tool: any) => tool.name);
    assert.deepEqual(withOutput.sort(), ["get_alerts", "get_forecast"]);
  } finally {
    peer.stop();
  }
});

test("should return structuredContent matching the advertised outputSchema when alerts are fetched", async () => {
  await withFakeNws(
    () => ({
      "/alerts/active?area=CA": {
        status: 200,
        body: { features: [{ properties: { event: "Heat Advisory", severity: "Moderate", areaDesc: "Inland Empire", status: "Actual", headline: "Hot" } }] },
      },
    }),
    async () => {
      const peer = new StdioPeer();
      try {
        await peer.handshake();
        const reply = (await peer.callTool(30, "get_alerts", { state: "CA" })) as any;
        const structured = reply.result.structuredContent;
        assert.ok(structured, "a declared outputSchema obliges the server to return structuredContent");
        assert.equal(structured.state, "CA");
        assert.equal(structured.count, 1);
        assert.equal(structured.alerts[0].event, "Heat Advisory");
        assert.equal(structured.alerts[0].severity, "Moderate");
      } finally {
        peer.stop();
      }
    },
  );
});

test("should omit structuredContent when the upstream call fails, since the result is an error", async () => {
  await withFakeNws(
    () => ({ "/alerts/active?area=ZZ": { status: 400, body: { title: "Bad Request", status: 400 } } }),
    async () => {
      const peer = new StdioPeer();
      try {
        await peer.handshake();
        const reply = (await peer.callTool(31, "get_alerts", { state: "ZZ" })) as any;
        assert.equal(reply.result.isError, true);
        assert.equal(reply.result.structuredContent, undefined, "an error result carries no structured output");
      } finally {
        peer.stop();
      }
    },
  );
});

test("should return isError true as a result when a tool fails", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const reply = (await peer.callTool(3, "always_fails", {})) as any;
    assert.equal(reply.error, undefined, "an execution failure must NOT be a JSON-RPC error");
    assert.equal(reply.result.isError, true);
  } finally {
    peer.stop();
  }
});

test("should return isError true with a validation message when an argument violates the schema (SEP-1303)", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const reply = (await peer.callTool(4, "get_alerts", { state: "California" })) as any;
    assert.equal(reply.error, undefined, "a schema violation is not a protocol error here");
    assert.equal(reply.result.isError, true);
    assert.match(String(reply.result.content[0].text), /validation/i);
  } finally {
    peer.stop();
  }
});

test("should return isError true when a required argument is missing", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const reply = (await peer.callTool(5, "get_alerts", {})) as any;
    assert.equal(reply.result.isError, true);
    assert.match(String(reply.result.content[0].text), /expected string, received undefined/i);
  } finally {
    peer.stop();
  }
});

test("should reject with -32602 when the tool name is unknown", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const reply = (await peer.callTool(6, "does_not_exist", {})) as any;
    assert.ok(reply.error, "expected a JSON-RPC error for an unknown tool");
    assert.equal(reply.error.code, -32602);
    assert.match(String(reply.error.message), /not found/i);
  } finally {
    peer.stop();
  }
});

test("should keep the session usable when a tool throws", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const threw = (await peer.callTool(7, "throws_unexpected", {})) as any;
    assert.equal(threw.error, undefined);
    assert.equal(threw.result.isError, true);

    peer.send({ jsonrpc: "2.0", id: 8, method: "tools/list" });
    const after = (await peer.waitFor((m) => m.id === 8)) as any;
    const names: string[] = after.result.tools.map((tool: any) => tool.name);
    assert.ok(names.includes("get_alerts"), "the session must still answer after a tool threw");
  } finally {
    peer.stop();
  }
});

test("should refuse to request input when the client did not declare the capability", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake({}); // no elicitation declared
    const reply = (await peer.callTool(9, "confirm_and_fetch_alerts", { state: "NY" })) as any;
    assert.equal(reply.result.isError, true);
    assert.match(String(reply.result.content[0].text), /did not declare the required capability/i);
  } finally {
    peer.stop();
  }
});

test("should issue a server-to-client request when the legacy client declared the capability", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake({ elicitation: {} });
    peer.send({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "confirm_and_fetch_alerts", arguments: { state: "NY" } },
    });

    const asked = await peer.waitFor((m) => m.method === "elicitation/create");
    assert.equal(typeof asked.id, "number", "a server-initiated request must carry an id");
    assert.match(String((asked.params as any).message), /alerts for NY/i);
    // Legacy era: the tool call stays open, answered only after we reply.
    const answered = peer.parsedLines().some((m) => m.id === 10);
    assert.equal(answered, false, "the tool call must remain pending while the server waits for us");
  } finally {
    peer.stop();
  }
});

test("should answer -32601 for server/discover on this stdio entry (it serves the legacy era)", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 11, method: "server/discover", params: {} });
    const reply = (await peer.waitFor((m) => m.id === 11)) as any;
    assert.equal(reply.error?.code, -32601, "modern discovery is not served over this stdio entry");
  } finally {
    peer.stop();
  }
});
test("should list the reference resources when the client asks", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    // The list comes in pages, so a client that stops at the first reply misses most of it.
    const uris: string[] = [];
    let cursor: string | undefined;
    for (let id = 12; id < 22; id++) {
      peer.send({ jsonrpc: "2.0", id, method: "resources/list", ...(cursor === undefined ? {} : { params: { cursor } }) });
      const reply = (await peer.waitFor((m) => m.id === id)) as any;
      uris.push(...reply.result.resources.map((resource: any) => resource.uri));
      cursor = reply.result.nextCursor;
      if (cursor === undefined) break;
    }
    assert.equal(cursor, undefined, "the list never ended");
    for (const expected of ["weather://alert-severity", "weather://units", "weather://coordinates"]) {
      assert.ok(uris.includes(expected), "resources/list is missing: " + expected);
    }
  } finally { peer.stop(); }
});

test("should return the severity scale as markdown when that resource is read", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({
      jsonrpc: "2.0", id: 13, method: "resources/read",
      params: { uri: "weather://alert-severity" },
    });
    const reply = (await peer.waitFor((m) => m.id === 13)) as any;
    const contents = reply.result.contents[0];
    assert.equal(contents.mimeType, "text/markdown");
    assert.match(String(contents.text), /Extreme/);
  } finally { peer.stop(); }
});

test("should list the prompts with their arguments when the client asks", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 14, method: "prompts/list" });
    const reply = (await peer.waitFor((m) => m.id === 14)) as any;
    const byName = new Map(reply.result.prompts.map((prompt: any) => [prompt.name, prompt]));
    assert.ok(byName.has("plan_outdoor_activity"), "missing plan_outdoor_activity");
    assert.ok(byName.has("explain_alert"), "missing explain_alert");
    const args = (byName.get("plan_outdoor_activity") as any).arguments.map((arg: any) => arg.name);
    assert.ok(args.includes("location") && args.includes("when"), "plan_outdoor_activity should declare location and when");
  } finally { peer.stop(); }
});

test("should expand a prompt into messages with the arguments substituted", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({
      jsonrpc: "2.0", id: 15, method: "prompts/get",
      params: { name: "plan_outdoor_activity", arguments: { location: "Seattle", when: "Saturday" } },
    });
    const reply = (await peer.waitFor((m) => m.id === 15)) as any;
    const text = String(reply.result.messages[0].content.text);
    assert.match(text, /Seattle/);
    assert.match(text, /Saturday/);
  } finally { peer.stop(); }
});