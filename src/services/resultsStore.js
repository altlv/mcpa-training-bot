/**
 * The one place that knows where results live and what shape they have.
 *
 * It exists because three files each worked that out alone and disagreed: quizzes were saved
 * to src/data/results, exams to data/results under `questions`, and get_weak_areas read
 * data/results expecting `results` - so weak areas never saw a single answer.
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = path.join(__dirname, '../../data/results');
// Where quizzes went before this file existed. Read, never written, so old history still counts.
const LEGACY_DIR = path.join(__dirname, '../data/results');

/** MCPA_RESULTS_DIR lets the suites run without writing into the learner's real history. */
function resultsDir() {
  return process.env.MCPA_RESULTS_DIR || DEFAULT_DIR;
}

let sequence = 0;

/** @param {'quiz'|'exam'} kind */
function saveResult(kind, record) {
  const dir = resultsDir();
  fs.mkdirSync(dir, { recursive: true });
  // The counter keeps two submissions in the same millisecond from overwriting each other.
  const file = path.join(dir, `${kind}_${Date.now()}_${process.pid}-${++sequence}.json`);
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  return file;
}

function readDir(dir) {
  if (!fs.existsSync(dir)) return [];
  const records = [];
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      // Exams saved before this file existed kept their answers under `questions`.
      records.push({ ...data, results: data.results || data.questions || [] });
    } catch {
      // One unreadable file must not hide every other result.
    }
  }
  return records;
}

/** Every saved quiz and exam, each with its answers under `results`. */
function loadResults() {
  const records = readDir(resultsDir());
  if (!process.env.MCPA_RESULTS_DIR) records.push(...readDir(LEGACY_DIR));
  return records;
}

module.exports = { resultsDir, saveResult, loadResults };
