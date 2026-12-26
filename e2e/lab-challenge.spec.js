import { test, expect } from '@playwright/test';
import fs from 'node:fs';

/** The lab's default view, against the real quiz bot server (no build step needed). */
test.beforeEach(async ({ page, request }) => {
  // A lab outlives the page that started it, and its transcript replays: start each test clean.
  const { labs } = await (await request.get('/api/labs/')).json();
  for (const lab of labs.filter((each) => each.sessionId)) {
    await request.post(`/api/labs/${lab.id}/stop`, { data: { sessionId: lab.sessionId } });
  }
  await page.goto('/labs.html');
});

test('opens on one simple choice, with the wire view one click away', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'What will the server answer?' })).toBeVisible();
  await expect(page.locator('.ch-server')).toHaveCount(2);
  await expect(page.locator('#explore-view')).toBeHidden();
  await page.getByRole('button', { name: 'Explore' }).click();
  await expect(page.locator('#explore-view')).toBeVisible();
  await expect(page.locator('#challenge-view')).toBeHidden();
});

test('judges each guess by the real reply, through to the score', async ({ page }) => {
  await page.locator('[data-lab=mcpa-stdio]').click();
  // Every guess is "a normal result": right for the first two, wrong for the other six.
  for (let i = 0; i < 8; i++) {
    await expect(page.locator('.ch-progress')).toContainText(`${i + 1} of 8`);
    await page.locator('[data-kind=result]').click();
    await expect(page.locator('.ch-verdict')).toHaveText(i < 2 ? 'Yes, you called it' : /^Not this time/);
    if (i === 2) await expect(page.locator('.ch-verdict')).toHaveText('Not this time: a result with isError: true');
    await page.locator('.ch-next').click();
  }
  await expect(page.getByRole('heading', { name: 'You predicted 2 of 8' })).toBeVisible();
  await expect(page.locator('.ch-missed li')).toHaveCount(6);
});

test('says so when a server cannot start', async ({ page }) => {
  await page.route('**/api/labs/weather-http/start', (route) => route.fulfill({ status: 502, json: { error: 'not built' } }));
  await page.locator('[data-lab=weather-http]').click();
  await expect(page.getByRole('heading', { name: 'The Weather server did not start' })).toBeVisible();
  await expect(page.locator('.ch-lead')).toContainText('not built');
});

test('fits a phone without sideways scrolling, in both views', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const view of ['Challenge', 'Explore']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
});

test('shows the 2025 flow in protocol order, with each reply under its request', async ({ page }) => {
  await page.getByRole('button', { name: 'Explore' }).click();
  await expect(page.locator('.lab-era strong')).toHaveText(['Older protocol (2025)', 'Current protocol (2026-07-28)']);
  await page.locator('.lab-card', { hasText: 'Quiz bot' }).click();
  const exchange = (title) => page.locator('.exchange', { has: page.locator('.exchange-head', { hasText: title }) });
  await expect(exchange('Handshake').locator('.entry-method')).toHaveText(['→ initialize', '← result', '→ notifications/initialized']);
  // Numbers run on without a gap, whatever the server.
  const steps = await page.locator('.flow-group > summary').allTextContents();
  expect(steps.map((text) => parseInt(text, 10))).toEqual(steps.map((_, i) => i + 1));

  await page.getByText('Cancel a request').click();
  const open = page.locator('.flow-group[open]');
  const cancel = open.getByRole('button', { name: 'notifications/cancelled' });
  await expect(cancel).toBeDisabled();
  await open.getByRole('button', { name: 'tools/call quiz_me' }).click();
  await expect(exchange('quiz_me')).toContainText('the server is asking you');
  await cancel.click();
  await expect(exchange('quiz_me').locator('.entry-method')).toHaveText(['→ tools/call', '← elicitation/create', '→ notifications/cancelled']);
  await expect(exchange('quiz_me').locator('.exchange-head')).toContainText('cancelled');
  await expect(page.locator('#mtrr-helper')).toBeHidden();
  await expect(cancel).toBeDisabled();
});

test('pages through the weather resources in Explore', async ({ page }) => {
  test.skip(!fs.existsSync('labs/weather-modern/build/http.js'), 'build labs/weather-modern first');
  await page.getByRole('button', { name: 'Explore' }).click();
  await page.locator('.lab-card', { hasText: 'Weather, over HTTP' }).click();
  // The server is ready once its answer to the opening server/discover is in the transcript.
  await expect(page.locator('#transcript')).toContainText('supportedVersions', { timeout: 20000 });
  const flow = (name) => page.getByRole('button', { name, exact: true });
  await expect(flow('resources/list next page')).toHaveCount(0);
  await flow('resources/list').click();
  // Each page adds to what can be read; after the last one there is no further page to ask for.
  for (const total of [2, 4]) {
    await expect(page.locator('#resource-select option')).toHaveCount(total);
    await flow('resources/list next page').click();
  }
  await expect(page.locator('#resource-select option')).toHaveCount(5);
  await expect(flow('resources/list next page')).toHaveCount(0);
});
