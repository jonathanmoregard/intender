import type { Page } from '@playwright/test';
import { AudioTestPage } from './fixtures/page/audio-test';
import { IntentionPage } from './fixtures/page/intention';
import { SettingsPage } from './fixtures/page/settings';
import { expect, test } from './test-setup';
import { launchExtension, stopServiceWorker } from './utils/extension';

test.describe('Middle-click from intention page to same scope', () => {
  test('new tab should open directly to target within same scope (not intention page)', async () => {
    const testPhrase = 'I intend to test intentionally';
    const { context } = await launchExtension();

    // Configure intention for audio test page
    const settings = await SettingsPage.openSettingsPage(context);
    await SettingsPage.addIntention(settings, {
      url: AudioTestPage.domain,
      phrase: testPhrase,
    });

    // Navigate to a scoped site → should go to intention page first
    const page: Page = await context.newPage();
    try {
      await page.goto(AudioTestPage.url, { waitUntil: 'domcontentloaded' });
    } catch {
      // Navigation aborted due to redirect is expected
    }

    // Complete the intention
    await expect(page).toHaveURL(IntentionPage.regex);
    await IntentionPage.complete(page, testPhrase);
    await expect(page).toHaveURL(AudioTestPage.regex);

    // Inject a same-scope link and middle-click it to open in a new tab
    const targetUrl = AudioTestPage.url + '?test=middle-click';
    await page.evaluate((href: string) => {
      const a = document.createElement('a');
      a.id = 'same-scope-link';
      a.href = href;
      a.target = '_blank';
      a.textContent = 'open same scope';
      document.body.appendChild(a);
    }, targetUrl);

    const [newPage] = await Promise.all([
      context.waitForEvent('page'),
      page.click('#same-scope-link', { button: 'middle' }),
    ]);

    // New tab should open directly to the same-scope target without requiring intention again
    await expect(newPage).toHaveURL(AudioTestPage.regex);
  });
});

// A middle-clicked link opens a background tab. One opening into the scope the
// user is looking at is the user's own action and must not prompt - whether or
// not the worker was suspended in the meantime (Chrome suspends an idle MV3
// worker after ~30s, so a real user nearly always meets a restarted one), and
// whether the link points at the very page the user is on or elsewhere in the
// same scope.
for (const worker of ['warm', 'restarted'] as const) {
  for (const target of ['same page', 'same scope'] as const) {
    test(`a middle-clicked link to the ${target} opens without a prompt (${worker} worker)`, async () => {
      const phrase = 'I intend to test intentionally';
      const { context } = await launchExtension();
      try {
        const settings = await SettingsPage.openSettingsPage(context);
        await SettingsPage.addIntention(settings, {
          url: AudioTestPage.domain,
          phrase,
        });
        const page = await context.newPage();
        try {
          await page.goto(AudioTestPage.url, { waitUntil: 'domcontentloaded' });
        } catch {
          // Navigation aborted by the redirect to the intention page
        }
        await expect(page).toHaveURL(IntentionPage.regex);
        await IntentionPage.complete(page, phrase);
        await expect(page).toHaveURL(AudioTestPage.regex);
        await settings.close();

        const href =
          target === 'same page' ? page.url() : AudioTestPage.url + '?other=1';
        await page.evaluate((href: string) => {
          const a = document.createElement('a');
          a.id = 'link';
          a.href = href;
          a.textContent = 'link';
          document.body.appendChild(a);
        }, href);
        if (worker === 'restarted') await stopServiceWorker(context);

        const [opened] = await Promise.all([
          context.waitForEvent('page'),
          page.click('#link', { button: 'middle' }),
        ]);
        await expect(opened).toHaveURL(AudioTestPage.regex);
        // Hold long enough for a late redirect to land, then check again.
        await opened.waitForTimeout(1500);
        await expect(opened).toHaveURL(AudioTestPage.regex);
        await expect(page).toHaveURL(AudioTestPage.regex);
      } finally {
        await context.close();
      }
    });
  }
}

// The tab a link was opened from decides, not the worker's record of which
// tab the user is looking at: that record is rebuilt from focus events Chrome
// does not always deliver (it can report focus leaving and never report it
// returning). Clicking in a tab that is not the active one takes the record
// out of the picture, so only the link's own source can allow the new tab.
test('a link opened from a scoped tab opens without a prompt whichever tab is in front', async () => {
  const phrase = 'I intend to test intentionally';
  const { context } = await launchExtension();
  try {
    const settings = await SettingsPage.openSettingsPage(context);
    await SettingsPage.addIntention(settings, {
      url: AudioTestPage.domain,
      phrase,
    });
    const page = await context.newPage();
    try {
      await page.goto(AudioTestPage.url, { waitUntil: 'domcontentloaded' });
    } catch {
      // Navigation aborted by the redirect to the intention page
    }
    await expect(page).toHaveURL(IntentionPage.regex);
    await IntentionPage.complete(page, phrase);
    await expect(page).toHaveURL(AudioTestPage.regex);
    await page.evaluate((href: string) => {
      const a = document.createElement('a');
      a.id = 'link';
      a.href = href;
      a.textContent = 'link';
      document.body.appendChild(a);
    }, page.url());

    // An unscoped tab in front; the scoped tab is behind it.
    await settings.bringToFront();
    const [worker] = context.serviceWorkers();
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const [active] = await chrome.tabs.query({
            active: true,
            lastFocusedWindow: true,
          });
          return active?.url ?? '';
        })
      )
      .toContain('settings.html');

    const [opened] = await Promise.all([
      context.waitForEvent('page'),
      page.click('#link', { button: 'middle' }),
    ]);
    await expect(opened).toHaveURL(AudioTestPage.regex);
    await opened.waitForTimeout(1500);
    await expect(opened).toHaveURL(AudioTestPage.regex);
  } finally {
    await context.close();
  }
});
