/**
 * 캡처를 위한 페이지 측정·임시 변경·복원 (docs/architecture.md 8.1절).
 * 바꾼 인라인 스타일과 스크롤 위치를 모두 기억했다가 restore에서 그대로 되돌린다.
 */

import type {
  AreaCapture,
  PageProbe,
  ScrollArea,
  ScrollPosition,
  ScrollRequest,
} from '@/core/page';
import { CliptError } from '@/core/errors';
import { deviceEdge } from '@/core/stitch-plan';
import {
  boxOf,
  documentScrollsX,
  eachElement,
  encloses,
  rightOrigin,
  scrollingElement,
  viewportBox,
  visibleRectOf,
} from './dom-tree';
import {
  captureBox,
  innerScrollers,
  mainScrollArea,
  outerScrollers,
  scrollsX,
  scrollsY,
} from './scroll-area';
import { waitForContent } from './render-wait';
import { unpinTable, restoreSticky } from './sticky';

export type { PageProbe };

interface SavedStyle {
  value: string;
  priority: string;
  /** 원래 style 속성이 있었는지. 없었다면 복원 후 빈 style 속성도 지운다 */
  hadAttr: boolean;
}

/** 인라인 스타일을 바꿀 수 있는 요소 */
type Styled = HTMLElement | SVGElement;

function saveStyle(el: Styled, prop: string): SavedStyle {
  return {
    value: el.style.getPropertyValue(prop),
    priority: el.style.getPropertyPriority(prop),
    hadAttr: el.hasAttribute('style'),
  };
}

function restoreStyle(el: Styled, prop: string, saved: SavedStyle): void {
  if (saved.value) el.style.setProperty(prop, saved.value, saved.priority);
  else el.style.removeProperty(prop);
  if (!saved.hadAttr && el.getAttribute('style') === '') el.removeAttribute('style');
}

const SCROLLBAR_CLASS = 'clipt-hide-scrollbar';
const SCROLLBAR_ATTR = 'data-clipt-hide-scrollbar';

let savedScroll: { x: number; y: number } | null = null;
/** 캡처 대상(요소 또는 스크롤 영역). 고정 요소를 숨길 때 이 요소를 감싼 요소는 남긴다 */
let captureTarget: Element | null = null;
/** 요소 캡처: 선택 확정 때 고른, 요소를 가린 스크롤 영역 */
let selectedArea: HTMLElement | null = null;
/** 문서 대신 스크롤하는 영역 (page:prepare에서 정함) */
let captureArea: HTMLElement | null = null;
interface SavedScroller {
  el: HTMLElement;
  top: number;
  left: number;
  snap: SavedStyle;
  anchor: SavedStyle;
  maxWidth?: SavedStyle;
  scrollbar: boolean;
}
let savedScrollers: SavedScroller[] = [];
let slice = { w: 0, h: 0 };
let sizes: ReadonlyMap<Element, DOMRectReadOnly> | undefined;
let outerMoved = false;
let pendingRender: AbortController | null = null;

export function setCaptureTarget(target: Element | null, area: HTMLElement | null = null): void {
  captureTarget = target;
  selectedArea = area;
}
const hiddenFixed = new Map<Styled, SavedStyle>();
let savedScrollBehavior: SavedStyle | null = null;
let savedDocumentSnap: SavedStyle | null = null;
let savedDocumentAnchor: SavedStyle | null = null;
let scrollbarStyle: HTMLStyleElement | null = null;
let htmlScrollbarHidden = false;
/** 전체 페이지 캡처: 측정(page:probe)부터 복원까지 Esc로 중단할 수 있게 한다. 페이지를 바꾸기 전 구간 포함(#86) */
let fullPageArmed = false;

/** Chromium의 RTL scrollLeft는 오른쪽 끝이 0이고 왼쪽이 음수다. */
function rtlOffset(el: Element, width: number) {
  if (el.scrollWidth <= el.clientWidth || !rightOrigin(el)) return 0;
  return Math.max(0, deviceEdge(el.scrollWidth - width, devicePixelRatio) / devicePixelRatio);
}

function areaState(area: HTMLElement): ScrollArea {
  const { box, hidden, scrollWidth, scrollHeight } = captureBox(area, sizes);
  return {
    box,
    scrollLeft: scrollsX(area) ? area.scrollLeft + rtlOffset(area, box.w + hidden) : 0,
    scrollTop: scrollsY(area) ? area.scrollTop : 0,
    scrollWidth,
    scrollHeight,
  };
}

function pageLeft(): number {
  const root = scrollingElement();
  return root && documentScrollsX() ? scrollX + rtlOffset(root, root.clientWidth) : 0;
}

/** area를 주면 문서 대신 스크롤할 그 영역의 상태도 담는다 */
export function probe(area: HTMLElement | null = null): PageProbe {
  const root = scrollingElement();
  return {
    viewport: { w: innerWidth, h: innerHeight },
    ...(documentScrollsX() ? { documentView: viewportBox() } : {}),
    dpr: devicePixelRatio,
    scroll: { x: pageLeft(), y: scrollY },
    scrollSize: { w: documentScrollsX() ? root.scrollWidth : innerWidth, h: root.scrollHeight },
    innerScroller: innerScrollers().length > 0,
    ...(area ? { area: areaState(area) } : {}),
  };
}

/**
 * 전체 페이지 캡처 전 측정. 문서 대신 스크롤할 안쪽 영역이 있으면 함께 알린다.
 * 서비스 워커는 이 측정 뒤에 작업을 capturing으로 바꾸므로, 여기서부터 Esc 중단을 켜 둔다(restore에서 끈다)
 */
export function probeFullPage(): PageProbe {
  fullPageArmed = true;
  return probe(mainScrollArea());
}

/** Esc로 중단할 수 있는 구간인지: 전체 페이지 캡처 측정 뒤이거나, 캡처를 위해 페이지를 바꿔 둔 상태 */
export function isCapturing(): boolean {
  return fullPageArmed || savedScroll !== null;
}

/** 문서(html 클래스)와 스크롤 영역(속성)의 스크롤바를 숨기는 규칙 */
function ensureScrollbarStyle(): void {
  if (scrollbarStyle) return;
  scrollbarStyle = document.createElement('style');
  scrollbarStyle.textContent =
    `html.${SCROLLBAR_CLASS},[${SCROLLBAR_ATTR}]{scrollbar-width:none!important}` +
    `html.${SCROLLBAR_CLASS}::-webkit-scrollbar,[${SCROLLBAR_ATTR}]::-webkit-scrollbar{display:none!important}`;
  document.head.append(scrollbarStyle);
}

/**
 * 캡처 시작 전: 현재 스크롤 위치를 기억하고, 부드러운 스크롤과 스크롤바를 끈다.
 * area면 문서 대신 그 스크롤 영역(main: 가장 큰 안쪽 영역, target: 선택한 요소를 가린 영역)을
 * 스크롤하도록 준비하고 상태를 돌려준다. 조각을 드러낼 수 없으면 null(문서를 스크롤한다)
 */
export async function prepare(options: {
  hideScrollbar: boolean;
  area?: 'main' | 'target';
}): Promise<AreaCapture | null> {
  if (!savedScroll) savedScroll = { x: scrollX, y: scrollY };
  const html = document.documentElement;
  if (!savedScrollBehavior) {
    savedScrollBehavior = saveStyle(html, 'scroll-behavior');
    savedDocumentSnap = saveStyle(html, 'scroll-snap-type');
    savedDocumentAnchor = saveStyle(html, 'overflow-anchor');
    html.style.setProperty('overflow-anchor', 'none', 'important');
    html.style.setProperty('scroll-behavior', 'auto', 'important');
    html.style.setProperty('scroll-snap-type', 'none', 'important');
  }
  if (options.hideScrollbar && !htmlScrollbarHidden) {
    ensureScrollbarStyle();
    html.classList.add(SCROLLBAR_CLASS);
    htmlScrollbarHidden = true;
  }
  if (options.area === 'main') return prepareArea(mainScrollArea(), null);
  if (options.area === 'target') return prepareArea(selectedArea, captureTarget);
  return null;
}

/** 소수 배율 RTL에서 Chromium이 왼쪽 끝 한 픽셀을 스크롤바 뒤에 남기는 경우를 막는다.
 * 레이아웃의 전체 내용 크기가 유지될 때만 상자 폭을 한 물리 픽셀 미만으로 맞춘다. */
function alignRtlWidth(el: HTMLElement): SavedStyle | undefined {
  if (!scrollsX(el) || !rightOrigin(el)) return;
  const dpr = devicePixelRatio;
  const w = el.getBoundingClientRect().width;
  const whole = Math.floor(Math.fround(w * dpr)) / dpr;
  if (w - whole < 0.001) return;
  const style = getComputedStyle(el);
  const extra =
    style.boxSizing === 'border-box'
      ? 0
      : parseFloat(style.borderLeftWidth) +
        parseFloat(style.borderRightWidth) +
        parseFloat(style.paddingLeft) +
        parseFloat(style.paddingRight);
  const saved = saveStyle(el, 'max-width');
  const width = el.scrollWidth;
  const height = el.scrollHeight;
  el.style.setProperty('max-width', `${whole - extra}px`, 'important');
  if (width === el.scrollWidth && height === el.scrollHeight) return saved;
  restoreStyle(el, 'max-width', saved);
}

function snapshotScroller(el: HTMLElement): SavedScroller {
  return {
    el,
    top: el.scrollTop,
    left: el.scrollLeft,
    snap: saveStyle(el, 'scroll-snap-type'),
    anchor: saveStyle(el, 'overflow-anchor'),
    scrollbar: false,
  };
}

function prepareScroller(saved: SavedScroller): void {
  const { el } = saved;
  el.style.setProperty('scroll-snap-type', 'none', 'important');
  const limit = alignRtlWidth(el);
  if (limit) saved.maxWidth = limit;
  // 자리를 차지하는 스크롤바는 숨기면 내용 너비가 바뀌므로 둔다.
  const width = el.clientWidth;
  const height = el.clientHeight;
  ensureScrollbarStyle();
  if (!el.hasAttribute(SCROLLBAR_ATTR)) {
    el.setAttribute(SCROLLBAR_ATTR, '');
    if (el.clientWidth === width && el.clientHeight === height) saved.scrollbar = true;
    else el.removeAttribute(SCROLLBAR_ATTR);
  }
}

function restoreScrollers(): void {
  for (const { el, top, left, snap, scrollbar, maxWidth } of savedScrollers) {
    if (maxWidth) restoreStyle(el, 'max-width', maxWidth);
    if (scrollbar) el.removeAttribute(SCROLLBAR_ATTR);
    el.scrollTo({ top, left, behavior: 'instant' });
    restoreStyle(el, 'scroll-snap-type', snap);
  }
  for (const { el, anchor } of savedScrollers) restoreStyle(el, 'overflow-anchor', anchor);
  savedScrollers = [];
  slice = { w: 0, h: 0 };
  sizes = undefined;
  outerMoved = false;
}

/** 바깥 상자와 창은 안쪽 스크롤만으로 드러나지 않는 분량만 움직인다. */
function revealSlice(area: HTMLElement, x: number, y: number): boolean {
  const dpr = devicePixelRatio;
  const width = Math.floor(Math.fround(slice.w * dpr));
  const height = Math.floor(Math.fround(slice.h * dpr));
  for (let i = 1; i <= savedScrollers.length; i++) {
    const outer = savedScrollers[i]?.el;
    const view = outer ? boxOf(outer, sizes?.get(outer)) : viewportBox();
    const left = deviceEdge(view.x, dpr);
    const top = deviceEdge(view.y, dpr);
    const right = deviceEdge(view.x + view.w, dpr);
    const bottom = deviceEdge(view.y + view.h, dpr);
    const { box } = captureBox(area, sizes);
    const ax = deviceEdge(box.x + x, dpr);
    const ay = deviceEdge(box.y + y, dpr);
    const dx = ax < left ? ax - left : Math.max(0, ax + width - right);
    const dy = ay < top ? ay - top : Math.max(0, ay + height - bottom);
    if (!dx && !dy) continue;
    (outer ?? window).scrollBy({ left: dx / dpr, top: dy / dpr, behavior: 'instant' });
    outerMoved = true;
    const after = captureBox(area, sizes).box;
    const bx = deviceEdge(after.x + x, dpr);
    const by = deviceEdge(after.y + y, dpr);
    if (bx < left - 1 || bx + width > right + 1 || by < top - 1 || by + height > bottom + 1)
      return false;
  }
  return true;
}

/** 자리를 차지하는 스크롤바가 있을 때만 본문 크기를 한 번 잰다. */
async function measureScrollers(signal: AbortSignal) {
  const sizes = new Map<Element, DOMRectReadOnly>();
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) sizes.set(entry.target, entry.contentRect);
  });
  try {
    for (const { el, scrollbar } of savedScrollers) if (!scrollbar) observer.observe(el);
    await settleFrames(signal);
    return sizes;
  } finally {
    observer.disconnect();
  }
}

async function prepareArea(
  area: HTMLElement | null,
  target: Element | null,
): Promise<AreaCapture | null> {
  if (!area?.isConnected) return null;
  const parents = outerScrollers(area);
  if (!parents) return null;
  const before = { left: scrollX, top: scrollY };
  // 안쪽 셀이나 스크롤바가 움직여도 브라우저가 바깥 위치를 보정하지 않도록 먼저 전부 기억한다.
  savedScrollers = [area, ...parents].map(snapshotScroller);
  for (const { el } of savedScrollers) el.style.setProperty('overflow-anchor', 'none', 'important');
  savedScrollers.forEach(prepareScroller);
  sizes = savedScrollers.some(({ scrollbar }) => !scrollbar)
    ? await whileVisible(measureScrollers)
    : undefined;
  const boxes = savedScrollers.map(({ el }) => captureBox(el, sizes).box);
  const view = viewportBox();
  slice = {
    w: Math.min(view.w, ...boxes.map((box) => box.w)),
    h: Math.min(view.h, ...boxes.map((box) => box.h)),
  };
  const endX = boxes[0]!.w - slice.w;
  const endY = boxes[0]!.h - slice.h;
  if (
    slice.w < 1 ||
    slice.h < 1 ||
    ((endX > 0 || endY > 0) && !revealSlice(area, endX, endY)) ||
    !revealSlice(area, 0, 0)
  ) {
    restoreScrollers();
    window.scrollTo({ ...before, behavior: 'instant' });
    return null;
  }
  captureArea = area;
  captureTarget = target ?? area;
  const state = areaState(area);
  const { box, scrollLeft, scrollTop, scrollWidth, scrollHeight } = state;
  // 상자를 고르면 스크롤 내용 전체, 안의 표를 고르면 주변 여백을 빼고 표 범위만 담는다.
  const rect = target && target !== area ? visibleRectOf(target, sizes, area).rect : null;
  return {
    ...state,
    box: { ...box, ...slice },
    target: rect
      ? {
          x: rect.left - box.x + scrollLeft,
          y: rect.top - box.y + scrollTop,
          w: rect.width,
          h: rect.height,
        }
      : { x: 0, y: 0, w: scrollWidth, h: scrollHeight },
  };
}

/** 반복되는 고정 요소를 숨긴다. 대상 안의 sticky는 렌더 대기 뒤 제자리로 돌린다. */
export function hideFixed(keepDescendants = true): number {
  const keep = captureTarget;
  if (!document.body) return hiddenFixed.size;
  eachElement(document.body, (el) => {
    if (el === document.body) return;
    if (!(el instanceof HTMLElement || el instanceof SVGElement) || hiddenFixed.has(el)) return;
    const style = getComputedStyle(el);
    const position = style.position;
    if (position !== 'fixed' && position !== 'sticky') return;
    if (keep && (encloses(el, keep) || (keepDescendants && encloses(keep, el)))) return;
    if (position === 'sticky' && (!keep || encloses(keep, el))) return;
    hiddenFixed.set(el, saveStyle(el, 'visibility'));
    el.style.setProperty('visibility', 'hidden', 'important');
  });
  return hiddenFixed.size;
}

function nextFrame(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      cancelAnimationFrame(frame);
      reject(signal?.reason);
    };
    const frame = requestAnimationFrame(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    });
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** 두 프레임을 기다려 스크롤·스타일 변경이 화면에 반영되게 한다 */
export async function settleFrames(signal?: AbortSignal): Promise<void> {
  await nextFrame(signal);
  await nextFrame(signal);
}

/** 늦게 생긴 머리글이나 스크롤 위치 보정으로 조각이 영역이나 화면 밖으로 밀렸는지 확인한다. */
function sliceVisible(
  area: HTMLElement | null,
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  if (!area)
    return x >= -1 && y >= -1 && x + width <= innerWidth + 1 && y + height <= innerHeight + 1;
  if (!area.isConnected || x < -1 || y < -1) return false;
  const { box } = captureBox(area, sizes);
  if (x + width > box.w + 1 || y + height > box.h + 1) return false;
  const { rect } = visibleRectOf(area, sizes);
  const view = viewportBox();
  const left = box.x + x;
  const top = box.y + y;
  return (
    left >= Math.max(0, rect.left) - 1 &&
    left + width <= Math.min(view.w, rect.right) + 1 &&
    top >= Math.max(0, rect.top) - 1 &&
    top + height <= Math.min(view.h, rect.bottom) + 1
  );
}

/** 숨겨진 탭의 requestAnimationFrame은 멈출 수 있다. 복원 후 이전 조각의 재시도도 막는다. */
async function whileVisible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const onVisibility = () => {
    if (document.hidden) controller.abort(new CliptError('CAPTURE_FAILED', 'capture tab hidden'));
  };
  pendingRender = controller;
  document.addEventListener('visibilitychange', onVisibility, true);
  try {
    onVisibility();
    return await run(controller.signal);
  } finally {
    document.removeEventListener('visibilitychange', onVisibility, true);
    if (pendingRender === controller) pendingRender = null;
  }
}

export function scrollToPiece(request: ScrollRequest): Promise<ScrollPosition> {
  return whileVisible((signal) => renderSlice(request, signal));
}

/** 렌더 대기 중 위치가 달라지면 한 번 더 맞춘다. 잘못된 조각을 이어 붙이지 않는다. */
async function renderSlice(
  { x, y, left, top, width, height, lazyWaitMs, unpin }: ScrollRequest,
  signal: AbortSignal,
): Promise<ScrollPosition> {
  const area = captureArea;
  const deadline = performance.now() + 3000;
  signal.throwIfAborted();
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    // 가상 표는 스크롤할 때 같은 DOM 셀의 열과 고정 방식을 바꿀 수 있다.
    restoreSticky();
    const beforeX = area?.scrollLeft ?? scrollX;
    const beforeY = area?.scrollTop ?? scrollY;
    if (area) {
      const box = boxOf(area, sizes?.get(area));
      area.scrollTo({
        left: scrollsX(area) ? x - rtlOffset(area, box.w) : beforeX,
        top: scrollsY(area) ? y : beforeY,
        behavior: 'instant',
      });
      // 안쪽이 끝까지 스크롤되면 바깥 상자나 창을 더 움직일 수 있다.
      const pos = areaState(area);
      if (!revealSlice(area, Math.max(0, x - pos.scrollLeft), Math.max(0, y - pos.scrollTop)))
        break;
    } else {
      const root = scrollingElement();
      window.scrollTo({
        left: root && documentScrollsX() ? x - rtlOffset(root, root.clientWidth) : scrollX,
        top: y,
        behavior: 'instant',
      });
    }
    const moved =
      outerMoved ||
      Math.abs((area?.scrollTop ?? scrollY) - beforeY) > 0.5 ||
      Math.abs((area?.scrollLeft ?? scrollX) - beforeX) > 0.5;
    outerMoved = false;
    await settleFrames(signal);
    const timedOut = await waitForContent(
      captureTarget ?? document.body,
      moved,
      lazyWaitMs,
      deadline,
      signal,
    );
    signal.throwIfAborted();
    const root = captureTarget ?? document.body;
    if (unpin && root) unpinTable(root, unpin === 'both');
    await settleFrames(signal);
    // 마지막 프레임에 교체한 고정 셀이 본문을 덮지 않도록 한 번 더 확인한다.
    signal.throwIfAborted();
    if (unpin && root && unpinTable(root, unpin === 'both')) await settleFrames(signal);
    const state = area ? areaState(area) : null;
    const actualX = state?.scrollLeft ?? pageLeft();
    const actualY = state?.scrollTop ?? scrollY;
    if (sliceVisible(area, left - actualX, top - actualY, width, height)) {
      return {
        scrollX: actualX,
        scrollY: actualY,
        originX: state?.box.x ?? 0,
        originY: state?.box.y ?? 0,
        timedOut,
      };
    }
    if (performance.now() >= deadline) break;
  }
  throw new CliptError('CAPTURE_FAILED', 'requested slice is outside the viewport');
}

/** 캡처가 끝나거나 취소되면 바꾼 것을 모두 되돌린다 */
export function restore(): void {
  pendingRender?.abort(new CliptError('NO_JOB', 'capture restored'));
  pendingRender = null;
  fullPageArmed = false;
  captureTarget = null;
  selectedArea = null;
  captureArea = null;
  restoreSticky();
  for (const [el, saved] of hiddenFixed) restoreStyle(el, 'visibility', saved);
  hiddenFixed.clear();
  restoreScrollers();
  const html = document.documentElement;
  if (htmlScrollbarHidden) {
    html.classList.remove(SCROLLBAR_CLASS);
    if (html.getAttribute('class') === '') html.removeAttribute('class');
    htmlScrollbarHidden = false;
  }
  if (scrollbarStyle) {
    scrollbarStyle.remove();
    scrollbarStyle = null;
  }
  if (savedScroll) {
    window.scrollTo({ left: savedScroll.x, top: savedScroll.y, behavior: 'instant' });
    savedScroll = null;
  }
  if (savedScrollBehavior) {
    restoreStyle(html, 'scroll-behavior', savedScrollBehavior);
    savedScrollBehavior = null;
  }
  if (savedDocumentAnchor) {
    restoreStyle(html, 'overflow-anchor', savedDocumentAnchor);
    savedDocumentAnchor = null;
  }
  if (savedDocumentSnap) {
    restoreStyle(html, 'scroll-snap-type', savedDocumentSnap);
    savedDocumentSnap = null;
  }
}
