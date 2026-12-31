import type { browser } from 'wxt/browser';
import { test, expect, SITE } from './fixtures';
import { clickToolbar } from './toolbar';

declare const chrome: typeof browser;

test.use({ build: 'production' });

test('촬영 권한이 있는 다른 탭으로 전환해도 결과에 섞이지 않고 원래 페이지를 복구한다', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  const other = await context.newPage();
  await other.goto(`${SITE}/blocks`);
  await other.bringToFront();
  const first = await clickToolbar(context, other, extensionId);
  await first.waitFor("document.querySelector('.menu-item:not([disabled])')");
  await first.evaluate('setTimeout(() => window.close(), 0), true');
  const site = await context.newPage();
  await site.goto(`${SITE}/long?h=3150`);
  await site.bringToFront();
  await site.evaluate(() => scrollTo(0, 1500));
  const popup = await clickToolbar(context, site, extensionId);
  // 두 탭 모두 activeTab을 받아야 권한 거부로 잘못 통과하지 않는다.
  const windows = await serviceWorker.evaluate(
    async (urls) =>
      (await chrome.tabs.query({}))
        .filter((tab) => urls.includes(tab.url ?? ''))
        .map((tab) => tab.windowId),
    [site.url(), other.url()],
  );
  expect(windows).toHaveLength(2);
  expect(windows[0]).toBe(windows[1]);
  await popup.click('.menu-item[data-mode="fullpage"]');
  await site.waitForFunction(() => scrollY === 0);
  await other.bringToFront();
  const state = () =>
    serviceWorker.evaluate(async () => {
      const stored = await chrome.storage.session.get(['job', 'lastError']);
      return {
        active: !!stored.job,
        error: (stored.lastError as { code?: string } | undefined)?.code,
      };
    });
  await expect.poll(state, { timeout: 10000 }).toEqual({ active: false, error: 'CAPTURE_FAILED' });
  expect(
    await site.evaluate(() => [
      scrollY,
      document.documentElement.classList.contains('clipt-hide-scrollbar'),
    ]),
  ).toEqual([1500, false]);
  expect(context.pages().some((page) => page.url().includes('/result.html'))).toBe(false);
});
