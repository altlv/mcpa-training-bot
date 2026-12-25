import { test, expect } from '@playwright/test';
import fs from 'node:fs';

/** The lab's default view, against the real quiz bot server (no build step needed). */
test.beforeEach(async ({ page }) => {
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

test('pages through the weather resources in Explore', async ({ page }) => {
  test.skip(!fs.existsSync('labs/weather-modern/build/http.js'), 'build labs/weather-modern first');
  await page.getByRole('button', { name: 'Explore' }).click();
  await page.locator('.lab-card', { hasText: 'weather lab · HTTP' }).click();
  // The server is ready once its answer to the opening server/discover is in the transcript.
  await expect(page.locator('#transcript')).toContainText('supportedVersions', { timeout: 20000 });
  const flow = (name) => page.getByRole('button', { name, exact: true });
  await page.getByText('2 · Lists - discovering what exists').click();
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
