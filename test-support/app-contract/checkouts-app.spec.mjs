import { test, expect } from '@playwright/test';
import { BASE_TIME, defaultChildren } from '../conformance/fixtures.js';
import { createState, installFakeApi } from '../conformance/fake-api.js';

async function openBoard(page, testInfo, { state = createState(), query = '' } = {}) {
  const api = await installFakeApi(page, state);
  await page.clock.install({ time: BASE_TIME });
  await page.clock.pauseAt(BASE_TIME);
  await page.goto(`${testInfo.project.metadata.pagePath}${query}`);
  await expect(page.locator('#children-list .child-time')).toHaveCount(
    state.children.filter((child) => child.checked_out_at).length
  );
  return api;
}

test('locks and restores body scroll while the overdue sheet is open', async ({
  page
}, testInfo) => {
  await openBoard(page, testInfo);
  await expect(page.locator('#overdue-badge')).toBeVisible();

  await page.locator('#overdue-badge').click();
  await expect(page.locator('#overdue-sheet')).toHaveAttribute('aria-hidden', 'false');
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).toBe(
    'fixed'
  );

  await page.locator('#overdue-sheet-close').click();
  await expect(page.locator('#overdue-sheet')).toHaveAttribute('aria-hidden', 'true');
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).not.toBe(
    'fixed'
  );
});

test('moves the server-rendered menu into the kebab menu exactly once', async ({
  page
}, testInfo) => {
  await page.route(
    /\/static\/pages\/checkoutsv1\/checkouts\.html(\?.*)?$/,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        '<!-- kebab-menu-links -->',
        '<a id="admin-link" href="/admin">Admin</a>'
      );
      await route.fulfill({ response, body });
    }
  );

  await openBoard(page, testInfo);
  await expect(page.locator('#menu-button')).toHaveAttribute(
    'aria-controls',
    'kebab-menu'
  );
  await expect(page.locator('#kebab-menu #admin-link')).toHaveCount(1);

  await page.locator('#menu-button').click();
  await expect(page.locator('#kebab-menu')).toBeVisible();
  await expect(page.locator('#kebab-menu #admin-link')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#kebab-menu')).toBeHidden();
});

test('hides the overdue badge when a poll fails', async ({ page }, testInfo) => {
  const api = await openBoard(page, testInfo);
  await expect(page.locator('#overdue-badge')).toHaveText('2 overdue. Tap to view');

  const requestPromise = page.waitForRequest((request) =>
    request.url().includes('/v1/checkins/checkouts')
  );
  api.failNextPoll();
  await page.clock.runFor(3000);
  const request = await requestPromise;
  await request.response();

  await expect(page.locator('#children-list')).toContainText(
    'Error loading data. Please try again.'
  );
  await expect(page.locator('#overdue-badge')).toBeHidden();
});

test('keeps Select all inert when location groups fail', async ({
  page
}, testInfo) => {
  await openBoard(page, testInfo, { state: createState({ groupsStatus: 500 }) });
  await page.locator('#search-toggle-button').click();
  await expect(page.locator('#search-input')).toBeVisible();
  await expect(page.locator('#location-group-checkboxes input')).toHaveCount(0);
  await expect(page.locator('#location-group-select-all')).toHaveText('Select all');

  await page.locator('#location-group-select-all').click();
  await expect(page.locator('#children-list .child-time')).toHaveCount(7);
  expect(new URL(page.url()).searchParams.has('location_group_id')).toBe(false);
});

test('accepts dev preview rows and stops polling', async ({ page }, testInfo) => {
  await openBoard(page, testInfo);
  const preview = defaultChildren().slice(0, 3);

  await page.evaluate((children) => {
    window.dispatchEvent(
      new CustomEvent('checkouts-preview', { detail: children })
    );
  }, preview);

  await expect(page.locator('#children-list .child-time')).toHaveCount(3);
  await page.clock.runFor(3100);
  await expect(page.locator('#children-list .child-time')).toHaveCount(3);
});

test('revalidates an unchanged poll without replacing rows', async ({
  page
}, testInfo) => {
  await openBoard(page, testInfo);
  await page.evaluate(() => {
    const row = document.querySelector('#children-list > div');
    if (!row) throw new Error('no child row to track');
    window.__childBeforePoll = row;
  });

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/v1/checkins/checkouts') &&
      response.status() === 304
  );
  await page.clock.runFor(3000);
  const response = await responsePromise;

  expect(response.request().headers()['if-none-match']).toBeTruthy();
  await expect(page.locator('#children-list .child-time')).toHaveCount(7);
  expect(
    await page.evaluate(
      () =>
        window.__childBeforePoll === document.querySelector('#children-list > div')
    )
  ).toBe(true);
});

test('wipes rows and redirects when a bfcache restore finds no session', async ({
  page
}, testInfo) => {
  const state = createState();
  await openBoard(page, testInfo, { state });
  state.checkoutsStatus = 401;

  const navigation = page.waitForURL(/\/login\?next=/);
  await page
    .evaluate(() => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true })
      );
    })
    .catch(() => {});
  await navigation;

  expect(page.url()).toContain(
    `next=${encodeURIComponent(testInfo.project.metadata.pagePath)}`
  );
});

test('removes the badge jiggle on zero and only reflows to restart a visible animation', async ({
  page
}, testInfo) => {
  await openBoard(page, testInfo);
  const badge = page.locator('#overdue-badge');
  const preview = (children) =>
    page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent('checkouts-preview', { detail }));
    }, children);

  const previewChildren = defaultChildren();
  const noOverdue = previewChildren.filter(
    (child) => child.planning_center_id === 'fresh'
  );
  const oneOverdue = previewChildren.filter(
    (child) => child.planning_center_id === 'overdue'
  );
  const twoOverdue = previewChildren.filter((child) =>
    ['overdue', 'late'].includes(child.planning_center_id)
  );

  await preview(noOverdue);
  await expect(badge).toBeHidden();
  await expect(badge).not.toHaveClass(/overdue-badge-jiggle/);

  await page.evaluate(() => {
    const element = document.getElementById('overdue-badge');
    window.__jiggleReads = 0;
    window.__jiggleClassAtRead = [];
    Object.defineProperty(element, 'offsetWidth', {
      configurable: true,
      get() {
        window.__jiggleReads += 1;
        window.__jiggleClassAtRead.push(
          element.classList.contains('overdue-badge-jiggle')
        );
        return 0;
      }
    });
  });

  await preview(oneOverdue);
  await expect(badge).toBeVisible();
  await expect(badge).toHaveClass(/overdue-badge-jiggle/);
  expect(await page.evaluate(() => window.__jiggleReads)).toBe(0);

  await preview(twoOverdue);
  await expect(badge).toHaveText('2 overdue. Tap to view');
  await expect(badge).toHaveClass(/overdue-badge-jiggle/);
  expect(await page.evaluate(() => window.__jiggleReads)).toBe(1);
  expect(await page.evaluate(() => window.__jiggleClassAtRead)).toEqual([false]);
});
