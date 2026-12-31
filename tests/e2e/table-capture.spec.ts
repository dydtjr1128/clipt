import type { BrowserContext, Page } from '@playwright/test';
import { expect, SITE, sendToBackground, tabIdOf, test } from './fixtures';
import { readResult, startAndWaitResult } from './result';

/** 헤더, 바닥글, 양쪽 고정 열까지 각 셀의 행·열 번호를 색으로 구별한다. */
async function openTable(context: BrowserContext, layout = '', cols = 10, rows = 12) {
  const site = await context.newPage();
  await site.goto(`${SITE}/long?h=2000`);
  await site.evaluate(
    ({ layout, cols, rows }) => {
      document.head.insertAdjacentHTML(
        'beforeend',
        `<style>
      body { margin:0 }
      #outer { position:absolute; left:100px; top:100px; }
      #frame { width:273px; height:147px; border:3px solid yellow; overflow:auto;
        scroll-behavior:smooth; scroll-snap-type:both proximity }
      table { border-spacing:0; table-layout:fixed; width:${cols * 64}px; }
      td,th { padding:0; height:32px }
      thead { position:sticky; top:0; z-index:3 }
      tfoot { position:sticky; bottom:0; z-index:2 }
      tr > :first-child { position:sticky; inset-inline-start:0; z-index:1 }
      tr > :last-child { position:sticky; inset-inline-end:0; z-index:1 }
      ${layout}
    </style>`,
      );
      document.body.innerHTML =
        '<div id="outer"><div id="frame"><table id="sheet"></table></div></div>';
      const table = document.querySelector('table')!;
      const head = table.createTHead();
      const body = table.createTBody();
      const foot = table.createTFoot();
      for (let y = 0; y < rows; y++) {
        const row = (y === 0 ? head : y === rows - 1 ? foot : body).insertRow();
        for (let x = 0; x < cols; x++) {
          const cell = document.createElement(y === 0 ? 'th' : 'td');
          cell.style.backgroundColor = `rgb(${10 + 9 * x},${20 + 6 * y},135)`;
          row.append(cell);
        }
      }
      head.style.setProperty('top', '0px', 'important');
      const frame = document.getElementById('frame')!;
      frame.scrollTo({
        left: getComputedStyle(frame).direction === 'rtl' ? -156 : 156,
        top: 77,
        behavior: 'instant',
      });
      document.getElementById('outer')!.scrollTo(53, 37);
    },
    { layout, cols, rows },
  );
  await site.bringToFront();
  return site;
}

function stateOf(site: Page) {
  return site.evaluate(() => ({
    window: [scrollX, scrollY],
    elements: Array.from(document.querySelectorAll('#outer,#frame,thead,tfoot,th,td'), (el) => [
      el.scrollLeft,
      el.scrollTop,
      el.getAttribute('style'),
    ]),
    markers: document.querySelectorAll('[data-clipt-hide-scrollbar]').length,
    effects: document.getAnimations().length,
  }));
}

async function selectTable(site: Page, control: Page, label: string, clipped = false) {
  const tabId = await tabIdOf(control, site.url());
  const start = await sendToBackground(control, 'job:start', { mode: 'element', tabId });
  expect(start.ok).toBe(true);
  await expect(site.locator('clipt-overlay .toast')).toBeVisible();
  await site.mouse.click(208, 168);
  const tag = site.locator('clipt-overlay .info-tag');
  await expect(tag).toBeVisible();
  for (let i = 0; i < 6 && (await tag.innerText()) !== label; i++)
    await site.keyboard.press('ArrowUp');
  await expect(tag).toHaveText(label);
  await expect
    .soft(site.locator('clipt-overlay .info-clipped'))
    .toHaveCount(clipped ? 1 : 0, { timeout: 300 });
}

async function confirm(site: Page) {
  const opened = site.context().waitForEvent('page', (p) => p.url().includes('/result.html?id='));
  await site.keyboard.press('Enter');
  return opened;
}

/** 네 모서리와 모든 경계까지 검사한다. 중복 열, 빈 줄, 오버레이가 한 픽셀이라도 섞이면 실패한다. */
async function checkTable(result: Page, cols = 10, rows = 12, dpr = 1, rtl = false) {
  const info = await readResult(result);
  expect([info.width, info.height]).toEqual([cols * 64 * dpr, rows * 32 * dpr]);
  const mismatch = await result.evaluate(
    ({ cols, dpr, rtl }) => {
      const image = document.querySelector<HTMLImageElement>('img.result-media')!;
      const w = image.naturalWidth,
        h = image.naturalHeight;
      const ctx = new OffscreenCanvas(w, h).getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const index = (y * w + x) * 4;
          const c = Math.floor(x / (64 * dpr)),
            r = Math.floor(y / (32 * dpr));
          const expected = [10 + 9 * (rtl ? cols - 1 - c : c), 20 + 6 * r, 135, 255];
          if (expected.some((v, i) => v !== pixels[index + i]))
            return { x, y, expected, actual: [...pixels.slice(index, index + 4)] };
        }
      return null;
    },
    { cols, dpr, rtl },
  );
  expect(mismatch).toBeNull();
  return info.meta.warnings;
}

for (const label of ['table#sheet', 'div#frame']) {
  test(`양쪽 고정 열과 위아래 고정 행을 겹치지 않게 한 장에 담는다 (${label})`, async ({
    context,
    openControlWindow,
  }) => {
    const site = await openTable(context);
    const before = await stateOf(site);
    await selectTable(site, await openControlWindow(), label);
    await expect(site.locator('clipt-overlay .info-size')).toHaveText('640×384');
    const result = await confirm(site);
    expect(await checkTable(result)).toBeUndefined();
    expect(await stateOf(site)).toEqual(before);
  });
}

test('가로로만 스크롤할 때 표 앞뒤의 여백은 제외하고 마지막 열까지 담는다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(context, '#frame {height:268px} table {margin:20px 27px}', 9, 6);
  const before = await stateOf(site);
  await selectTable(site, await openControlWindow(), 'table#sheet');
  expect(await checkTable(await confirm(site), 9, 6)).toBeUndefined();
  expect(await stateOf(site)).toEqual(before);
});

test.describe('중첩 표와 화면 배율', () => {
  test.use({ scaleFactor: 1.25, nativeScrollbars: true });

  test('외부와 내부의 스크롤바 및 테두리를 빼고 네 모서리를 연결한다', async ({
    context,
    openControlWindow,
  }) => {
    const site = await openTable(
      context,
      '#outer {width:246px;height:168px;overflow:auto;border:3px solid red} #frame {width:375px;height:218px}',
      8,
      9,
    );
    const before = await stateOf(site);
    await selectTable(site, await openControlWindow(), 'div#frame');
    expect(await checkTable(await confirm(site), 8, 9, 1.25)).toBeUndefined();
    expect(await stateOf(site)).toEqual(before);
  });

  test('고정 방식과 위치가 모두 !important인 표에서 소수 너비의 합계 열이 번지지 않는다', async ({
    context,
    openControlWindow,
  }) => {
    const site = await openTable(
      context,
      `#frame {width:337px;height:185px}
       table {width:512.0625px}
       thead, tfoot, tr > :first-child, tr > :last-child {position:sticky!important}
       tfoot {bottom:0!important}
       tr > :first-child {left:0!important}
       tr > :last-child {right:0!important}`,
      8,
      8,
    );
    const before = await stateOf(site);
    await selectTable(site, await openControlWindow(), 'table#sheet');
    expect(await checkTable(await confirm(site), 8, 8, 1.25)).toBeUndefined();
    expect(await stateOf(site)).toEqual(before);
  });

  test('RTL 표의 음수 가로 위치를 복원하고 왼쪽 스크롤바는 제외한다', async ({
    context,
    openControlWindow,
  }) => {
    const site = await openTable(context, '#frame {direction:rtl;width:337px;height:185px}', 9, 9);
    const before = await stateOf(site);
    expect(await site.locator('#frame').evaluate((e) => e.scrollLeft)).toBeLessThan(0);
    await selectTable(site, await openControlWindow(), 'table#sheet');
    expect(await checkTable(await confirm(site), 9, 9, 1.25, true)).toBeUndefined();
    expect(await stateOf(site)).toEqual(before);
  });
});

test('전체 페이지가 고른 앱 본문도 가로와 세로로 이어 붙인다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(context, '#frame {width:372px;height:440px}', 10, 18);
  const before = await stateOf(site);
  const control = await openControlWindow();
  const tabId = await tabIdOf(control, site.url());
  const result = await startAndWaitResult(context, control, { mode: 'fullpage', tabId });
  expect(await checkTable(result, 10, 18)).toEqual(['scroll-area']);
  expect(await stateOf(site)).toEqual(before);
});

for (const mode of ['fullpage', 'element']) {
  test(`문서 자체에 가로·세로 스크롤이 생기는 표를 중간에서 시작해도 전체 저장한다 (${mode})`, async ({
    context,
    openControlWindow,
  }) => {
    const site = await openTable(
      context,
      '#outer {position:static} #frame {width:max-content;height:auto;overflow:visible;border:0}',
      20,
      27,
    );
    await site.evaluate(() => scrollTo(137, 94));
    const before = await stateOf(site);
    const control = await openControlWindow();
    if (mode === 'element') await selectTable(site, control, 'table#sheet');
    const result =
      mode === 'element'
        ? await confirm(site)
        : await startAndWaitResult(context, control, {
            mode,
            tabId: await tabIdOf(control, site.url()),
          });
    expect(await checkTable(result, 20, 27)).toBeUndefined();
    expect(await stateOf(site)).toEqual(before);
  });
}

for (const direction of ['ltr', 'rtl']) {
  test(`body를 선택해도 본문 폭을 넘는 표를 좌우 끝까지 펼친다 (${direction})`, async ({
    context,
    openControlWindow,
  }) => {
    const site = await openTable(
      context,
      `body {direction:${direction}} #outer {position:static} #frame {width:max-content;height:auto;overflow:visible;border:0}`,
      20,
      6,
    );
    const rtl = direction === 'rtl';
    await site.evaluate((rtl) => scrollTo(rtl ? -137 : 137, 0), rtl);
    const before = await stateOf(site);
    await selectTable(site, await openControlWindow(), 'body');
    await expect
      .soft(site.locator('clipt-overlay .info-size'))
      .toHaveText('1280×192', { timeout: 400 });
    expect(await checkTable(await confirm(site), 20, 6, 1, rtl)).toBeUndefined();
    expect(await stateOf(site)).toEqual(before);
  });
}

test('가로 이동 중 Esc로 취소하면 안팎의 위치와 고정 셀의 스타일을 복원한다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(
    context,
    '#outer {width:240px;height:142px;overflow:auto} #frame {width:370px;height:214px} thead {position:sticky!important}',
  );
  const before = await stateOf(site);
  const control = await openControlWindow();
  await selectTable(site, control, 'table#sheet');
  await site.keyboard.press('Enter');
  await site.waitForFunction(
    () => document.getElementById('frame')!.scrollLeft > 170 && document.getAnimations().length > 0,
  );
  await site.keyboard.press('Escape');
  await expect.poll(() => stateOf(site)).toEqual(before);
  expect((await sendToBackground(control, 'job:get')).data).toBeNull();
  expect(context.pages().some((p) => p.url().includes('/result.html'))).toBe(false);
});

test('세로로만 긴 표에서 고정 바닥글이 첫 조각의 행을 가리지 않는다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(context, '', 4, 12);
  await selectTable(site, await openControlWindow(), 'table#sheet');
  expect(await checkTable(await confirm(site), 4, 12)).toBeUndefined();
});

test('가로가 숨겨져도 세로로 스크롤할 수 있는 행은 끝까지 담고 잘림만 알린다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(
    context,
    '#frame {overflow-x:hidden;width:300px;height:200px} table {margin-left:-12px}',
  );
  await selectTable(site, await openControlWindow(), 'table#sheet', true);
  const info = await readResult(await confirm(site));
  expect([info.width, info.height]).toEqual([300, 384]);
  expect(info.meta.warnings).toEqual(['clipped']);
});

test('body에만 방향이 지정된 RTL 문서의 첫 열부터 마지막 열까지 캡처한다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(
    context,
    'body {direction:rtl} #outer {position:static} #frame {width:max-content;height:auto;overflow:visible;border:0}',
    20,
    27,
  );
  await site.evaluate(() => scrollTo(-137, 94));
  const before = await stateOf(site);
  expect(before.window[0]).toBe(-137);
  const control = await openControlWindow();
  const tabId = await tabIdOf(control, site.url());
  const result = await startAndWaitResult(context, control, { mode: 'fullpage', tabId }, 20000);
  expect(await checkTable(result, 20, 27, 1, true)).toBeUndefined();
  expect(await stateOf(site)).toEqual(before);
});

test('열린 Shadow DOM 내부의 스크롤 상자에 slot으로 들어간 표도 고정 열을 한 번만 담는다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(context, '', 8, 9);
  await site.evaluate(() => {
    const host = document.getElementById('outer')!;
    const table = document.querySelector('table')!;
    host.replaceChildren(table);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<div style="width:300px;height:172px;overflow:auto;border:2px solid black" id="port"><slot></slot></div>';
    table.style.pointerEvents = 'none';
    root.getElementById('port')!.scrollTo(64, 32);
  });
  const before = await stateOf(site);
  await selectTable(site, await openControlWindow(), 'div#port');
  expect(await checkTable(await confirm(site), 8, 9)).toBeUndefined();
  expect(await stateOf(site)).toEqual(before);
});

test.describe('창의 스크롤바', () => {
  test.use({ nativeScrollbars: true });
  test('세로 스크롤바에 살짝 가린 작은 표도 오른쪽 끝을 담는다', async ({
    context,
    openControlWindow,
  }) => {
    const site = await openTable(
      context,
      'body {height:1600px;width:1800px} #outer {left:0;top:100px} #frame {border:0;overflow:visible;width:auto;height:auto}',
      6,
      5,
    );
    const x = await site.evaluate(() => {
      const x = innerWidth - 4 - 384;
      document.getElementById('outer')!.style.left = x + 'px';
      return x + 50;
    });
    const control = await openControlWindow();
    const tabId = await tabIdOf(control, site.url());
    await sendToBackground(control, 'job:start', { mode: 'element', tabId });
    await expect(site.locator('clipt-overlay .toast')).toBeVisible();
    await site.mouse.click(x, 180);
    for (let i = 0; i < 3; i++) await site.keyboard.press('ArrowUp');
    await expect(site.locator('clipt-overlay .info-tag')).toHaveText('table#sheet');
    expect(await checkTable(await confirm(site), 6, 5)).toBeUndefined();
    expect(await site.evaluate(() => scrollX)).toBe(0);
  });
});

test('직속 셀이 100개가 넘어도 보이는 열만 나중에 교체하는 가상 표를 기다린다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(context, '#frame {width:640px; height:512px}', 20, 16);
  await site.evaluate(() => {
    const frame = document.getElementById('frame')!;
    frame.innerHTML = '<div id="cells" style="width:1280px;height:512px;position:relative"></div>';
    const cells = document.getElementById('cells')!;
    function render() {
      cells.replaceChildren();
      for (let y = 0; y < 16; y++)
        for (
          let x = Math.floor(frame.scrollLeft / 64);
          x < Math.ceil((frame.scrollLeft + frame.clientWidth) / 64);
          x++
        ) {
          const cell = document.createElement('div');
          cell.style.cssText = `position:absolute;left:${64 * x}px;top:${32 * y}px;width:64px;height:32px;background:rgb(${10 + 9 * x},${20 + 6 * y},135)`;
          cells.append(cell);
        }
    }
    frame.scrollTo({ left: 128, behavior: 'instant' });
    render();
    let timer = 0;
    frame.onscroll = () => {
      clearTimeout(timer);
      timer = window.setTimeout(render, 780);
    };
  });
  const before = await stateOf(site);
  await selectTable(site, await openControlWindow(), 'div#frame');
  expect(await checkTable(await confirm(site), 20, 16)).toBeUndefined();
  expect(await stateOf(site)).toEqual(before);
});

test('스크롤 뒤 부모 클래스와 셀 속성으로 고정되는 열을 한 번만 담는다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(
    context,
    `
    .moved td:nth-last-child(2) {position:sticky;right:64px}
    .moved td:last-child {right:0!important}
    td[data-pin] {position:sticky;left:64px!important}
  `,
    8,
    8,
  );
  await site.evaluate(() => {
    const frame = document.getElementById('frame')!;
    frame.onscroll = () => {
      if (frame.scrollLeft === 156) return;
      if (frame.scrollLeft > 0) document.querySelector('table')!.classList.add('moved');
      for (const cell of document.querySelectorAll('td:nth-child(2)'))
        cell.setAttribute('data-pin', 'left');
    };
  });
  await selectTable(site, await openControlWindow(), 'div#frame');
  expect(await checkTable(await confirm(site), 8, 8)).toBeUndefined();
  expect(
    await site
      .locator('tbody td[data-pin]')
      .first()
      .evaluate((el) => getComputedStyle(el).left),
  ).toBe('64px');
});

test('CSS 변수가 든 inset과 촬영 중 복제해 둔 셀의 고정 상태를 보존한다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(context, '#frame {width:325px;height:172px}', 8, 8);
  await site.evaluate(() => {
    const cell = document.querySelector<HTMLElement>('tbody td')!;
    cell.style.cssText += ';--offset:0px;inset:auto auto auto var(--offset)';
    const frame = document.getElementById('frame')!;
    frame.onscroll = () => {
      if (frame.scrollLeft <= 156) return;
      const copy = document.querySelector('thead')!.cloneNode(true);
      window.addEventListener(
        'use-copy',
        () => document.querySelector('thead')!.replaceWith(copy),
        { once: true },
      );
      frame.onscroll = null;
    };
  });
  const before = await stateOf(site);
  await selectTable(site, await openControlWindow(), 'div#frame');
  expect(await checkTable(await confirm(site), 8, 8)).toBeUndefined();
  expect(
    await site.evaluate(() => {
      const original = document.querySelector('thead')!;
      window.dispatchEvent(new Event('use-copy'));
      return !original.isConnected;
    }),
  ).toBe(true);
  expect(await stateOf(site)).toEqual(before);
});

test('마지막 프레임에 교체된 합계 행과 고정 열도 원위치에 담고 복제본의 CSS를 보존한다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(
    context,
    `#frame {width:325px;height:172px}
     .pinned {position:sticky!important;left:64px!important}
     .late {position:sticky;right:64px}`,
    8,
    8,
  );
  await site.evaluate(() => {
    const cell = document.querySelector<HTMLElement>('tbody td:nth-child(2)')!;
    cell.classList.add('pinned');
    function refresh() {
      // 스크롤 직후와 별도로, 고정 행이 제자리로 돌아간 다음 프레임에 표를 갱신한다.
      const footer = document.querySelector('tfoot')!;
      if (getComputedStyle(footer).bottom !== 'auto') {
        requestAnimationFrame(refresh);
        return;
      }
      const copy = cell.cloneNode(true);
      window.addEventListener('use-copy', () => cell.replaceWith(copy), { once: true });
      for (const td of document.querySelectorAll('tbody td:nth-last-child(2)'))
        td.classList.add('late');
      footer.replaceWith(footer.cloneNode(true));
    }
    requestAnimationFrame(refresh);
  });
  const before = await stateOf(site);
  await selectTable(site, await openControlWindow(), 'div#frame');
  expect(await checkTable(await confirm(site), 8, 8)).toBeUndefined();
  expect(await stateOf(site)).toEqual(before);
  expect(
    await site.evaluate(() => {
      const original = document.querySelector('.pinned')!;
      window.dispatchEvent(new Event('use-copy'));
      const copy = document.querySelector('.pinned')!;
      const pinned = getComputedStyle(copy).position;
      copy.classList.remove('pinned');
      return [original.isConnected, pinned, getComputedStyle(copy).position];
    }),
  ).toEqual([false, 'sticky', 'static']);
  expect(await stateOf(site)).toEqual(before);
});

test('스크롤 중 교체된 헤더와 고정 셀도 복원한다', async ({ context, openControlWindow }) => {
  const site = await openTable(context, '#frame {width:325px; height:172px}', 8, 8);
  await site.evaluate(() => {
    const frame = document.getElementById('frame')!;
    frame.onscroll = () => {
      const table = document.querySelector('table')!;
      for (const section of [...table.children]) {
        section.replaceWith(section.cloneNode(true));
      }
    };
  });
  await selectTable(site, await openControlWindow(), 'div#frame');
  expect(await checkTable(await confirm(site), 8, 8)).toBeUndefined();
  expect(await site.locator('thead').evaluate((el) => getComputedStyle(el).top)).toBe('0px');
});

test('바깥에서 좌우를 가린 경우 보이는 폭만 세로 끝까지 이어 붙인다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(
    context,
    '#outer{width:214px;overflow:hidden} #frame{margin-left:-19px}',
    4,
    12,
  );
  // 바깥 상자가 가로 끝까지 이동해 오른쪽 3px 테두리도 함께 보인다.
  const before = await stateOf(site);
  expect(await site.locator('#outer').evaluate((el) => el.scrollLeft)).toBe(46);
  await selectTable(site, await openControlWindow(), 'div#frame', true);
  const result = await confirm(site);
  const info = await readResult(result);
  expect([info.width, info.height]).toEqual([211, 384]);
  expect(await stateOf(site)).toEqual(before);
  expect(info.meta.warnings).toEqual(['clipped']);
});

test('가로로 움직이는 안쪽 상자와 세로로 움직이는 바깥 상자에서 표만 캡처한다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(
    context,
    '#outer {width:320px;height:154px;overflow:auto} #frame{height:auto}',
    8,
    9,
  );
  const before = await stateOf(site);
  await selectTable(site, await openControlWindow(), 'table#sheet');
  expect(await checkTable(await confirm(site), 8, 9)).toBeUndefined();
  expect(await stateOf(site)).toEqual(before);
});

test('페이지가 가로 이동을 계속 되돌리면 겹친 열을 저장하지 않고 원상 복구한다', async ({
  context,
  openControlWindow,
}) => {
  const site = await openTable(context);
  const before = await stateOf(site);
  const control = await openControlWindow();
  await selectTable(site, control, 'div#frame');
  await site.evaluate(() => {
    const frame = document.getElementById('frame')!;
    frame.addEventListener('scroll', () => {
      if (frame.scrollLeft > 200) frame.scrollTo({ left: 0, behavior: 'instant' });
    });
  });
  await site.keyboard.press('Enter');
  await expect
    .poll(async () => (await sendToBackground(control, 'job:get')).data, { timeout: 10000 })
    .toBeNull();
  expect(context.pages().some((p) => p.url().includes('/result.html'))).toBe(false);
  expect(await stateOf(site)).toEqual(before);
});
