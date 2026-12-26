#!/usr/bin/env node
/**
 * Mutation check for the app-side code the labs page depends on:
 * src/routes/labs.js (the lab runner and OAuth client) and src/mcp/server.js (the quiz bot).
 *
 * "A green suite proves the tests run. It does not prove they would notice a fault."
 * Each mutation below removes ONE rule on purpose; the suite MUST fail. A mutation that
 * survives is an assertion hole, and a skipped anchor is a hole too - both exit non-zero.
 *
 * Sources are restored after every mutation, including after a failure.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const SUITES = [
  'test/labs-routes.test.js',
  'test/mcp-server.test.js',
  'test/docs.test.js',
  'test/data-integrity.test.js',
  'test/api.test.js',
  'test/results.test.js',
  'test/lab-challenges.test.js',
  'test/lab-exchanges.test.js',
];

const MUTATIONS = [
  {
    name: 'id spaces (file a server request under our request with the same id)',
    file: 'public/js/lab-exchanges.js',
    find: 'const exchange = running() || open(message.method',
    replace: 'const exchange = ours.get(message.id) || open(message.method',
  },
  {
    name: 'cancellation (offer a request that already has its answer)',
    file: 'public/js/lab-exchanges.js',
    find: "exchange.phase !== 'handshake' && (exchange.status === 'waiting' || exchange.status === 'asking')",
    replace: "exchange.phase !== 'handshake'",
  },
  {
    name: 'whitelist secrecy (hand the browser each lab\'s argv)',
    file: 'src/routes/labs.js',
    find: "    // Deliberately NOT exposing command/args: the UI has no business knowing them.\n    running:",
    replace: "    args: lab.args,\n    running:",
  },
  {
    name: 'whitelist enforcement (fall back to the first lab for an unknown id)',
    file: 'src/routes/labs.js',
    find: '  return REGISTRY.find((lab) => lab.id === id);',
    replace: '  return REGISTRY.find((lab) => lab.id === id) || REGISTRY[0];',
  },
  {
    name: 'modern envelope (stop adding _meta to a hand-written message)',
    file: 'src/routes/labs.js',
    find: "  if (params._meta && params._meta['io.modelcontextprotocol/protocolVersion']) return { message, added: false };",
    replace: '  return { message, added: false };',
  },
  {
    name: 'Mcp-Name mirroring (never take it from params.uri)',
    file: 'src/routes/labs.js',
    find: "typeof params.uri === 'string' ? params.uri : null",
    replace: 'null',
  },
  {
    name: 'refusal pairing (leave a 401 unattached to its request)',
    file: 'src/routes/labs.js',
    find: '          replyTo: sent.id ?? null,\n          status: response.status,',
    replace: '          status: response.status,',
  },
  {
    name: 'callback state check (accept a state we never issued)',
    file: 'src/routes/labs.js',
    find: "  const flow = pendingAuthorizations.get(String(state || ''));",
    replace: "  const flow = pendingAuthorizations.get(String(state || '')) || { sessionId: 'none', expectedIssuer: '', issParameterSupported: false, redirectUri: '', resource: '', tokenEndpoint: '', clientId: '', verifier: '', variant: 'normal' };",
  },
  {
    name: 'callback issuer check (RFC 9207: accept any iss)',
    file: 'src/routes/labs.js',
    find: '  if (iss ? iss !== flow.expectedIssuer : flow.issParameterSupported) {',
    replace: '  if (false) {',
  },
  {
    name: 'quiz bot elicitation (let the refusal escape as a protocol error)',
    file: 'src/mcp/server.js',
    find: "      return { content: [{ type: 'text', text: 'Cannot ask which topic: ' + error.message }], isError: true };",
    replace: '      throw error;',
  },
  {
    name: 'quiz bot definitions (drop a tool title a client would show)',
    file: 'src/mcp/server.js',
    find: '    title: "Search the cheat sheet",',
    replace: '',
  },
  {
    // The docs said /api/docs for weeks while the app served /api-docs. Moving the mount
    // must now break the suite, not just the reader's afternoon.
    name: 'documented Swagger path (move the mount out from under the README)',
    file: 'src/server.js',
    find: "app.use('/api-docs', swaggerUi.serve",
    replace: "app.use('/api/swagger-ui', swaggerUi.serve",
  },
  {
    // The OAuth lab's ports existed in code before any port table mentioned them.
    name: 'undocumented port (move a lab to a port no document names)',
    file: 'src/routes/labs.js',
    find: '    port: 3001,',
    replace: '    port: 3011,',
  },
  {
    // A tag that belongs to no topic drops silently out of the study picker: its questions
    // become unreachable while every page still looks fine.
    name: 'topic coverage (orphan a tag so no topic offers its questions)',
    file: 'data/topics.json',
    find: '"debugging", "inspector"',
    replace: '"debugging"',
  },
  {
    // If topic filtering stops filtering, picking "Attack patterns" quietly serves the
    // whole bank - the picker would be lying about what it selects.
    name: 'topic filtering (ignore the selection and serve every question)',
    file: 'src/services/questionService.js',
    find: '      if (wanted.has(topic.id)) tags.push(...topic.tags);',
    replace: '      tags.push(...topic.tags);',
  },
  {
    // Exams saved their answers under a name nobody read, and every suite stayed green.
    name: 'exam history shape (save answers where get_weak_areas does not look)',
    file: 'src/routes/exam.js',
    find: '      results: questionResults.map(r => ({',
    replace: '      answers: questionResults.map(r => ({',
  },
  {
    name: 'quiz history (never save a submitted quiz)',
    file: 'src/routes/quiz.js',
    find: "    saveResult('quiz', resultFile);",
    replace: '',
  },
  {
    name: 'exam pool (leave chapter 17 out of every domain again)',
    file: 'src/routes/exam.js',
    find: 'chapters: [9, 13, 14, 17],',
    replace: 'chapters: [9, 13, 14],',
  },
  {
    // The page would still look right, and would mark a correct guess wrong.
    name: 'challenge verdict (read a failed tool call as a normal result)',
    file: 'public/js/lab-challenges.js',
    find: "return message.result.isError === true ? 'toolError' : 'result';",
    replace: "return 'result';",
  },
];

const results = [];
for (const mutation of MUTATIONS) {
  const target = path.join(root, mutation.file);
  const original = readFileSync(target, 'utf8');
  if (!original.includes(mutation.find)) {
    results.push({ name: mutation.name, verdict: 'SKIPPED', detail: 'anchor not found - update this mutation' });
    continue;
  }
  writeFileSync(target, original.replace(mutation.find, mutation.replace));
  try {
    const run = spawnSync(process.execPath, ['--test', ...SUITES], { cwd: root, encoding: 'utf8' });
    const caught = run.status !== 0;
    results.push({
      name: mutation.name,
      verdict: caught ? 'CAUGHT' : 'SURVIVED',
      detail: caught ? 'suite failed as required' : 'the suite still passed - assertion hole',
    });
  } finally {
    writeFileSync(target, original);
  }
}

console.log('\nMutation check (app: labs routes + quiz bot)');
console.log('===========================================');
for (const result of results) console.log(`${result.verdict.padEnd(9)} ${result.name}\n          -> ${result.detail}`);
const holes = results.filter((result) => result.verdict !== 'CAUGHT').length;
console.log(`\ncaught ${results.length - holes}/${results.length}`);
process.exit(holes > 0 ? 1 : 0);
