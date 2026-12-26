/**
 * Which exchange a transcript entry belongs to (public/js/lab-exchanges.js).
 * The page shows a response with its request; these are the protocol rules that decide which.
 */
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert');
const { createExchanges } = require('../public/js/lab-exchanges.js');

let exchanges;
const down = (message) => exchanges.place({ direction: 'down', message: { jsonrpc: '2.0', ...message } });
const up = (message) => exchanges.place({ direction: 'up', message: { jsonrpc: '2.0', ...message } });
const call = (id, name, extra) => down({ id, method: 'tools/call', params: { name, ...extra } });

describe('Transcript exchanges', () => {
  beforeEach(() => { exchanges = createExchanges(); });

  it('keeps the three handshake messages together, done only after initialized', () => {
    const handshake = down({ id: 1, method: 'initialize' });
    assert.strictEqual(up({ id: 1, result: {} }), handshake);
    assert.strictEqual(exchanges.finished('handshake'), false);
    assert.strictEqual(down({ method: 'notifications/initialized' }), handshake);
    assert.strictEqual(exchanges.finished('handshake'), true);
  });

  it('puts replies that arrive out of order with their own requests', () => {
    const first = call(1, 'slow');
    const second = call(2, 'fast');
    assert.strictEqual(up({ id: 2, result: {} }), second);
    assert.strictEqual(first.status, 'waiting');
    assert.strictEqual(up({ id: 1, result: {} }), first);
  });

  it('keeps a server request apart from our own request with the same id', () => {
    const list = down({ id: 0, method: 'tools/list' });
    up({ id: 0, result: { tools: [] } });
    const quiz = call(1, 'quiz_me');
    assert.strictEqual(up({ id: 0, method: 'elicitation/create' }), quiz);
    assert.strictEqual(quiz.status, 'asking');
    assert.strictEqual(down({ id: 0, result: { action: 'accept' } }), quiz);
    assert.strictEqual(quiz.status, 'waiting');
    assert.strictEqual(up({ id: 1, result: {} }), quiz);
    assert.deepStrictEqual([list.status, quiz.status], ['done', 'done']);
  });

  it('continues the same exchange when an MRTR call is retried under a new id', () => {
    const ask = call(1, 'forecast');
    up({ id: 1, result: { resultType: 'input_required', requestState: 's' } });
    assert.strictEqual(ask.status, 'needs input');
    assert.strictEqual(call(2, 'forecast', { requestState: 's', inputResponses: {} }), ask);
    up({ id: 2, result: {} });
    assert.deepStrictEqual([ask.status, ask.rounds], ['done', 2]);
    assert.notStrictEqual(call(3, 'forecast'), ask, 'a fresh call is a new exchange');
  });

  it('tells a protocol error, a failed tool and a refusal before MCP apart', () => {
    const unknown = call(1, 'nope');
    up({ id: 1, error: { code: -32602 } });
    const failing = call(2, 'always_fails');
    up({ id: 2, result: { isError: true } });
    const refused = call(3, 'whoami');
    exchanges.place({ direction: 'http', text: '← HTTP 401', replyTo: 3, status: 401 });
    assert.deepStrictEqual([unknown, failing, refused].map((e) => e.status), ['failed', 'tool failed', 'refused']);
  });

  it('offers only a request that is still running for cancellation, never the handshake', () => {
    down({ id: 1, method: 'initialize' });
    assert.deepStrictEqual(exchanges.cancellable(), []);
    up({ id: 1, result: {} });
    const quiz = call(2, 'quiz_me');
    assert.deepStrictEqual(exchanges.cancellable(), [2]);
    assert.strictEqual(down({ method: 'notifications/cancelled', params: { requestId: 2 } }), quiz);
    assert.strictEqual(quiz.status, 'cancelled');
    assert.deepStrictEqual(exchanges.cancellable(), []);
    up({ id: 2, result: {} });
    assert.strictEqual(quiz.status, 'cancelled', 'a late reply does not revive it');
  });

  it('puts HTTP details with the request they carried, and leaves server logs outside', () => {
    const list = down({ id: 1, method: 'tools/list' });
    call(2, 'other');
    assert.strictEqual(exchanges.place({ direction: 'system', text: 'HTTP 200', about: 1 }), list);
    assert.strictEqual(exchanges.place({ direction: 'stderr', text: 'log' }), null);
  });
});
