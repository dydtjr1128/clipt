import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, SITE, sendToBackground, tabIdOf } from './fixtures';
import { expectColor, readResult, samplePixels } from './result';
import { PALETTE } from './site';

const URL = `${SITE}/blocks`;

async function startElementMode(
  context: BrowserContext,
  openControlWindow: () => Promise<Page>,
  prepare?: (page: Page) => Promise<void>,
) {
  const site = await context.newPage();
  await site.goto(URL);
  await prepare?.(site);
  await site.bringToFront();
  const control = await openControlWindow();
  const tabId = await tabIdOf(control, URL);
  const htmlStyleBefore = await site.evaluate(() => document.documentElement.getAttribute('style'));
  const started = await sendToBackground(control, 'job:start', { mode: 'element', tabId });
  expect(started.ok, JSON.stringify(started)).toBe(true);
  await expect(site.locator('clipt-overlay .toast')).toBeVisible();
  return { site, control, htmlStyleBefore };
}

/** 하이라이트 박스의 화면 위치 */
async function boxRect(site: Page) {
  return site.locator('clipt-overlay .hl-box').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  });
}

async function elementRect(site: Page, selector: string) {
  return site.evaluate((selector) => {
    const r = document.querySelector(selector)!.getBoundingClientRect();
    return {
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  }, selector);
}

test('링크를 클릭해도 이동하지 않고 선택이 고정된다', async ({ context, openControlWindow }) => {
  const { site } = await startElementMode(context, openControlWindow);
  const link = (await site.locator('#link').boundingBox())!;

  await site.mouse.move(link.x + 10, link.y + 10);
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('a#link');
  await expect.poll(() => boxRect(site)).toEqual(await elementRect(site, '#link'));

  await site.mouse.click(link.x + 10, link.y + 10);
  await expect(site.locator('clipt-overlay .hl-box')).toHaveClass(/is-locked/);
  await site.waitForTimeout(300);
  expect(site.url()).toBe(URL); // 링크 이동 없음

  // 고정 후에는 마우스를 움직여도 선택이 바뀌지 않는다
  const block = (await site.locator('#block').boundingBox())!;
  await site.mouse.move(block.x + 20, block.y + 20);
  await site.waitForTimeout(100);
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('a#link');
});

test('루트에 transform이 있어도 화면을 채운 요소를 고르면 패널이 보이고 스크롤은 그대로다', async ({
  context,
  openControlWindow,
}) => {
  const { site } = await startElementMode(context, openControlWindow, (page) =>
    page.evaluate(() => {
      document.documentElement.style.transform = 'translateZ(0)';
      document.getElementById('spacer')!.style.height = '3000px';
      window.scrollTo(0, 1300);
    }),
  );
  await site.mouse.click(450, 300);
  const panel = site.locator('clipt-overlay .panel');
  await expect(panel.locator('.panel-confirm')).toBeFocused();
  await expect(panel).toBeInViewport({ ratio: 1 });
  await expect(site.locator('clipt-overlay .info-tag')).toHaveText('div#spacer');
  await site.keyboard.press('ArrowUp');
  await expect(site.locator('clipt-overlay .info-tag')).toHaveText('body');
  await expect(panel).toBeInViewport({ ratio: 1 });
  expect(await site.evaluate(() => scrollY)).toBe(1300);
});

for (const surface of ['dialog', 'popover', 'iframe'] as const) {
  test(`화면 전체를 덮는 ${surface} 위에서 패널로 확정하면 선택 UI 없이 캡처된다`, async ({
    context,
    openControlWindow,
  }) => {
    const { site } = await startElementMode(context, openControlWindow, (page) =>
      page.evaluate(
        async ({ surface, color }) => {
          const node = document.createElement(surface === 'popover' ? 'section' : surface);
          node.id = 'surface';
          node.style.cssText =
            'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;' +
            'margin:0;padding:0;border:0;background:' +
            color;
          document.body.replaceChildren(node);
          if (node instanceof HTMLDialogElement) node.showModal();
          else if (node instanceof HTMLIFrameElement) {
            const loaded = new Promise<void>((resolve) => {
              node.onload = () => resolve();
            });
            node.srcdoc = `<body style="margin:0;min-height:100vh;background:${color}" onclick="parent.document.title='clicked'">`;
            await loaded;
          } else {
            node.popover = 'manual';
            node.showPopover();
          }
        },
        { surface, color: `rgb(${PALETTE.block.join(',')})` },
      ),
    );
    await site.mouse.move(250, 150);
    await site.mouse.click(250, 150);
    await expect(site.locator('clipt-overlay .info-tag')).toHaveText(
      `${surface === 'popover' ? 'section' : surface}#surface`,
    );
    const button = site.locator('clipt-overlay .panel-confirm');
    await button.click({ trial: true, timeout: 3000 });
    const opened = context.waitForEvent('page', (p) => p.url().includes('/result.html?id='));
    await button.click();
    const result = await opened;
    const { width, height } = await readResult(result);
    expect([width, height]).toEqual(await site.evaluate(() => [innerWidth, innerHeight]));
    for (const color of await samplePixels(result, [
      [2, 2],
      [width - 100, height - 100],
      [width / 2, height / 2],
    ])) {
      expectColor(color, PALETTE.block);
    }
    await expect(site.locator('clipt-overlay')).toHaveCount(0);
    if (surface === 'iframe') {
      await expect(site).toHaveTitle('blocks');
      await site.bringToFront();
      await site.mouse.click(250, 150);
      await expect(site).toHaveTitle('clicked');
    } else {
      await expect(
        site.locator(surface === 'dialog' ? 'dialog:modal' : ':popover-open'),
      ).toHaveCount(1);
    }
  });
}

test('열린 Shadow DOM 모달에서 패널을 조작해도 페이지의 닫기 동작은 실행되지 않는다', async ({
  context,
  openControlWindow,
}) => {
  const { site } = await startElementMode(context, openControlWindow, (page) =>
    page.evaluate(() => {
      const host = document.createElement('div');
      host.innerHTML = '<button id="slotted">test</button>';
      document.body.replaceChildren(host);
      const dialog = document.createElement('dialog');
      dialog.innerHTML = '<slot></slot>';
      dialog.style.cssText = 'margin:0;width:180px;height:100px';
      dialog.onclick = (event) => {
        if (event.clientX > dialog.getBoundingClientRect().right) dialog.close();
      };
      host.attachShadow({ mode: 'open' }).append(dialog);
      dialog.showModal();
    }),
  );
  const btn = (await site.locator('#slotted').boundingBox())!;
  await site.mouse.click(btn.x + 5, btn.y + 5);
  await site.locator('clipt-overlay .chip').first().click({ timeout: 3000 });
  await expect(site.locator('dialog:modal')).toHaveCount(1);
  await expect(site.locator('clipt-overlay .info-tag')).toHaveText('body');
});

test('iframe 위에 겹친 목록과 iframe을 감싼 목록에서 휠로 스크롤한다', async ({
  context,
  openControlWindow,
}) => {
  const { site } = await startElementMode(context, openControlWindow, (page) =>
    page.evaluate(() => {
      document.body.innerHTML = `
        <div id="outer" style="width:500px;height:250px;overflow:auto">
          <iframe style="width:450px;height:700px"></iframe>
        </div>
        <div id="front" style="position:fixed;top:0;left:0;width:150px;height:200px;overflow:auto">
          <div style="height:500px"></div>
        </div>`;
    }),
  );
  for (const [x, selector] of [
    [300, '#outer'],
    [100, '#front'],
  ] as const) {
    await site.mouse.move(x, 100);
    await site.mouse.wheel(0, 80);
    await expect
      .poll(() => site.locator(selector).evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
  }
  expect(await site.evaluate(() => scrollY)).toBe(0);
});

test('Shadow DOM 내부 요소가 하이라이트된다', async ({ context, openControlWindow }) => {
  const { site } = await startElementMode(context, openControlWindow);
  const inner = (await site.locator('#host').boundingBox())!;
  await site.mouse.move(inner.x + 20, inner.y + 15);
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('button#inner');
  const innerRect = await site.evaluate(() => {
    const r = document
      .getElementById('host')!
      .shadowRoot!.getElementById('inner')!
      .getBoundingClientRect();
    return {
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  });
  await expect.poll(() => boxRect(site)).toEqual(innerRect);
});

test('Shadow DOM 최상위 요소 사이를 ←/→로 이동한다', async ({ context, openControlWindow }) => {
  const { site } = await startElementMode(context, openControlWindow);
  const host = (await site.locator('#host').boundingBox())!;
  await site.mouse.click(host.x + 20, host.y + 15);
  await expect(site.locator('clipt-overlay .panel')).toBeVisible();
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('button#inner');
  await site.keyboard.press('ArrowRight');
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('button#inner2');
  await site.keyboard.press('ArrowLeft');
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('button#inner');
  await expect(site.locator('clipt-overlay .hl-label')).not.toContainText('inner2');
});

test('마우스 없이 Enter로 화면 가운데 요소를 고정하고 키보드만으로 캡처한다', async ({
  context,
  openControlWindow,
}) => {
  const { site } = await startElementMode(context, openControlWindow);
  // 마우스를 움직이지 않았으므로 호버한 요소가 없다. Enter로 화면 가운데 요소를 고른다
  await site.keyboard.press('Enter');
  await expect(site.locator('clipt-overlay .panel')).toBeVisible();
  const center = await site.evaluate(() => {
    const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2)!;
    return `${el.localName}${el.id ? `#${el.id}` : ''}`;
  });
  await expect(site.locator('clipt-overlay .hl-label')).toContainText(center);
  // 이후는 기존 키보드 조작 그대로: Enter로 캡처
  const opened = context.waitForEvent('page', (p) => p.url().includes('/result.html?id='));
  await site.keyboard.press('Enter');
  await expect((await opened).locator('.result-media')).toBeVisible();
});

test('호버하던 요소가 페이지에서 바뀌면 키보드 고정은 지금 화면의 요소를 고른다', async ({
  context,
  openControlWindow,
}) => {
  const { site } = await startElementMode(context, openControlWindow);
  const block = (await site.locator('#block').boundingBox())!;
  await site.mouse.move(block.x + 20, block.y + 20);
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('div#block');
  // 페이지 스크립트가 호버하던 요소를 같은 자리의 새 요소로 바꾼다
  await site.evaluate(() => {
    const old = document.getElementById('block')!;
    const next = document.createElement('div');
    next.id = 'block-new';
    next.style.cssText = 'position:absolute;left:200px;top:150px;width:240px;height:120px';
    old.replaceWith(next);
  });
  await site.keyboard.press('Enter');
  await expect(site.locator('clipt-overlay .panel')).toBeVisible();
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('div#block-new');
});

test('호버 중에는 ↓로 호버한 요소를 고정한다', async ({ context, openControlWindow }) => {
  const { site } = await startElementMode(context, openControlWindow);
  const block = (await site.locator('#block').boundingBox())!;
  await site.mouse.move(block.x + 20, block.y + 20);
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('div#block');
  await site.keyboard.press('ArrowDown');
  await expect(site.locator('clipt-overlay .panel')).toBeVisible();
  await expect(site.locator('clipt-overlay .hl-label')).toContainText('div#block');
});

test('스크롤 중에도 박스가 요소를 따라간다', async ({ context, openControlWindow }) => {
  const { site } = await startElementMode(context, openControlWindow);
  const block = (await site.locator('#block').boundingBox())!;
  await site.mouse.click(block.x + 20, block.y + 20); // 고정해서 호버가 바뀌지 않게 한다

  for (const y of [120, 60, 0]) {
    await site.evaluate((y) => scrollTo(0, y), y);
    await expect.poll(() => boxRect(site)).toEqual(await elementRect(site, '#block'));
  }
});

test('Esc 두 번이면 종료되고 DOM에 확장 요소·리스너가 남지 않는다', async ({
  context,
  openControlWindow,
}) => {
  const { site, control, htmlStyleBefore } = await startElementMode(context, openControlWindow);
  expect(htmlStyleBefore).toBeNull();
  const link = (await site.locator('#link').boundingBox())!;
  await site.mouse.click(link.x + 10, link.y + 10);
  await expect(site.locator('clipt-overlay .hl-box')).toHaveClass(/is-locked/);

  await site.keyboard.press('Escape'); // 고정 해제 → 호버
  await expect(site.locator('clipt-overlay .hl-box')).not.toHaveClass(/is-locked/);
  await site.keyboard.press('Escape'); // 종료
  await expect(site.locator('clipt-overlay')).toHaveCount(0);
  await expect.poll(async () => (await sendToBackground(control, 'job:get')).data).toBeNull();
  expect(await site.evaluate(() => document.documentElement.getAttribute('style'))).toBe(
    htmlStyleBefore,
  );

  // 클릭 차단 리스너가 남아 있지 않으면 링크가 정상 동작한다
  await site.mouse.click(link.x + 10, link.y + 10);
  await expect(site).toHaveURL(`${SITE}/navigated`);
});
