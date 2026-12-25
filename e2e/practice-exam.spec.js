import { test, expect } from '@playwright/test';

/** The practice exam (exam.html), against the real API with a fixed set of questions. */
const SESSION = 'exam_test';
const questions = [
  { id: 'q1', type: 'mcq', examDomainName: 'Use Cases & Ecosystem', question: 'Where is the log for <server>?',
    options: [{ letter: 'A', text: 'mcp-server-<name>.log' }, { letter: 'B', text: 'nowhere' }] },
  { id: 'q2', type: 'multi_select', examDomainName: 'MCP Fundamentals', question: 'Pick two.',
    options: [{ letter: 'A', text: 'one' }, { letter: 'B', text: 'two' }, { letter: 'C', text: 'three' }] },
];

async function mockExam(page) {
  const submitted = [];
  await page.route('**/api/exam/start', (route) => route.fulfill({ json: { sessionId: SESSION, questions, timeLimitMinutes: 90 } }));
  await page.route('**/api/exam/submit', (route) => {
    submitted.push(route.request().postDataJSON());
    return route.fulfill({ json: {
      score: 1, total: 2, percentage: 50, passed: false, elapsedMinutes: 1, timeLimitMinutes: 90, domainResults: [],
      results: [{ questionId: 'q1', question: questions[0].question, yourAnswer: 'B', correctAnswer: 'A', isCorrect: false,
        explanation: 'It is mcp-server-<name>.log.', examDomainName: 'x', options: questions[0].options }],
    } });
  });
  return submitted;
}

async function start(page) {
  await page.goto('/exam.html');
  await page.getByRole('button', { name: 'Start Practice Exam' }).click();
  await expect(page.locator('.question-card')).toHaveCount(2);
}

test('shows <placeholders> in questions, options and the review as text', async ({ page }) => {
  await mockExam(page);
  await start(page);
  await expect(page.locator('#q-q1 .q-text')).toHaveText('Where is the log for <server>?');
  await expect(page.locator('#q-q1 .opt-text').first()).toHaveText('mcp-server-<name>.log');

  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Submit Exam' }).click();
  await page.getByRole('button', { name: 'Review Answers' }).click();
  await expect(page.locator('.rev-explain')).toHaveText('It is mcp-server-<name>.log.');
  await expect(page.locator('.correct-ans')).toHaveText('A. mcp-server-<name>.log');
});

test('keeps answers and the clock across a refresh', async ({ page }) => {
  await page.clock.install();
  const submitted = await mockExam(page);
  await start(page);
  await page.locator('#q-q1 input[value=B]').check();
  await page.locator('#q-q2 input[value=A]').check();
  await page.locator('#q-q2 input[value=C]').check();
  await page.clock.runFor('30:00');

  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(page.locator('#resume-text')).toContainText('2 of 2 answered, 60 min left');
  await page.getByRole('button', { name: 'Resume exam' }).click();
  await expect(page.locator('#q-q1 input[value=B]')).toBeChecked();
  await expect(page.locator('#q-q2 input[value=C]')).toBeChecked();
  await expect(page.locator('#timer')).toHaveText(/^(60:00|59:5\d)$/);

  // Unticking after a resume must remove the answer, not add it a second time.
  await page.locator('#q-q2 input[value=C]').uncheck();
  await page.getByRole('button', { name: 'Submit Exam' }).click();
  await expect(page.locator('#results-screen')).toBeVisible();
  expect(submitted[0].answers).toEqual({ q1: 'B', q2: ['A'] });
  await page.goto('/exam.html');
  await expect(page.locator('#resume-box')).toBeHidden();
});

test('hands the exam in when time runs out, without asking', async ({ page }) => {
  await page.clock.install();
  const submitted = await mockExam(page);
  await start(page);
  await page.locator('#q-q1 input[value=A]').check();
  const dialogs = [];
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); dialog.dismiss(); });
  await page.clock.runFor('01:30:01');
  await expect(page.locator('#results-screen')).toBeVisible();
  expect(dialogs).toEqual([]);
  expect(submitted).toEqual([{ sessionId: SESSION, answers: { q1: 'A' } }]);
});

test('keeps the answers when submitting fails', async ({ page }) => {
  await mockExam(page);
  await start(page);
  await page.locator('#q-q1 input[value=A]').check();
  await page.locator('#q-q2 input[value=A]').check();
  await page.route('**/api/exam/submit', (route) => route.abort());
  const message = page.waitForEvent('dialog').then(async (dialog) => { const text = dialog.message(); await dialog.accept(); return text; });
  await page.getByRole('button', { name: 'Submit Exam' }).click();
  expect(await message).toContain('Your answers are still here');
  await expect(page.locator('#q-q1 input[value=A]')).toBeChecked();
});

test('offers a lab challenge for a missed question, and only there', async ({ page, context }) => {
  await mockExam(page);
  const result = (questionId, isCorrect) => ({ questionId, isCorrect, question: questionId, yourAnswer: 'A', correctAnswer: 'B',
    explanation: 'Because.', examDomainName: 'x', options: questions[0].options });
  await page.route('**/api/exam/submit', (route) => route.fulfill({ json: {
    score: 1, total: 3, percentage: 33, passed: false, elapsedMinutes: 1, timeLimitMinutes: 90, domainResults: [],
    results: [result('ch11-q1', false), result('ch10-q6', true), result('ch16-q6', false)],
  } }));
  await start(page);
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Submit Exam' }).click();
  await page.getByRole('button', { name: 'Review Answers' }).click();
  await expect(page.locator('.rev-lab')).toHaveCount(1);

  const opened = context.waitForEvent('page');
  await page.locator('.review-card', { hasText: 'ch11-q1' }).locator('.rev-lab').click();
  const lab = await opened;
  await expect(lab.getByRole('heading', { name: 'You tell the server you no longer need request 9999.' })).toBeVisible();
  await lab.locator('[data-kind=none]').click();
  await expect(lab.locator('.ch-verdict')).toHaveText('Yes, you called it');
  await expect(page.locator('.review-card')).toHaveCount(3);
});
