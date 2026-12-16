import { afterEach, describe, expect, it, vi } from 'vitest';
import { startBackground } from './helpers/background';

// A middle-clicked link opens a background tab whose opener is the tab the
// link was in. When the link stays in the scope that tab is already allowed
// into, the new tab must open without a prompt - however the worker's picture
// of window focus looks at that moment. Focus is reported by a lossy event
// stream (Chrome on Linux can report focus leaving and never report it
// returning); the opener is reported with the tab itself.
const source = 'https://example.com/protected/start';
const protectedUrl = 'https://example.com/protected/page';
const backgroundTab = () => ({
  id: 2,
  windowId: 1,
  active: false,
  url: '',
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Harness = Awaited<ReturnType<typeof startBackground>>;

// A link opened in a new tab: Chrome reports the tab, then the navigation
// that created it.
const openFrom = async (h: Harness, sourceTabId: number) => {
  await h.browser.tabs.onCreated.emit({
    ...backgroundTab(),
    openerTabId: sourceTabId,
  });
  await h.browser.webNavigation.onCreatedNavigationTarget.emit({
    sourceTabId,
    sourceFrameId: 0,
    tabId: 2,
    url: 'about:blank',
  });
};

// A blank new tab (Ctrl+T, or a tab an automation opens). Chrome still gives
// it the active tab as openerTabId, but no navigation created it.
const openBlankBeside = (h: Harness, activeTabId: number) =>
  h.browser.tabs.onCreated.emit({
    ...backgroundTab(),
    active: true,
    openerTabId: activeTabId,
  });

describe('middle-click into the current scope', () => {
  for (const target of [source, protectedUrl]) {
    it(`opens ${target === source ? 'the same page' : 'another page in scope'} after a focus loss Chrome never paired with a return`, async () => {
      const h = await startBackground({
        url: source,
        extraTabs: [backgroundTab()],
      });
      await h.browser.windows.onFocusChanged.emit(-1);
      await openFrom(h, 1);
      await h.navigate(target, 2);
      expect(h.redirects).toEqual([]);
    });
  }

  it('opens on a restarted worker that finds no window reported focused', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
      browserUnfocused: true,
      session: {
        lastActiveTabIdByWindow: { 1: 1 },
        lastKnownWindowId: 1,
        tabUrlMap: { 1: source },
      },
    });
    await openFrom(h, 1);
    await h.navigate(protectedUrl, 2);
    expect(h.redirects).toEqual([]);
  });

  it('opens when the site redirects within its scope before commit', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
    });
    await h.browser.windows.onFocusChanged.emit(-1);
    await openFrom(h, 1);
    await h.before(protectedUrl, 2);
    await h.commit(`${protectedUrl}?redirected=1`, 2);
    expect(h.redirects).toEqual([]);
  });
});

describe('the opener only vouches for its own scope', () => {
  it('a tab opened from an unscoped page into a scope prompts', async () => {
    const h = await startBackground({
      url: 'https://example.com/public',
      extraTabs: [backgroundTab()],
    });
    await h.browser.windows.onFocusChanged.emit(-1);
    await openFrom(h, 1);
    await h.navigate(protectedUrl, 2);
    expect(h.redirects.map(r => r.tabId)).toContain(2);
  });

  it('a tab no link opened is not vouched for', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
    });
    await h.browser.windows.onFocusChanged.emit(-1);
    await h.browser.tabs.onCreated.emit(backgroundTab());
    await h.navigate(protectedUrl, 2);
    expect(h.redirects.map(r => r.tabId)).toContain(2);
  });

  it('a link opened in the foreground still prompts, as it always has', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
    });
    await h.browser.windows.onFocusChanged.emit(-1);
    await h.browser.tabs.onCreated.emit({
      ...backgroundTab(),
      active: true,
      openerTabId: 1,
    });
    await h.browser.webNavigation.onCreatedNavigationTarget.emit({
      sourceTabId: 1,
      sourceFrameId: 0,
      tabId: 2,
      url: 'about:blank',
    });
    await h.navigate(protectedUrl, 2);
    expect(h.redirects.map(r => r.tabId)).toContain(2);
  });

  it('a blank new tab beside a scoped tab is not vouched for by it', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
    });
    await openBlankBeside(h, 1);
    await h.browser.tabs.onActivated.emit({ tabId: 2, windowId: 1 });
    await h.navigate(protectedUrl, 2);
    expect(h.redirects.map(r => r.tabId)).toContain(2);
  });

  // The link vouches for the navigation it started, not for the tab: a first
  // load that never commits (DNS failure, offline, stopped) must not leave the
  // vouch for whatever the user navigates to next in that tab.
  it('a first load that never commits vouches for nothing after it', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
    });
    await h.browser.windows.onFocusChanged.emit(-1);
    await openFrom(h, 1);
    await h.before(protectedUrl, 2);
    await h.navigate(protectedUrl, 2);
    expect(h.redirects.map(r => r.tabId)).toContain(2);
  });

  it('a navigation that supersedes a still-pending first load prompts', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
    });
    await h.browser.windows.onFocusChanged.emit(-1);
    await openFrom(h, 1);
    await h.before('https://example.com/public', 2);
    await h.before(protectedUrl, 2);
    await h.commit(protectedUrl, 2);
    expect(h.redirects.map(r => r.tabId)).toContain(2);
  });

  it('an about:blank load before the page keeps the vouch', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
    });
    await h.browser.windows.onFocusChanged.emit(-1);
    await openFrom(h, 1);
    await h.navigate('about:blank', 2);
    await h.navigate(protectedUrl, 2);
    expect(h.redirects).toEqual([]);
  });

  it('the opener vouches only for the first page, not later navigations', async () => {
    const h = await startBackground({
      url: source,
      extraTabs: [backgroundTab()],
    });
    await h.browser.windows.onFocusChanged.emit(-1);
    await openFrom(h, 1);
    await h.navigate('https://example.com/public', 2);
    await h.navigate(protectedUrl, 2);
    expect(h.redirects.map(r => r.tabId)).toContain(2);
  });
});
