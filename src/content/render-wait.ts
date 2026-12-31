import { deepElementFromPoint, eachElement, layoutParent, visibleRectOf } from './dom-tree';
import { boxOf } from './scroll-area';

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

function inView(el: Element): boolean {
  const box = el.getBoundingClientRect();
  if (box.bottom < 0 || box.top >= innerHeight || box.right < 0 || box.left >= innerWidth)
    return false;
  if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return false;
  const { rect, clipped } = visibleRectOf(el);
  if (clipped && (!rect.width || !rect.height)) return false;
  // 크기를 지정하지 않은 로딩 중 이미지도 뷰포트 안이라면 기다린다.
  return rect.bottom >= 0 && rect.top < innerHeight && rect.right >= 0 && rect.left < innerWidth;
}

/** 화면에 보이는 로딩 신호를 다시 찾는다. 목록은 스크롤할 때 행과 이미지 자체를 교체할 수 있다. */
function pendingContent(root: Element) {
  let pending = false;
  const images: HTMLImageElement[] = [];
  for (let el: Element | null = root; el; el = layoutParent(el)) {
    if (el.getAttribute('aria-busy') === 'true') pending = true;
  }
  eachElement(
    root,
    (el) => {
      if (el.getAttribute('aria-busy') === 'true' && inView(el)) pending = true;
      if (!(el instanceof HTMLImageElement) || !inView(el)) return;
      if (!el.complete) pending = true;
      else if (el.naturalWidth) images.push(el);
    },
    true,
  );
  return { pending, images };
}

/** 가상 목록이 이전 행을 아직 교체하지 않으면 긴 바탕의 일부가 빈다. 여백일 수도 있어 경고하지 않는다. */
function hasRowGap(root: Element): boolean {
  const { rect } = visibleRectOf(root);
  const box = boxOf(root);
  const top = Math.max(0, rect.top, box.y);
  const bottom = Math.min(innerHeight, rect.bottom, box.y + box.h);
  const left = Math.max(0, rect.left);
  const right = Math.min(innerWidth, rect.right);
  if (top >= bottom || left >= right) return false;
  // 미리 그린 행이 조각 끝의 몇 px만 남기고 덮을 수도 있으므로 첫·끝 픽셀 안쪽을 찍는다.
  for (const y of [top + 0.5, (top + bottom) / 2, bottom - 0.5]) {
    const hit = deepElementFromPoint((left + right) / 2, y);
    if (!hit || hit.scrollHeight <= bottom - top || !hit.childElementCount) continue;
    // 가상 목록은 소수의 행을 절대 위치나 transform으로 배치한다. 일반 문서 전체를 재측정하지 않는다.
    if (hit.childElementCount > 100) continue;
    const first = getComputedStyle(hit.firstElementChild!);
    if (first.position !== 'absolute' && first.transform === 'none') continue;
    if (
      ![...hit.children].some((row) => {
        const r = row.getBoundingClientRect();
        return r.top <= y && y < r.bottom;
      })
    )
      return true;
  }
  return false;
}

/** 한 조각의 대기 한도를 공유한다. true이면 결과에 시간 초과를 알린다. */
export async function waitForContent(
  root: Element | null,
  moved: boolean,
  lazyWaitMs: number,
  limit: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (lazyWaitMs <= 0 || !root) return false;
  const budget = moved ? Math.max(1500, lazyWaitMs) : lazyWaitMs;
  const deadline = Math.min(limit, performance.now() + budget);
  // 로딩 표시가 생기기 전에도 스크롤 이벤트·비동기 목록 갱신이 실행될 시간을 둔다.
  if (moved) await delay(Math.min(450, deadline - performance.now()), signal);
  while (moved && performance.now() < deadline && hasRowGap(root)) {
    await delay(Math.min(75, deadline - performance.now()), signal);
  }
  for (;;) {
    const { pending, images } = pendingContent(root);
    const remaining = deadline - performance.now();
    if (pending) {
      if (remaining <= 0) return true;
      await delay(Math.min(75, remaining), signal);
      continue;
    }
    if (!images.length) return false;
    const timeout = new AbortController();
    const stop = () => timeout.abort(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    try {
      return await Promise.race([
        Promise.allSettled(images.map((image) => image.decode())).then(() => false),
        delay(remaining, timeout.signal).then(() => true),
      ]);
    } finally {
      signal.removeEventListener('abort', stop);
      timeout.abort();
    }
  }
}
