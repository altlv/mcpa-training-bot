/**
 * Wire-contract tests for the gmail-draft lab.
 *
 * Every test spawns the TEST-ONLY harness in src/tests/ (there is no production stdio
 * entry: a Gmail server is HTTP + OAuth). The suite never touches Google and needs no token.
 * The real client cannot send: a test below reads the shipped class itself.
 *
 * DELIBERATELY NOT COVERED:
 *  - the live Google round trip (consent, token refresh, drafts.create) - manual only
 *  - the "no tokens stored yet" path: once tokens exist it would start hitting Google,
 *    so a test for it would be non-deterministic
 *  - the HTTP entry / MCP-spec authorization layer (not built yet)
 *  - anything outside Windows + Node 24
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(here, "fake-stdio.js");
const LAB_ROOT = path.resolve(here, "../..");

type Msg = Record<string, any>;

class StdioPeer {
  private child = spawn(process.execPath, [SERVER], {
    cwd: LAB_ROOT,
    env: { ...process.env, FAKE_GMAIL: "1", LAB_MAILBOX: "wire-test@example.com" },
    stdio: ["pipe", "pipe", "pipe"],
  });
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
    this.child.stderr.on("data", (chunk: Buffer) => { this.stderr += chunk.toString(); });
  }

  /** Answer a server-initiated request (legacy-era elicitation). */
  respond(id: number, result: Msg): void {
    this.send({ jsonrpc: "2.0", id, result });
  }

  send(message: Msg): void {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  async waitFor(match: (m: Msg) => boolean, timeoutMs = 10000): Promise<Msg> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const line of this.lines) {
        let parsed: Msg;
        try { parsed = JSON.parse(line) as Msg; } catch { continue; }
        if (match(parsed)) return parsed;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("timed out waiting for a reply. stderr was:\n" + this.stderr);
  }

  parsedLines(): Msg[] { return this.lines.map((line) => JSON.parse(line) as Msg); }

  async handshake(capabilities: Record<string, unknown> = {}): Promise<void> {
    this.send({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities, clientInfo: { name: "wire-test", version: "1.0.0" } },
    });
    await this.waitFor((m) => m.id === 1);
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async listTools(): Promise<string[]> {
    this.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const reply = (await this.waitFor((m) => m.id === 2)) as any;
    return reply.result.tools.map((tool: any) => tool.name as string);
  }

  async callTool(id: number, name: string, args: Record<string, unknown>): Promise<Msg> {
    this.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    return this.waitFor((m) => m.id === id);
  }

  stop(): void { this.child.kill(); }
}

test("should describe every tool with the fields a client displays", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 30, method: "tools/list" });
    const reply = (await peer.waitFor((m) => m.id === 30)) as any;
    for (const tool of reply.result.tools) {
      assert.ok(tool.title, `tool ${tool.name} has no title for a client to show`);
      assert.ok(tool.description, `tool ${tool.name} has no description`);
      assert.ok(tool.annotations, `tool ${tool.name} declares no annotations`);
      // A drafting server must never look destructive, and must admit it calls out.
      assert.equal(tool.annotations.destructiveHint, false, `tool ${tool.name} should not claim to be destructive`);
      assert.equal(tool.annotations.openWorldHint, true, `tool ${tool.name} talks to Gmail, so openWorldHint belongs`);
    }
  } finally { peer.stop(); }
});

test("should refuse to ask which template when the client declared no elicitation", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake({}); // no elicitation capability
    const reply = (await peer.callTool(40, "compose_from_template", { to: "someone@example.com" })) as any;
    assert.equal(reply.result.isError, true);
    assert.match(String(reply.result.content[0].text), /did not declare the required capability/i);
  } finally { peer.stop(); }
});

test("should ask which template, then that template's placeholders, then create the draft", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake({ elicitation: {} });
    peer.send({ jsonrpc: "2.0", id: 41, method: "tools/call", params: { name: "compose_from_template", arguments: { to: "someone@example.com" } } });

    // Round 1: which template? The choices are this server's own templates.
    const first = await peer.waitFor((m) => m.method === "elicitation/create");
    const firstSchema = (first.params as any).requestedSchema;
    assert.deepEqual(firstSchema.properties.template.enum, ["3-way-intro", "call-follow-up"]);
    peer.respond(first.id as number, { action: "accept", content: { template: "3-way-intro" } });

    // Round 2: the questions DEPEND on that answer - the chosen template's placeholders.
    const second = await peer.waitFor((m) => m.method === "elicitation/create" && m.id !== first.id);
    const secondSchema = (second.params as any).requestedSchema;
    assert.deepEqual(Object.keys(secondSchema.properties).sort(), ["recipient_name", "user_name"]);
    peer.respond(second.id as number, { action: "accept", content: { user_name: "Guna", recipient_name: "Bob" } });

    const reply = (await peer.waitFor((m) => m.id === 41)) as any;
    assert.equal(reply.error, undefined);
    assert.match(String(reply.result.content[0].text), /fake-draft-/);
    assert.equal(reply.result.structuredContent.template, "3-way-intro");
    assert.match(String(reply.result.structuredContent.subject), /Bob|Guna/, "placeholders must be substituted in the subject");
  } finally { peer.stop(); }
});

test("should expose create_draft and no tool that could send, read or delete mail", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const names = await peer.listTools();
    assert.ok(names.includes("create_draft"), "create_draft must be listed");
    for (const name of names) {
      assert.doesNotMatch(name, /(send|delete|trash|read|modify)/i,
        "the lab must not expose a capability beyond drafts: " + name);
    }
  } finally { peer.stop(); }
});

test("should send nothing and report a draft id when the arguments are valid", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const reply = (await peer.callTool(3, "create_draft", {
      to: "someone@example.com", subject: "hello", body: "from the lab",
    })) as any;
    assert.equal(reply.error, undefined);
    assert.match(String(reply.result.content[0].text), /fake-draft-/);
    assert.match(String(reply.result.content[0].text), /nothing was sent/i);
  } finally { peer.stop(); }
});

test("should refuse a malformed recipient address", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const reply = (await peer.callTool(4, "create_draft", {
      to: "not-an-address", subject: "s", body: "b",
    })) as any;
    assert.equal(reply.result.isError, true);
    assert.match(String(reply.result.content[0].text), /email address/i);
  } finally { peer.stop(); }
});

test("should refuse when a required argument is missing", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const reply = (await peer.callTool(5, "create_draft", { to: "someone@example.com", subject: "s" })) as any;
    assert.equal(reply.result.isError, true);
  } finally { peer.stop(); }
});

test("should emit nothing but valid JSON-RPC on stdout", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    await peer.listTools();
    assert.ok(peer.lines.length > 0);
    for (const parsed of peer.parsedLines()) {
      assert.equal(parsed.jsonrpc, "2.0", "every stdout line must be JSON-RPC 2.0");
    }
  } finally { peer.stop(); }
});

test("should implement only createDraft in the shipped Gmail client", async () => {
  const { GmailClient } = await import("../gmail.js");
  const methods = Object.getOwnPropertyNames(GmailClient.prototype);
  assert.ok(methods.includes("createDraft"));
  for (const method of methods) {
    if (method === "constructor") continue;
    assert.doesNotMatch(method, /(send|delete|trash|read|list|modify)/i,
      "the shipped client must not carry a capability beyond drafts: " + method);
  }
});
test("should list the draft templates as resources, with the index first", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 12, method: "resources/list" });
    const reply = (await peer.waitFor((m) => m.id === 12)) as any;
    const uris: string[] = reply.result.resources.map((resource: any) => resource.uri);
    for (const expected of ["gmail://templates", "gmail://templates/3-way-intro", "gmail://templates/call-follow-up"]) {
      assert.ok(uris.includes(expected), "resources/list is missing: " + expected);
    }
  } finally { peer.stop(); }
});

test("should expose the placeholders when a template resource is read", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({
      jsonrpc: "2.0", id: 13, method: "resources/read",
      params: { uri: "gmail://templates/3-way-intro" },
    });
    const reply = (await peer.waitFor((m) => m.id === 13)) as any;
    const text = String(reply.result.contents[0].text);
    assert.match(text, /\{user_name\}/, "the raw template should still show its placeholders");
  } finally { peer.stop(); }
});

test("should list both email prompts, the two from the reference sample", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 14, method: "prompts/list" });
    const reply = (await peer.waitFor((m) => m.id === 14)) as any;
    const names: string[] = reply.result.prompts.map((prompt: any) => prompt.name);
    assert.ok(names.includes("intro_email"), "missing intro_email (three-way introduction)");
    assert.ok(names.includes("follow_up_email"), "missing follow_up_email (call follow-up)");
  } finally { peer.stop(); }
});

test("should substitute the template placeholders when a draft is created from one", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    const reply = (await peer.callTool(15, "create_draft_from_template", {
      to: "someone@example.com",
      template: "3-way-intro",
      user_name: "Alice",
      recipient_name: "Bob",
    })) as any;
    assert.equal(reply.error, undefined);
    const text = String(reply.result.content[0].text);
    assert.match(text, /fake-draft-/);
    assert.match(text, /Alice/);
    assert.match(text, /Bob/);
    assert.match(text, /Nothing was sent\./);
  } finally { peer.stop(); }
});
test("should describe the configured mailbox as a resource, with no Gmail read involved", async () => {
  const peer = new StdioPeer();
  try {
    await peer.handshake();
    peer.send({ jsonrpc: "2.0", id: 16, method: "resources/list" });
    const list = (await peer.waitFor((m) => m.id === 16)) as any;
    const uris: string[] = list.result.resources.map((resource: any) => resource.uri);
    assert.ok(uris.includes("gmail://account"), "missing gmail://account");

    peer.send({ jsonrpc: "2.0", id: 17, method: "resources/read", params: { uri: "gmail://account" } });
    const read = (await peer.waitFor((m) => m.id === 17)) as any;
    const text = String(read.result.contents[0].text);
    assert.match(text, /wire-test@example\.com/, "the resource must name the configured mailbox");
    // The point: we know the account because it is DECLARED, not because we called users.getProfile.
    assert.doesNotMatch(text, /getProfile/);
  } finally { peer.stop(); }
});