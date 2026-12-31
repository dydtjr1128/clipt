import type { BrowserContext, Page } from '@playwright/test';
import { expect, SITE, sendToBackground, tabIdOf, test } from './fixtures';
import { expectColor, readResult, samplePixels, startAndWaitResult } from './result';
import { PALETTE } from './site';

/** 목록은 일부만 보이므로 뷰포트 안의 한 점에서 선택을 시작한다. */
async function captureElement(
  site: Page,
  openControlWindow: () => Promise<Page>,
  select: { x: number; y: number; label: string; parent?: boolean },
) {
  await site.bringToFront();
  const control = await openControlWindow();
  const tabId = await tabIdOf(control, site.url());
  const start = await sendToBackground(control, 'job:start', { mode: 'element', tabId });
  expect(start.ok).toBe(true);
  await expect(site.locator('clipt-overlay .toast')).toBeVisible();
  await site.mouse.click(select.x, select.y);
  if (select.parent) await site.keyboard.press('ArrowUp');
  await expect(site.locator('clipt-overlay .info-tag')).toHaveText(select.label);
  const opened = site.context().waitForEvent('page', (p) => p.url().includes('/result.html?id='));
  await site.locator('clipt-overlay .panel-confirm').click();
  const result = await opened;
  return { result, info: await readResult(result) };
}

async function openSite(context: BrowserContext) {
  const site = await context.newPage();
  await site.goto(`${SITE}/long?h=2500`);
  return site;
}

test.describe('기기 배율 125%', () => {
  test.use({ scaleFactor: 1.25 });

  for (const css of ['top:180px;height:145px', 'top:182px;height:147px;box-sizing:border-box']) {
    test(`목록을 이을 때 테두리와 행 경계의 색이 섞이지 않는다 (${css})`, async ({
      context,
      openControlWindow,
    }) => {
      const site = await openSite(context);
      const width = await site.evaluate((outerStyle) => {
        document.body.innerHTML = `<div id="outer" style="position:absolute;left:116px;width:450px;overflow:auto;border:2px solid black;${outerStyle}">
        <div id="scroll" style="width:420px;height:220px;overflow:auto;border:3px solid yellow"></div>
      </div>`;
        const scroll = document.getElementById('scroll')!;
        for (let i = 0; i < 16; i++) {
          const row = document.createElement('div');
          row.style.cssText = `height:32px;pointer-events:none;background:rgb(${i % 2 ? 230 : 20},90,150)`;
          scroll.append(row);
        }
        scroll.scrollTop = 160;
        return scroll.clientWidth;
      }, css);
      const { result, info } = await captureElement(site, openControlWindow, {
        x: 200,
        y: 220,
        label: 'div#scroll',
      });
      expect([info.width, info.height]).toEqual([Math.round(width * 1.25), 640]);
      const pixels = await samplePixels(
        result,
        Array.from({ length: 640 }, (_, y) => [180, y]),
      );
      pixels.forEach((color, y) =>
        expectColor(color, [Math.floor(y / 40) % 2 ? 230 : 20, 90, 150], 1),
      );
      expect(await site.locator('#scroll').evaluate((el) => el.scrollTop)).toBe(160);
      expect(await site.locator('#outer').evaluate((el) => el.scrollTop)).toBe(0);
    });
  }

  test('화면 안에 들어오는 요소의 오른쪽과 아래에 배경색이 들어오지 않는다', async ({
    context,
    openControlWindow,
  }) => {
    const site = await openSite(context);
    await site.evaluate(() => {
      document.body.innerHTML =
        '<div id="card" style="position:absolute;left:122px;top:122px;width:419px;height:151px;background:#00c000"></div>';
    });
    const { result, info } = await captureElement(site, openControlWindow, {
      x: 200,
      y: 160,
      label: 'div#card',
    });
    // 물리 픽셀 범위는 x=[153, 676), y=[153, 341).
    expect([info.width, info.height]).toEqual([523, 188]);
    for (const color of await samplePixels(result, [
      [0, 0],
      [522, 187],
    ])) {
      expectColor(color, [0, 192, 0], 1);
    }
  });
});

test.describe('기기 배율 150%와 스크롤바', () => {
  test.use({ scaleFactor: 1.5, nativeScrollbars: true });

  for (const dir of ['ltr', 'rtl']) {
    test(`스크롤바를 제외한 첫 열과 마지막 열이 본문과 일치한다 (${dir})`, async ({
      context,
      openControlWindow,
    }) => {
      const site = await openSite(context);
      const width = await site.evaluate((direction) => {
        const sizing = direction === 'rtl' ? 'box-sizing:border-box;width:419px' : 'width:420px';
        document.body.innerHTML = `<div id="scroll" dir="${direction}" style="position:absolute;left:118px;top:100px;height:220px;overflow:auto;border:3px solid yellow;${sizing}">
          <div id="content" style="height:320px;pointer-events:none;background:#00c000"></div>
        </div>`;
        const content = document.getElementById('content')!;
        return new Promise<number>((resolve) => {
          const observer = new ResizeObserver(([entry]) => {
            observer.disconnect();
            resolve(entry!.devicePixelContentBoxSize[0]!.inlineSize);
          });
          observer.observe(content);
        });
      }, dir);
      const { result, info } = await captureElement(site, openControlWindow, {
        x: 200,
        y: 150,
        label: 'div#scroll',
      });
      expect([info.width, info.height]).toEqual([width, 480]);
      for (const color of await samplePixels(result, [
        [0, 10],
        [width - 1, 479],
      ])) {
        expectColor(color, [0, 192, 0], 1);
      }
    });
  }
});

for (const parent of [true, false]) {
  test(`행을 늦게 교체하는 ${parent ? '스크롤 상자' : '목록 본문'} 선택 시 첫 행부터 끝까지 담긴다`, async ({
    context,
    openControlWindow,
  }) => {
    const site = await openSite(context);
    const width = await site.evaluate((nested) => {
      document.body.innerHTML = `<div style="position:absolute;left:100px;top:100px;${nested ? 'height:145px;overflow:auto' : ''}">
        <div id="scroll" style="width:420px;height:220px;overflow:auto;border:3px solid">
        <div id="list" style="position:relative;height:1536px;background:white"></div>
      </div></div>`;
      const scroll = document.getElementById('scroll')!;
      const list = document.getElementById('list')!;
      const render = () => {
        const rows = [];
        const first = Math.max(0, Math.floor(scroll.scrollTop / 32) - 1);
        for (let i = first; i < Math.min(first + 10, 48); i++) {
          const row = document.createElement('div');
          row.style.cssText = `position:absolute;top:${32 * i}px;width:100%;height:32px;pointer-events:none;background:rgb(${i * 5},90,150)`;
          rows.push(row);
        }
        list.replaceChildren(...rows);
        list.removeAttribute('aria-busy');
      };
      scroll.scrollTop = 704;
      render();
      scroll.onscroll = () => {
        if (scroll.scrollTop === 704) return;
        // 첫 구간에는 로딩 표시가 없고 다음 구간에는 느린 데이터 조회 표시가 있다.
        const slow = scroll.scrollTop === (nested ? 145 : 220);
        if (slow) list.setAttribute('aria-busy', 'true');
        // 중첩 목록의 네 번째 조각은 미리 그린 행이 끝의 4px만 남기고 덮는다.
        setTimeout(render, slow ? 750 : [0, 435].includes(scroll.scrollTop) ? 800 : 160);
      };
      return scroll.clientWidth;
    }, parent);
    const { result, info } = await captureElement(site, openControlWindow, {
      x: 200,
      y: 140,
      parent,
      label: parent ? 'div#scroll' : 'div#list',
    });
    expect([info.width, info.height]).toEqual([width, 1536]);
    expect(info.meta.warnings).toBeUndefined();
    const ys = Array.from({ length: 48 }, (_, i) => [i * 32, i * 32 + 31]).flat();
    const pixels = await samplePixels(
      result,
      ys.map((y) => [80, y]),
    );
    pixels.forEach((color, i) => expectColor(color, [Math.floor(ys[i]! / 32) * 5, 90, 150], 1));
    expect(await site.locator('#scroll').evaluate((el) => el.scrollTop)).toBe(704);
  });
}

test('여러 조각에서 로딩이 끝나지 않아도 한 번만 경고하고 결과를 연다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openSite(context);
  await site.evaluate(() => {
    document.body.innerHTML =
      '<div id="scroll" style="height:220px;width:420px;overflow:auto" aria-busy="true"><div style="height:440px;pointer-events:none"></div></div>';
  });
  const { result, info } = await captureElement(site, openControlWindow, {
    x: 100,
    y: 100,
    label: 'div#scroll',
  });
  expect(info.height).toBe(440);
  expect(info.meta.warnings).toEqual(['load-timeout']);
  await expect(result.locator('[data-banner="notices"] li')).toHaveCount(1);
});

test('중첩 목록 캡처를 Esc로 취소하면 안팎의 스크롤 위치와 스타일을 복원한다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openSite(context);
  await site.evaluate(() => {
    document.body.innerHTML = `<div id="outer" style="margin-top:200px;height:150px;overflow:auto">
      <div id="scroll" style="height:240px;overflow:auto;scroll-snap-type:y proximity !important">
        <div style="height:2500px;pointer-events:none"></div>
      </div>
    </div>`;
    document.body.style.height = '2000px';
    scrollTo(0, 120);
    document.getElementById('outer')!.scrollTop = 45;
    document.getElementById('scroll')!.scrollTop = 640;
  });
  const state = () =>
    site.evaluate(() => {
      const outer = document.getElementById('outer')!;
      const scroll = document.getElementById('scroll')!;
      return [
        scrollY,
        outer.scrollTop,
        scroll.scrollTop,
        scroll.style.scrollSnapType,
        scroll.style.getPropertyPriority('scroll-snap-type'),
        document.querySelectorAll('[data-clipt-hide-scrollbar]').length,
      ];
    });
  const before = await state();
  const control = await openControlWindow();
  const tabId = await tabIdOf(control, site.url());
  await sendToBackground(control, 'job:start', { mode: 'element', tabId });
  await expect(site.locator('clipt-overlay .toast')).toBeVisible();
  await site.mouse.click(150, 115);
  await site.locator('clipt-overlay .panel-confirm').click();
  await expect.poll(async () => (await state())[2]).toBe(0);
  await site.keyboard.press('Escape');
  await expect.poll(state).toEqual(before);
  expect((await sendToBackground(control, 'job:get')).data).toBeNull();
  expect(context.pages().some((page) => page.url().includes('/result.html'))).toBe(false);
});

for (const nested of [true, false]) {
  test(`${nested ? '바깥 스크롤 상자' : '창'}보다 높은 내부 목록을 끝까지 담고 양쪽을 복원한다`, async ({
    context,
    openControlWindow,
  }) => {
    const site = await openSite(context);
    const before = await site.evaluate((nested) => {
      const outer = document.createElement('div');
      const scroll = document.createElement('div');
      outer.id = 'outer';
      outer.style.cssText =
        'width:480px;margin-top:250px;border:1px solid;' +
        (nested ? 'height:145px;overflow:auto;scroll-snap-type:y proximity' : '');
      scroll.id = 'scroll';
      scroll.style.cssText = `width:420px;height:${nested ? 220 : innerHeight + 80}px;overflow:auto;border:3px solid`;
      for (const row of Array.from(document.body.children)) {
        (row as HTMLElement).style.pointerEvents = 'none';
        scroll.append(row);
      }
      outer.append(scroll);
      document.body.append(outer);
      document.body.style.height = '2200px';
      scrollTo(0, 170);
      outer.scrollTop = 44;
      scroll.scrollTop = 800;
      return {
        width: scroll.clientWidth,
        top: scroll.getBoundingClientRect().top,
        state: [scrollY, outer.scrollTop, scroll.scrollTop, outer.getAttribute('style')],
      };
    }, nested);
    const { result, info } = await captureElement(site, openControlWindow, {
      x: 120,
      y: before.top + 90,
      label: 'div#scroll',
    });
    expect([info.width, info.height]).toEqual([before.width, 2500]);
    expect(info.meta.warnings).toBeUndefined();
    const ys = Array.from({ length: 2500 }, (_, y) => y);
    const pixels = await samplePixels(
      result,
      ys.map((y) => [80, y]),
    );
    const mismatch = pixels.findIndex((color, y) => {
      const band = Math.floor(y / 500) % 2 ? PALETTE.bandB : PALETTE.bandA;
      return band.some((value, i) => Math.abs(value - color[i]!) > 12);
    });
    expect(mismatch, '처음 어긋난 행').toBe(-1);
    expect(
      await site.evaluate(() => {
        const outer = document.getElementById('outer')!;
        return [
          scrollY,
          outer.scrollTop,
          document.getElementById('scroll')!.scrollTop,
          outer.getAttribute('style'),
        ];
      }),
    ).toEqual(before.state);
  });
}

test('바깥만 움직인 첫 조각과 대기 중 위치가 달라진 다음 조각을 제 위치에서 찍는다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openSite(context);
  const top = await site.evaluate(() => {
    document.documentElement.style.overflowAnchor = 'none';
    document.body.style.height = '2200px';
    document.body.innerHTML = `<div id="scroll" style="position:absolute;top:${innerHeight - 128}px;width:420px;height:220px;overflow:auto">
      <div id="first" style="height:220px;pointer-events:none"></div>
      <div style="height:220px;background:rgb(0,96,255);pointer-events:none"></div>
    </div>`;
    const scroll = document.getElementById('scroll')!;
    window.addEventListener(
      'scroll',
      () => {
        setTimeout(() => {
          document.getElementById('first')!.style.background = 'rgb(0,192,0)';
        }, 180);
      },
      { once: true },
    );
    scroll.addEventListener(
      'scroll',
      () => {
        setTimeout(() => {
          scroll.style.marginTop = '50px';
        }, 120);
      },
      { once: true },
    );
    return scroll.getBoundingClientRect().top;
  });
  const { result, info } = await captureElement(site, openControlWindow, {
    x: 200,
    y: top + 60,
    label: 'div#scroll',
  });
  expect(info.height).toBe(440);
  const [first, last] = await samplePixels(result, [
    [60, 190],
    [60, 439],
  ]);
  expect.soft(first).toEqual(PALETTE.bandA);
  expect.soft(last).toEqual(PALETTE.bandB);
  expect(await site.evaluate(() => scrollY)).toBe(0);
});

test('긴 요소에서 가로 고정 열과 나중에 나타나는 세로 고정 제목은 원래 위치에 남는다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openSite(context);
  await site.evaluate(() => {
    document.body.innerHTML = `<div id="table" style="width:420px;height:2200px;background:white">
      <div style="height:1000px"></div>
      <div id="title" style="position:sticky;top:0!important;height:40px;background:red"></div>
      <div style="position:sticky;left:0;width:60px;height:1100px;background:magenta"></div>
    </div>`;
  });
  const { result } = await captureElement(site, openControlWindow, {
    x: 200,
    y: 140,
    label: 'div#table',
    parent: true,
  });
  const [title, column, rest] = await samplePixels(result, [
    [80, 1020],
    [30, 1510],
    [80, 1450],
  ]);
  expect.soft(title).toEqual(PALETTE.header);
  expect.soft(column).toEqual(PALETTE.lazy);
  expectColor(rest, [255, 255, 255]);
  expect(
    await site
      .locator('#title')
      .evaluate((el: HTMLElement) => [el.style.top, el.style.getPropertyPriority('top')]),
  ).toEqual(['0px', 'important']);
});

test('높이가 고정된 body의 뒤쪽 조각도 로딩 표시가 사라진 뒤 찍힌다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openSite(context);
  await site.evaluate(() => {
    document.body.style.height = '100px';
    window.onscroll = () => {
      if (scrollY < 1200) return;
      window.onscroll = null;
      document.body.setAttribute('aria-busy', 'true');
      setTimeout(() => {
        document.body.children[3]!.setAttribute('style', 'background:magenta;height:500px');
        document.body.removeAttribute('aria-busy');
      }, 850);
    };
  });
  const control = await openControlWindow();
  const tabId = await tabIdOf(control, site.url());
  const result = await startAndWaitResult(context, control, { mode: 'fullpage', tabId });
  expect((await readResult(result)).meta.warnings).toBeUndefined();
  expectColor((await samplePixels(result, [[80, 1750]]))[0], PALETTE.lazy);
});

test('스크롤 후 늦게 추가되는 문서와 열린 Shadow DOM의 이미지가 디코드된 뒤 찍힌다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openSite(context);
  await site.route('**/late.svg', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 560));
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="100"><rect width="100%" height="100%" fill="magenta"/></svg>',
    });
  });
  await site.evaluate(() => {
    scrollTo(0, 1500);
    const first = document.body.firstElementChild!;
    const host = document.createElement('section');
    host.style.cssText = 'position:absolute;left:200px;top:0';
    first.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    window.onscroll = () => {
      if (scrollY !== 0) return;
      setTimeout(() => {
        const image = new Image(120, 100);
        image.src =
          'data:image/svg+xml,' +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="100"><rect width="100%" height="100%" fill="red"/></svg>',
          );
        first.append(image);
        const late = new Image(120, 100);
        late.src = '/late.svg';
        shadow.append(late);
      }, 160);
    };
  });
  const control = await openControlWindow();
  const tabId = await tabIdOf(control, site.url());
  const result = await startAndWaitResult(context, control, { mode: 'fullpage', tabId });
  await readResult(result);
  const [light, shadow] = await samplePixels(result, [
    [50, 50],
    [250, 50],
  ]);
  expectColor(light, PALETTE.header);
  expectColor(shadow, PALETTE.lazy);
  expect(await site.evaluate(() => scrollY)).toBe(1500);
});

test('문서 스냅이 있어도 색 띠 경계가 맞고 스크롤과 인라인 설정을 복원한다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openSite(context);
  const style = await site.evaluate(() => {
    document.documentElement.style.setProperty('scroll-snap-type', 'y mandatory', 'important');
    for (const band of document.querySelectorAll('div')) band.style.scrollSnapAlign = 'start';
    scrollTo(0, 1500);
    return document.documentElement.getAttribute('style');
  });
  const control = await openControlWindow();
  const tabId = await tabIdOf(control, site.url());
  const result = await startAndWaitResult(context, control, { mode: 'fullpage', tabId });
  expect((await readResult(result)).height).toBe(2500);
  const ys = Array.from({ length: 250 }, (_, i) => i * 10);
  const pixels = await samplePixels(
    result,
    ys.map((y) => [50, y]),
  );
  pixels.forEach((color, i) =>
    expectColor(color, Math.floor(i / 50) % 2 ? PALETTE.bandB : PALETTE.bandA),
  );
  expect(
    await site.evaluate(() => [scrollY, document.documentElement.getAttribute('style')]),
  ).toEqual([1500, style]);
});

for (const height of ['100%', '0px']) {
  test(`body 높이가 ${height}여도 문서로 스크롤되는 본문 전체를 선택할 수 있다`, async ({
    context,
    openControlWindow,
  }) => {
    const site = await openSite(context);
    await site.evaluate((height) => {
      document.documentElement.style.height = '100%';
      document.body.style.height = height;
      scrollTo(0, 1500);
    }, height);
    const { result, info } = await captureElement(site, openControlWindow, {
      x: 200,
      y: 140,
      label: 'body',
      parent: true,
    });
    expect(info.height).toBe(2500);
    const [top, middle, bottom] = await samplePixels(result, [
      [80, 0],
      [80, 1500],
      [80, 2499],
    ]);
    expectColor(top, PALETTE.bandA);
    expectColor(middle, PALETTE.bandB);
    expectColor(bottom, PALETTE.bandA);
    expect(await site.evaluate(() => scrollY)).toBe(1500);
  });
}
