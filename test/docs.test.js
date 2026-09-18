/**
 * Documentation contract tests.
 *
 * The labs are held to "a suite must notice a fault". The docs were not, and they drifted:
 * every README pointed at `/api/docs` (the app serves `/api-docs`), and the OAuth lab's two
 * ports existed in code for days without appearing in any port table.
 *
 * So these tests treat two documented facts as contracts against the code:
 *   1. PORTS  - labs/README.md owns the port table; it must match the lab registry
 *               (src/routes/labs.js) and the doctor (labs/scripts/check-labs.mjs), and no
 *               document may name a port that no code reserves.
 *   2. PATHS  - every `/api/...` path and every `*.html` page named in the main documents
 *               must be mounted in src/server.js or exist under public/.
 *
 * Each test asserts an observable mismatch between a document and the code, and names the
 * file and the offending token, so a failure says what to edit.
 *
 * DELIBERATELY NOT COVERED:
 *   - prose accuracy: no test can tell whether a paragraph still describes the design
 *   - external links (they would need the network, and would fail for someone else's outage)
 *   - docs/reference/** (verbatim spec extracts) and docs/learning-notes/** (study prose)
 *   - historical documents under docs/ that carry a HISTORICAL banner: they describe the
 *     past on purpose, so holding them to today's code would be wrong
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

/** The documents that describe the project as it is now. */
const LIVE_DOCS = ['README.md', 'PLAN.md', 'TODO.md', 'ARCHITECTURE.md', 'labs/README.md'];

/**
 * Per-lab READMEs. They legitimately name their own port in prose (a redirect URI, an
 * EADDRINUSE symptom), so they are held only to the port-sanity rule, not to the rest.
 */
const LAB_DOCS = fs.readdirSync(path.join(root, 'labs'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, 'labs', entry.name, 'README.md')))
  .map((entry) => `labs/${entry.name}/README.md`);

/** Ports nobody registers in the lab code, but that the project legitimately names. */
const INFRASTRUCTURE_PORTS = new Set([
  '3000', // the web app itself (src/server.js)
  '6274', '6275', '6277', // MCP Inspector: UI / sandbox / proxy
  '11434', // Ollama's default, quoted in the .env example
]);

/** Ports reserved by code: the lab registry plus the doctor's reserved list. */
function portsInCode() {
  const sources = [read('src/routes/labs.js'), read('labs/scripts/check-labs.mjs')];
  const ports = new Set();
  for (const src of sources) {
    for (const m of src.matchAll(/\b(?:as)?[Pp]ort:\s*(\d{4,5})/g)) ports.add(m[1]);
  }
  return ports;
}

/**
 * Ports a lab's own source names in a URL - including one it deliberately never listens on
 * (the OAuth lab issues a token for a resource that does not exist, to show audience
 * rejection). Those are known ports: a document may name them, but the port table must not
 * claim them as an owner.
 */
function portsInLabSources() {
  const ports = new Set();
  for (const lab of fs.readdirSync(path.join(root, 'labs'), { withFileTypes: true })) {
    const dir = path.join(root, 'labs', lab.name, 'src');
    if (!lab.isDirectory() || !fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.ts') && !file.endsWith('.js')) continue;
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      for (const m of src.matchAll(/(?:127\.0\.0\.1|localhost):(\d{4,5})/g)) ports.add(m[1]);
    }
  }
  return ports;
}

/** The port table in labs/README.md — the single owner. */
function portsInPortTable() {
  const readme = read('labs/README.md');
  const section = readme.slice(readme.indexOf('\n## Ports'));
  const table = section.slice(0, section.indexOf('\n## ', 1) === -1 ? undefined : section.indexOf('\n## ', 1));
  const ports = new Set();
  for (const line of table.split('\n')) {
    if (!line.startsWith('|')) continue;
    for (const m of line.split('|')[1].matchAll(/\b(\d{4})\b/g)) ports.add(m[1]);
  }
  return ports;
}

test('every port a lab reserves in code appears in the port table', () => {
  const documented = portsInPortTable();
  const missing = [...portsInCode()].filter((p) => !documented.has(p));
  assert.deepEqual(
    missing, [],
    `labs/README.md -> Ports is missing port(s) ${missing.join(', ')}, which src/routes/labs.js ` +
    'or labs/scripts/check-labs.mjs reserves. Add a row naming the owner.'
  );
});

test('the port table names no port that code does not reserve', () => {
  const reserved = new Set([...portsInCode(), ...INFRASTRUCTURE_PORTS]);
  const stale = [...portsInPortTable()].filter((p) => !reserved.has(p));
  assert.deepEqual(
    stale, [],
    `labs/README.md -> Ports lists ${stale.join(', ')}, which no lab reserves any more.`
  );
});

test('no document names a port that appears nowhere in the code', () => {
  const reserved = new Set([...portsInCode(), ...portsInLabSources(), ...INFRASTRUCTURE_PORTS]);
  const offenders = [];
  // A port, not a year or a SEP number: written as `:3001`, `localhost:3000` or "port 3001".
  const portish = /(?::|\bports?\s+)(\d{4,5})\b/gi;
  for (const doc of [...LIVE_DOCS, ...LAB_DOCS]) {
    for (const m of read(doc).matchAll(portish)) {
      if (!reserved.has(m[1])) offenders.push(`${doc}: ${m[1]}`);
    }
  }
  assert.deepEqual(
    offenders, [],
    `these documents name a port no code reserves: ${offenders.join(' | ')}`
  );
});

/** Route prefixes actually mounted by the Express app. */
function mountedPrefixes() {
  const server = read('src/server.js');
  const prefixes = ['/'];
  for (const m of server.matchAll(/app\.use\(\s*'([^']+)'/g)) {
    if (m[1] !== '/') prefixes.push(m[1]);
  }
  return prefixes;
}

/** Pages served statically from public/. */
function staticPages() {
  return new Set(fs.readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.html')));
}

test('every /api path named in the live documents is mounted by the app', () => {
  const prefixes = mountedPrefixes().filter((p) => p.startsWith('/api'));
  const offenders = [];
  for (const doc of LIVE_DOCS) {
    for (const m of read(doc).matchAll(/`(\/api[\w/.:{}-]*)`/g)) {
      const claimed = m[1].replace(/[.,)]+$/, '');
      const mounted = prefixes.some((p) => claimed === p || claimed.startsWith(p + '/'));
      if (!mounted) offenders.push(`${doc}: ${claimed}`);
    }
  }
  assert.deepEqual(
    offenders, [],
    `these documented paths are not mounted in src/server.js: ${offenders.join(' | ')} ` +
    `(mounted: ${prefixes.join(', ')})`
  );
});

test('every .html page named in the live documents exists in public/', () => {
  const pages = staticPages();
  const offenders = [];
  for (const doc of LIVE_DOCS) {
    for (const m of read(doc).matchAll(/`\/([\w-]+\.html)`/g)) {
      if (!pages.has(m[1])) offenders.push(`${doc}: /${m[1]}`);
    }
  }
  assert.deepEqual(
    offenders, [],
    `these documented pages do not exist under public/: ${offenders.join(' | ')}`
  );
});

test('the live documents quote no inventory counts', () => {
  // README, PLAN and labs/README all declare this rule; ARCHITECTURE.md used to break it.
  // A design parameter is not an inventory: "60 questions" per practice exam is a setting,
  // "471 questions" is a claim about the bank that goes stale the next time it is edited.
  const pattern = /\b(\d+)\s+(questions|tools|resources|prompts|tests|mutations)\b/gi;
  const offenders = [];
  for (const doc of LIVE_DOCS) {
    for (const m of read(doc).matchAll(pattern)) {
      if (m[2].toLowerCase() === 'questions' && Number(m[1]) < 100) continue;
      offenders.push(`${doc}: "${m[0]}"`);
    }
  }
  assert.deepEqual(
    offenders, [],
    `counts rot between commits - point at the command instead: ${offenders.join(' | ')}`
  );
});
