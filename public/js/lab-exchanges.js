/**
 * Which exchange does a transcript entry belong to?
 *
 * The transcript arrives as one flat list. The protocol is not flat: a reply answers one
 * request, a legacy server may ask something while a call is open, and an MRTR retry continues
 * the call that asked for input. This file puts every entry in the exchange it belongs to, so
 * the page can show request, what happened meanwhile, and response together.
 *
 * Client ids and server ids are separate id spaces: a server request with id 5 has nothing to
 * do with our request 5.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LabExchanges = api;
})(typeof self !== 'undefined' ? self : this, () => {
  function phaseOf(method) {
    if (method === 'initialize' || method === 'notifications/initialized') return 'handshake';
    if (method === 'server/discover') return 'discover';
    if (/\/list$/.test(method)) return 'lists';
    if (/^(tools\/call|resources\/read|prompts\/get|completion\/complete)$/.test(method)) return 'use';
    return 'other';
  }

  /** The same call, whichever round it is on: a retry has a new id but the same target. */
  const targetOf = ({ method, params = {} }) => [method, params.name || params.uri || ''].join(' ');
  const isRetry = ({ params = {} }) => params.inputResponses !== undefined || params.requestState !== undefined;

  function createExchanges() {
    const ours = new Map();    // id of a request we sent -> its exchange
    const theirs = new Map();  // id of a request the server sent -> its exchange
    const waiting = new Map(); // target of a call that needs input -> its exchange
    const all = [];
    let handshake = null;
    let lastOneWay = null;
    let lastHttp = null;
    let signedIn = false;

    function open(title, phase, status) {
      const exchange = { number: all.length + 1, title, phase, status, rounds: 1 };
      all.push(exchange);
      return exchange;
    }
    /** The call still running, latest first: where something the server sends unasked belongs. */
    const running = () => all.filter((exchange) => exchange.status === 'waiting' || exchange.status === 'asking').pop();

    function fromClient(message) {
      if (message.method === undefined) {
        const exchange = theirs.get(message.id);
        if (exchange && exchange.status === 'asking') exchange.status = 'waiting';
        return exchange || open('reply to nothing', 'other', 'done');
      }
      if (message.id === undefined) {
        if (message.method === 'notifications/initialized' && handshake) {
          if (handshake.status === 'answered') handshake.status = 'done';
          return handshake;
        }
        if (message.method === 'notifications/cancelled') {
          const target = ours.get((message.params || {}).requestId);
          if (target) {
            if (target.status === 'waiting' || target.status === 'asking') target.status = 'cancelled';
            return target;
          }
        }
        lastOneWay = open(message.method, phaseOf(message.method), 'one-way');
        return lastOneWay;
      }
      const previous = isRetry(message) ? waiting.get(targetOf(message)) : undefined;
      const exchange = previous || open(targetOf(message).trim(), phaseOf(message.method), 'waiting');
      if (previous) {
        waiting.delete(targetOf(message));
        exchange.rounds += 1;
        exchange.status = 'waiting';
      }
      if (message.method === 'initialize') handshake = exchange;
      exchange.target = targetOf(message);
      ours.set(message.id, exchange);
      return exchange;
    }

    function fromServer(message) {
      if (message.method !== undefined) {
        if (message.id !== undefined) {
          const exchange = running() || open(message.method, 'other', 'waiting');
          exchange.status = 'asking';
          theirs.set(message.id, exchange);
          return exchange;
        }
        const cancelled = message.method === 'notifications/cancelled' && theirs.get((message.params || {}).requestId);
        return cancelled || running() || open(message.method, 'server', 'one-way');
      }
      const exchange = ours.get(message.id);
      if (!exchange) return open('reply to nothing', 'other', 'failed');
      if (exchange.status === 'cancelled') return exchange;
      if (message.error !== undefined) exchange.status = 'failed';
      else if (message.result && message.result.resultType === 'input_required') {
        exchange.status = 'needs input';
        waiting.set(exchange.target, exchange);
      } else if (message.result && message.result.isError) exchange.status = 'tool failed';
      else exchange.status = exchange === handshake ? 'answered' : 'done';
      return exchange;
    }

    /** The exchange this entry belongs to, or null for a line that is not part of one. */
    function place(entry) {
      if (entry.message) return entry.direction === 'down' ? fromClient(entry.message) : fromServer(entry.message);
      if (entry.replyTo !== undefined && ours.has(entry.replyTo)) {
        const exchange = ours.get(entry.replyTo);
        exchange.status = 'refused';
        return exchange;
      }
      // `about` is set on the HTTP details of one POST: its request id, or null for a notification.
      if (entry.about !== undefined) return entry.about === null ? lastOneWay : ours.get(entry.about) || null;
      if (entry.direction === 'http') {
        if (/^token stored/.test(entry.text || '')) signedIn = true;
        const label = /^→ (.+?): /.exec(entry.text || '');
        if (label) lastHttp = open(label[1], 'signin', 'done');
        return lastHttp;
      }
      return null;
    }

    /** Ids of our requests that still have no answer: the only ones that may be cancelled. */
    const cancellable = () => [...ours].filter(([, exchange]) => exchange.phase !== 'handshake' && (exchange.status === 'waiting' || exchange.status === 'asking')).map(([id]) => id);
    /** Only the steps that have one clear end; asking for one list does not finish the lists. */
    const finished = (step) => step === 'signin' ? signedIn
      : ['handshake', 'discover'].includes(step) && all.some((exchange) => exchange.phase === step && exchange.status === 'done');

    return { place, cancellable, finished };
  }

  return { createExchanges, phaseOf };
});
