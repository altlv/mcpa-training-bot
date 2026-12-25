/**
 * Lab challenges: what to send, and how to read what came back.
 *
 * The verdict never comes from this file. It comes from classify() reading the server's real
 * reply; `expected` only says whether the explanation below still describes that reply.
 * test/lab-challenges.test.js plays every challenge against the real servers.
 *
 * `questions` lists the bank questions a challenge demonstrates. The exam review uses it to offer
 * a missed question's challenge, so list a question only if the reply here settles it.
 */
(function (root) {
  const KINDS = [
    { id: 'result', label: 'A normal result' },
    { id: 'toolError', label: 'A result with isError: true' },
    { id: 'error', label: 'A JSON-RPC error' },
    { id: 'asks', label: 'A question back to you' },
    { id: 'none', label: 'No reply at all' },
  ];

  /** Which kind of answer is this? null means "not an answer to a request". */
  function classify(message) {
    if (!message || typeof message !== 'object') return null;
    if (message.method === 'elicitation/create' && message.id !== undefined) return 'asks';
    if (message.error) return 'error';
    if (!message.result) return null;
    if (message.result.resultType === 'input_required') return 'asks';
    return message.result.isError === true ? 'toolError' : 'result';
  }

  const SETS = [
    {
      labId: 'mcpa-stdio',
      name: 'Quiz bot',
      about: 'Runs on your computer, older 2025 protocol',
      challenges: [
        { id: 'list-tools', questions: ['ch10-q4', 'ch5-m1', 'ch5-q4'],
          story: 'You ask the server which tools it has.', method: 'tools/list', expected: 'result',
          why: 'Listing is a plain request. The result carries each tool\'s name, description and inputSchema, which is all a model gets to choose from.' },
        { id: 'call-tool', questions: ['ch11-q4', 'ch11-m1'],
          story: 'You call a search tool and give it everything it needs.', method: 'tools/call', params: { name: 'search_concepts', arguments: { query: 'MRTR' } }, expected: 'result',
          why: 'Valid name, valid arguments, and the tool did its work: an ordinary result.' },
        { id: 'missing-tool-argument', questions: ['ch11-m2'],
          story: 'You call the same tool but forget the required "query".', method: 'tools/call', params: { name: 'search_concepts', arguments: {} }, expected: 'toolError',
          why: 'Arguments that fail validation are a tool execution error. It arrives inside a normal result with isError: true, so the model can read it and try again.' },
        { id: 'missing-resource', questions: ['ch3-q6'],
          story: 'You read a resource that does not exist.', method: 'resources/read', params: { uri: 'mcpa://nope' }, expected: 'error',
          why: 'A missing resource is a protocol error. In 2026-07-28 the code is -32602; servers on older revisions may send -32002. isError belongs to tool results only.' },
        { id: 'missing-prompt-argument', questions: ['ch3-m2', 'ch3-q5'],
          story: 'You ask for a prompt but leave out its required argument.', method: 'prompts/get', params: { name: 'teach-concept', arguments: {} }, expected: 'error',
          why: 'Prompts have no isError. Missing prompt arguments are reported as a JSON-RPC error, -32602 Invalid params.' },
        { id: 'legacy-elicitation', questions: ['ch1-q21'],
          story: 'You call a tool that needs to know which topic you want.', method: 'tools/call', params: { name: 'quiz_me', arguments: {} }, expected: 'asks',
          why: 'This is elicitation. On the older protocol the server sends you its own request, elicitation/create, and the tool call waits for your answer.' },
        { id: 'notification', questions: ['ch11-q1'],
          story: 'You tell the server you no longer need request 9999.', method: 'notifications/cancelled', params: { requestId: 9999, reason: 'changed my mind' }, notification: true, expected: 'none',
          why: 'It has no id, so it is a notification, and the receiver must never answer a notification.' },
        { id: 'discover-on-legacy', questions: ['ch10-q6', 'ch15-q1'],
          story: 'You try server/discover, a 2026 method, on this 2025 server.', method: 'server/discover', expected: 'error',
          why: 'The server has never heard of the method: -32601 Method not found. That is how a client can tell it is talking to an older server.' },
      ],
    },
    {
      labId: 'weather-http',
      name: 'Weather',
      about: 'Runs over HTTP, current 2026-07-28 protocol',
      challenges: [
        { id: 'read-resource', questions: ['ch1-q18'],
          story: 'You read a weather resource that exists.', method: 'resources/read', params: { uri: 'weather://alert-severity' }, expected: 'result',
          why: 'The application asked for data by URI and got it. No tool ran and no model was involved.' },
        { id: 'unknown-tool', questions: ['ch3-q2'],
          story: 'You call a tool name that does not exist.', method: 'tools/call', params: { name: 'does_not_exist', arguments: {} }, expected: 'error',
          why: 'An unknown tool is a protocol error, -32602. There is no tool to report a failure, so there is no isError result.' },
        { id: 'wrong-tool-input', questions: [],
          story: 'You ask for alerts but write "California" where a two-letter code belongs.', method: 'tools/call', params: { name: 'get_alerts', arguments: { state: 'California' } }, expected: 'toolError',
          why: 'The tool exists, but its input is wrong. That is a tool execution error, so the model can read it and correct itself to "CA".' },
        { id: 'tool-failure', questions: ['ch3-q1', 'ch2-q2'],
          story: 'You call a tool that always fails while doing its work.', method: 'tools/call', params: { name: 'always_fails', arguments: {} }, expected: 'toolError',
          why: 'The request was fine; the work failed. Failures inside a tool come back as a result with isError: true.' },
        { id: 'input-required', questions: ['ch4-q4', 'ch4-q5', 'ch5-m2'],
          story: 'You call a tool that wants your confirmation first.', method: 'tools/call', params: { name: 'confirm_and_fetch_alerts', arguments: { state: 'NY' } }, expected: 'asks',
          why: 'In 2026-07-28 the server does not send you a request. It ends this one with resultType "input_required", and you retry under a new id with your answer.' },
        { id: 'removed-handshake', questions: ['ch15-q6', 'ch1-m7'],
          story: 'You open with initialize, the old handshake.', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'wire-view', version: '1.0.0' } }, expected: 'error',
          why: 'The handshake was removed in 2026-07-28, so a modern-only server has no such method. Every request now carries its own version and capabilities.' },
        { id: 'missing-prompt-arguments-http', questions: [],
          story: 'You ask for a prompt but leave out its required arguments.', method: 'prompts/get', params: { name: 'plan_outdoor_activity', arguments: {} }, expected: 'error',
          why: 'Missing prompt arguments are a JSON-RPC error, -32602 Invalid params.' },
        { id: 'discover', questions: ['ch2-q3', 'ch2-q5', 'ch15-m2'],
          story: 'You ask a modern server what it supports.', method: 'server/discover', expected: 'result',
          why: 'Every modern server must implement server/discover. It returns supported versions, capabilities and who the server is. Calling it is optional for you.' },
        { id: 'invalid-cursor', questions: ['ch3-m4'],
          story: 'You ask for the next page of resources, but you make the cursor up.', method: 'resources/list', params: { cursor: 'page-2' }, expected: 'error',
          why: 'A cursor is opaque: only the server that issued it can read it. One it does not recognise should get -32602 Invalid params, not the first page again.' },
        { id: 'completion-unsupported', questions: ['ch3-q12', 'ch3-m5'],
          story: 'You ask for argument suggestions, but this server never declared the "completions" capability.', method: 'completion/complete', params: { ref: { type: 'ref/prompt', name: 'plan_outdoor_activity' }, argument: { name: 'location', value: 'Sea' } }, expected: 'error',
          why: 'Completion is optional. A server that does not offer it answers -32601 Method not found, so check its capabilities before you ask.' },
      ],
    },
  ];

  /** The JSON-RPC message for a challenge. A notification gets no id: that is what makes it one. */
  function buildMessage(challenge, id) {
    const message = { jsonrpc: '2.0' };
    if (!challenge.notification) message.id = id;
    message.method = challenge.method;
    if (challenge.params) message.params = JSON.parse(JSON.stringify(challenge.params));
    return message;
  }

  /**
   * Does this reply belong to the message we sent? A notification has no id to match, and the
   * reply to an earlier call may still be on its way, so only an id-less answer (or one naming
   * the cancelled request) would count as the server answering a notification.
   */
  function answers(reply, sent) {
    if (!classify(reply)) return false;
    if (sent.id !== undefined) return reply.id === sent.id || reply.method === 'elicitation/create';
    return reply.id === undefined || reply.id === null || reply.id === (sent.params || {}).requestId;
  }

  /** Find a challenge by a test on it; returns where it sits, or null. */
  function find(test) {
    for (const set of SETS) {
      const index = set.challenges.findIndex(test);
      if (index !== -1) return { set, index, challenge: set.challenges[index] };
    }
    return null;
  }
  const challengeById = (id) => find((challenge) => challenge.id === id);
  const challengeForQuestion = (questionId) => find((challenge) => challenge.questions.includes(questionId));

  const api = { KINDS, SETS, classify, answers, buildMessage, challengeById, challengeForQuestion };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LabChallenges = api;
})(typeof window !== 'undefined' ? window : globalThis);
