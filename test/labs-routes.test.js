/**
 * Wire-contract tests for the Protocol Lab backend (src/routes/labs.js).
 *
 * This is the piece with teeth: it spawns processes, speaks MCP on the browser's behalf, and
 * plays the OAuth client. Every test drives the REAL app over HTTP and asserts an observable
 * outcome - a status, a transcript entry, a refusal - never that a function ran.
 *
 * Standards borrowed from cc-pw-qe-harness:
 *   - a test proves behaviour, and its title states that behaviour
 *   - the suite must notice a fault: `npm run mutate:app` breaks one rule at a time
 *   - blind spots are declared here and in labs/README.md, not left silent
 *
 * DELIBERATELY NOT COVERED:
 *   - public/js/labs.js (the page itself): no DOM tests; exercised by hand
 *   - the Inspector launcher: it shells out to `npx`, so a test would download the Inspector
 *   - the gmail lab through this backend: it needs real Google tokens
 *   - a full OAuth happy path through the callback: that needs a browser consent click;
 *     the failure paths below are the ones a client must get right
 */

require('./support/results-dir');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3998; // not 3000: a running app must not be disturbed
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE = `${ORIGIN}/api/labs`;

let app;
const startedSessions = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForApp() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      await fetch(`${ORIGIN}/api/health`);
      return;
    } catch {
      await sleep(150);
    }
  }
  throw new Error('the app never started on port ' + PORT);
}

async function post(urlPath, body) {
  const response = await fetch(BASE + urlPath, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: text };
  }
}

async function startLab(labId) {
  const reply = await post(`/${labId}/start`, {});
  assert.equal(reply.status, 200, `could not start ${labId}: ${JSON.stringify(reply.body)}`);
  startedSessions.push({ labId, sessionId: reply.body.sessionId });
  return reply.body.sessionId;
}

const send = (labId, sessionId, message) => post(`/${labId}/send`, { sessionId, message });

/** Read the session transcript: the same stream the browser consumes. */
async function transcript(labId, sessionId, settleMs = 1200) {
  await sleep(settleMs);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 1500);
  let raw = '';
  try {
    const response = await fetch(`${BASE}/${labId}/events?sessionId=${sessionId}`, { signal: controller.signal });
    const reader = response.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      raw += Buffer.from(value).toString();
    }
  } catch {
    // aborted on purpose: an SSE stream never ends by itself
  }
  return raw
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5)));
}

before(async () => {
  app = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await waitForApp();
});

after(async () => {
  for (const { labId, sessionId } of startedSessions) {
    await post(`/${labId}/stop`, { sessionId }).catch(() => {});
  }
  if (app) app.kill();
});

// ---------------------------------------------------------------- the whitelist

test('should never hand the browser the command or arguments of a lab', async () => {
  const response = await fetch(BASE);
  const { labs } = await response.json();
  assert.ok(labs.length > 0, 'expected the registry to be listed');
  for (const lab of labs) {
    // A page that learns the command is one step from asking the server to run it.
    assert.equal(lab.command, undefined, `${lab.id} leaked its command`);
    assert.equal(lab.args, undefined, `${lab.id} leaked its arguments`);
    assert.ok(lab.transport, `${lab.id} should say which transport it speaks`);
  }
});

test('should refuse an unknown lab id instead of starting anything', async () => {
  const reply = await post('/definitely-not-a-lab/start', {});
  assert.equal(reply.status, 404);
  assert.match(String(reply.body.error), /unknown lab id/i);
});

test('should refuse a message that is not JSON-RPC', async () => {
  const sessionId = await startLab('mcpa-stdio');
  const reply = await send('mcpa-stdio', sessionId, { hello: 'world' });
  assert.equal(reply.status, 400);
  assert.match(String(reply.body.error), /jsonrpc/i);
});

test('should refuse a send that names a session the lab does not have', async () => {
  const reply = await send('mcpa-stdio', 'not-a-session', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(reply.status, 409);
});

// ---------------------------------------------------------------- stdio labs

test('should spawn a stdio lab and put its reply in the transcript', async () => {
  const sessionId = await startLab('mcpa-stdio');
  await send('mcpa-stdio', sessionId, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'route-test', version: '1' } },
  });

  const entries = await transcript('mcpa-stdio', sessionId);
  const reply = entries.find((entry) => entry.direction === 'up' && entry.message?.id === 1);
  assert.ok(reply, 'the server reply never reached the transcript');
  assert.equal(reply.message.result.serverInfo.name, 'mcpa-teaching-bot');

  const stderr = entries.find((entry) => entry.direction === 'stderr');
  assert.ok(stderr, 'a stdio lab logs to stderr, and the page shows it');
});

test('should report a lab as running while its session is alive, and not after it is stopped', async () => {
  const sessionId = await startLab('mcpa-stdio');
  const before = (await (await fetch(BASE)).json()).labs.find((lab) => lab.id === 'mcpa-stdio');
  assert.equal(before.running, true);
  assert.equal(before.sessionId, sessionId);

  await post('/mcpa-stdio/stop', { sessionId });
  const after = (await (await fetch(BASE)).json()).labs.find((lab) => lab.id === 'mcpa-stdio');
  assert.equal(after.running, false);
  assert.equal(after.sessionId, null);
});

// ---------------------------------------------------------------- modern HTTP labs

test('should complete a modern request that the browser sent without an envelope', async () => {
  const sessionId = await startLab('weather-http');
  await send('weather-http', sessionId, { jsonrpc: '2.0', id: 5, method: 'tools/list' });

  const entries = await transcript('weather-http', sessionId, 2000);
  const sent = entries.find((entry) => entry.direction === 'down' && entry.message?.id === 5);
  assert.ok(sent, 'the message we sent should appear as it went on the wire');
  assert.equal(
    sent.message.params._meta['io.modelcontextprotocol/protocolVersion'],
    '2026-07-28',
    'the backend must add the per-request envelope the modern revision requires',
  );

  const reply = entries.find((entry) => entry.direction === 'up' && entry.message?.id === 5);
  assert.ok(reply, 'no reply arrived - the endpoint would have answered -32602 without the envelope');
  assert.ok(reply.message.result.tools.some((tool) => tool.name === 'get_alerts'));
});

test('should mirror params.uri into Mcp-Name so resources/read is accepted', async () => {
  const sessionId = await startLab('weather-http');
  await send('weather-http', sessionId, {
    jsonrpc: '2.0', id: 6, method: 'resources/read', params: { uri: 'weather://units' },
  });

  const entries = await transcript('weather-http', sessionId, 2000);
  const headerLine = entries.find((entry) => entry.direction === 'system' && /Mcp-Method: resources\/read/.test(entry.text || ''));
  assert.ok(headerLine, 'the transcript should show the headers that went with the request');
  assert.match(headerLine.text, /Mcp-Name: weather:\/\/units/, 'Mcp-Name comes from params.uri for resources/read');

  const reply = entries.find((entry) => entry.direction === 'up' && entry.message?.id === 6);
  assert.ok(reply, 'no reply - a missing Mcp-Name is refused with -32020');
  assert.equal(reply.message.result.contents[0].uri, 'weather://units');
});

// ---------------------------------------------------------------- OAuth client behaviour

test('should pair an HTTP-layer refusal with the request that caused it', async () => {
  const sessionId = await startLab('oauth-http');
  await send('oauth-http', sessionId, { jsonrpc: '2.0', id: 7, method: 'tools/list' });

  const entries = await transcript('oauth-http', sessionId, 2500);
  const refusal = entries.find((entry) => entry.direction === 'http' && entry.status === 401);
  assert.ok(refusal, 'a 401 body is not JSON-RPC, and must still be shown as the answer');
  assert.equal(refusal.replyTo, 7, 'without this the request waits for a reply that never comes');

  const challenge = entries.find((entry) => /WWW-Authenticate/.test(entry.text || ''));
  assert.ok(challenge, 'the challenge is what tells a client where to authorize');
  assert.match(challenge.text, /resource_metadata=/);
});

test('should refuse an authorization callback whose state was never issued', async () => {
  const response = await fetch(`${BASE}/oauth/callback?state=never-issued&code=whatever`);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Unknown state/i);
});

test('should refuse a callback whose issuer is not the one we recorded, and store no token', async () => {
  const sessionId = await startLab('oauth-http');
  const authorize = await post('/oauth-http/oauth/authorize', { sessionId });
  assert.equal(authorize.status, 200, JSON.stringify(authorize.body));
  const state = new URL(authorize.body.authorizeUrl).searchParams.get('state');
  assert.ok(state, 'the client must send state, or it cannot detect a forged callback');

  // RFC 9207: the issuer in the response must match the one recorded before redirecting.
  const response = await fetch(`${BASE}/oauth/callback?state=${state}&code=stolen&iss=https://evil.example`);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Issuer mismatch/i);

  // And the session must still be unauthenticated afterwards.
  await send('oauth-http', sessionId, { jsonrpc: '2.0', id: 8, method: 'tools/list' });
  const entries = await transcript('oauth-http', sessionId, 2000);
  const refusal = entries.filter((entry) => entry.direction === 'http' && entry.status === 401);
  assert.ok(refusal.length > 0, 'a refused callback must not leave a usable token behind');
});
