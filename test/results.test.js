/**
 * Results, end to end: what the learner submits must reach get_weak_areas.
 *
 * Each half was tested alone and passed while the whole did nothing: quizzes landed in a
 * folder nobody read, and exams used a field name nobody looked for.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 3057;
const BASE = `http://127.0.0.1:${PORT}`;
const { EXAM_DOMAINS, EXAM_TOTAL_QUESTIONS } = require('../src/routes/exam');

const post = async (url, body) => {
  const response = await fetch(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return response.json();
};

/** Ask the shipped MCP server for weak areas, over stdio, the way a host would. */
function weakAreas(dir) {
  return new Promise((resolve, reject) => {
    const server = spawn(process.execPath, ['src/mcp/server.js'], { cwd: ROOT, env: { ...process.env, MCPA_RESULTS_DIR: dir } });
    const timer = setTimeout(() => { server.kill(); reject(new Error('the MCP server did not answer')); }, 15000);
    const send = (message) => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    let buffer = '';
    server.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines.filter(Boolean)) {
        const message = JSON.parse(line);
        if (message.id === 1) {
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/call', params: { name: 'get_weak_areas', arguments: { min_questions: 1 } } });
        }
        if (message.id === 2) {
          clearTimeout(timer);
          server.kill();
          resolve(message.result.content[0].text);
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  });
}

describe('Results reach the weak-areas tool', () => {
  let app;
  let dir;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpa-results-'));
    app = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), MCPA_RESULTS_DIR: dir }, stdio: 'ignore' });
    for (let i = 0; i < 75; i++) {
      try { if ((await fetch(BASE + '/api/health')).ok) return; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('the app did not start');
  });

  after(() => {
    app.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const empty = () => fs.readdirSync(dir).forEach((f) => fs.rmSync(path.join(dir, f)));

  it('should count a submitted quiz as one result with its topics', async () => {
    empty();
    const quiz = await post('/api/quiz/start', { tags: ['mcp-basics'], count: 3 });
    await post('/api/quiz/submit', { sessionId: quiz.sessionId, answers: {} });
    const text = await weakAreas(dir);
    assert.match(text, /1 quizzes taken, 0\/3 overall/);
    assert.match(text, /\*\*mcp-basics\*\*: 0% \(0\/3\)/);
  });

  it('should count a submitted practice exam, topic by topic', async () => {
    empty();
    const exam = await post('/api/exam/start');
    await post('/api/exam/submit', { sessionId: exam.sessionId, answers: {} });
    const text = await weakAreas(dir);
    assert.match(text, /0\/60 overall/);
    assert.match(text, /Weak Areas/, 'the exam was saved but none of its answers were read');
  });

  it('should still read exams saved in the old shape, and survive a broken file', async () => {
    empty();
    fs.writeFileSync(path.join(dir, 'exam_1.json'), JSON.stringify({ score: 0, totalQuestions: 1, questions: [{ questionId: 'x', tags: ['old-shape'], isCorrect: false }] }));
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
    assert.match(await weakAreas(dir), /\*\*old-shape\*\*: 0% \(0\/1\)/);
  });
});

describe('The practice exam can reach the whole bank', () => {
  const bank = fs.readdirSync(path.join(ROOT, 'data/questions'))
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data/questions', f), 'utf8')).questions);

  it('should place every question in exactly one exam domain, the one the question names', () => {
    const wrong = [];
    for (const q of bank) {
      const homes = EXAM_DOMAINS.filter((d) => d.chapters.includes(q.chapter)).map((d) => d.name);
      if (homes.length !== 1 || homes[0] !== q.domain) wrong.push(`${q.id}: says "${q.domain}", exam has ${JSON.stringify(homes)}`);
    }
    assert.deepStrictEqual(wrong, [], 'an exam could never ask these questions, or would score them under the wrong domain');
  });

  it('should ask for exactly the advertised number of questions', () => {
    const total = EXAM_DOMAINS.reduce((sum, d) => sum + Math.round(EXAM_TOTAL_QUESTIONS * d.weight), 0);
    assert.strictEqual(total, EXAM_TOTAL_QUESTIONS);
  });
});

describe('Explanations stand on their own', () => {
  const bank = fs.readdirSync(path.join(ROOT, 'data/questions'))
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data/questions', f), 'utf8')).questions);

  // Options were re-lettered after explanations were written, so "A, B and C are correct"
  // ended up naming wrong options. Saying what is meant cannot go stale.
  it('should never refer to an option by its letter', () => {
    const byLetter = /\b[A-E], [A-E]\b|\b[A-E] and [A-E]\b|\([A-E]\)|\b[B-E] (?:is|are|swaps?|contradicts?|confuses?)\b|\boptions? [A-E]\b/;
    assert.deepStrictEqual(bank.filter((q) => byLetter.test(q.explanation)).map((q) => q.id), []);
  });
});
