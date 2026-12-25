/**
 * Lab challenges, played against the real servers.
 *
 * The page judges a guess by the server's actual reply, so a wrong `expected` here would not
 * mark anyone down. It would show an explanation for a reply that never came, which is worse.
 */
require('./support/results-dir');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { KINDS, SETS, classify, answers, buildMessage, challengeById, challengeForQuestion } = require('../public/js/lab-challenges.js');

const ROOT = path.join(__dirname, '..');
const BASE = 'http://127.0.0.1:3058';
const post = (url, body) => fetch(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });

describe('Reading a reply', () => {
  const cases = [
    ['a result', { id: 1, result: { tools: [] } }, 'result'],
    ['a result with isError: false', { id: 1, result: { isError: false, content: [] } }, 'result'],
    ['a failed tool call', { id: 1, result: { isError: true, content: [] } }, 'toolError'],
    ['a protocol error', { id: 1, error: { code: -32602, message: 'x' } }, 'error'],
    ['the modern way to ask', { id: 1, result: { resultType: 'input_required' } }, 'asks'],
    ['the legacy way to ask', { id: 7, method: 'elicitation/create', params: {} }, 'asks'],
    ['an unrelated notification', { method: 'notifications/message', params: {} }, null],
    ['nothing at all', undefined, null],
  ];
  for (const [what, message, kind] of cases) it(`should read ${what} as ${kind}`, () => assert.strictEqual(classify(message), kind));

  it('should give a notification no id, because an id would make it a request', () => {
    const challenge = { method: 'notifications/cancelled', notification: true, params: { requestId: 1 } };
    assert.ok(!('id' in buildMessage(challenge, 5)));
    assert.strictEqual(buildMessage({ method: 'tools/list' }, 5).id, 5);
  });
});

describe('Matching a reply to its request', () => {
  const late = { id: 101, result: { content: [] } };
  it('should not take a late reply to an earlier call as an answer to a notification', () => {
    assert.strictEqual(answers(late, { method: 'notifications/cancelled', params: { requestId: 9999 } }), false);
  });
  it('should notice a server that does answer a notification', () => {
    assert.strictEqual(answers({ id: null, error: { code: -32600 } }, { method: 'notifications/cancelled' }), true);
  });
  it('should match a request by id only', () => {
    assert.strictEqual(answers(late, { id: 101, method: 'tools/call' }), true);
    assert.strictEqual(answers(late, { id: 102, method: 'tools/call' }), false);
  });
});

describe('Linking exam questions to challenges', () => {
  const all = SETS.flatMap((set) => set.challenges);

  it('should give every challenge its own id, because links use it', () => {
    const ids = all.map((c) => c.id);
    assert.ok(ids.every(Boolean));
    assert.strictEqual(new Set(ids).size, ids.length);
    for (const c of all) assert.strictEqual(challengeById(c.id).challenge, c);
  });

  it('should name only questions that exist, each under one challenge', () => {
    const dir = path.join(ROOT, 'data/questions');
    const bank = new Set(fs.readdirSync(dir).flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).questions.map((q) => q.id)));
    const linked = all.flatMap((c) => c.questions);
    assert.deepStrictEqual(linked.filter((id) => !bank.has(id)), []);
    assert.strictEqual(new Set(linked).size, linked.length);
  });

  it('should find nothing for an unknown id or an unlinked question', () => {
    assert.strictEqual(challengeById(null), null);
    assert.strictEqual(challengeById('nope'), null);
    assert.strictEqual(challengeForQuestion('ch16-q6'), null);
  });
});

describe('Every challenge gets the reply its explanation describes', () => {
  let app;

  before(async () => {
    app = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env: { ...process.env, PORT: '3058' }, stdio: 'ignore' });
    for (let i = 0; i < 75; i++) {
      try { if ((await fetch(BASE + '/api/health')).ok) return; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('the app did not start');
  });
  after(() => app.kill());

  for (const set of SETS) {
    const needsBuild = set.labId.startsWith('weather') && !fs.existsSync(path.join(ROOT, 'labs/weather-modern/build/http.js'));
    it(`${set.name} (${set.labId})`, { skip: needsBuild && 'build labs/weather-modern first' }, async () => {
      const lab = `/api/labs/${set.labId}`;
      const started = await (await post(`${lab}/start`)).json();
      assert.ok(started.sessionId, `the lab did not start: ${JSON.stringify(started)}`);
      const { sessionId } = started;

      const replies = [];
      const abort = new AbortController();
      const stream = await fetch(`${BASE}${lab}/events?sessionId=${sessionId}`, { signal: abort.signal });
      const reading = (async () => {
        let buffer = '';
        const decoder = new TextDecoder();
        for await (const chunk of stream.body) {
          buffer += decoder.decode(chunk, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop();
          for (const frame of frames) {
            const data = frame.split('\n').find((line) => line.startsWith('data:'));
            if (data) replies.push(JSON.parse(data.slice(5)));
          }
        }
      })().catch(() => { /* aborted at the end */ });

      const send = (message) => post(`${lab}/send`, { sessionId, message });
      const answerTo = async (match, ms, from = 0) => {
        for (let waited = 0; waited < ms; waited += 50) {
          const hit = replies.slice(from).find((e) => e.direction === 'up' && e.message && match(e.message));
          if (hit) return hit.message;
          await new Promise((r) => setTimeout(r, 50));
        }
        return null;
      };

      try {
        if (set.labId === 'mcpa-stdio') {
          await send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'test', version: '1' } } });
          assert.ok(await answerTo((m) => m.id === 1, 10000), 'no initialize reply');
          await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        }
        let id = 100;
        for (const challenge of set.challenges) {
          const message = buildMessage(challenge, ++id);
          const before = replies.length;
          await send(message);
          if (challenge.notification) {
            await new Promise((r) => setTimeout(r, 1000));
            const unwanted = replies.slice(before).filter((e) => e.direction === 'up' && answers(e.message, message));
            assert.strictEqual(unwanted.length, 0, `${challenge.method} was answered`);
            continue;
          }
          const reply = await answerTo((m) => answers(m, message), 10000, before);
          assert.strictEqual(classify(reply), challenge.expected, `"${challenge.story}" got ${JSON.stringify(reply)}`);
          if (reply.method) await send({ jsonrpc: '2.0', id: reply.id, result: { action: 'decline' } });
        }
      } finally {
        await post(`${lab}/stop`, { sessionId });
        abort.abort();
        await reading;
      }
    });
  }

  it('should use every kind of reply somewhere, so no answer can be ruled out', () => {
    const used = new Set(SETS.flatMap((s) => s.challenges.map((c) => c.expected)));
    assert.deepStrictEqual([...used].sort(), KINDS.map((k) => k.id).sort());
  });
});
