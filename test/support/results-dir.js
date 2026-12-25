/**
 * Require this first in any suite that starts the app or the MCP server.
 *
 * Every suite used to submit exams into the learner's own data/results, so running the tests
 * rewrote what get_weak_areas would say about them. One shared folder, not one per suite:
 * suites run side by side and may be talking to the same server on port 3000.
 */
const os = require('os');
const path = require('path');
const fs = require('fs');

const dir = path.join(os.tmpdir(), 'mcpa-training-bot-test-results');
fs.mkdirSync(dir, { recursive: true });
process.env.MCPA_RESULTS_DIR = dir;

module.exports = dir;
