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
import { boxOf, eachElement, encloses, visibleRectOf } from './dom-tree';
import { innerScrollers, mainScrollArea, outerScrollers, viewportHeight } from './scroll-area';
import { waitForContent } from './render-wait';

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
  scrollbar: boolean;
}
let savedScrollers: SavedScroller[] = [];
let sliceHeight = 0;
let outerMoved = false;
let pendingRender: AbortController | null = null;

export function setCaptureTarget(target: Element | null, area: HTMLElement | null = null): void {
  captureTarget = target;
  selectedArea = area;
}
const hiddenFixed = new Map<Styled, SavedStyle>();
const unstuck = new Map<Styled, { top: SavedStyle; bottom: SavedStyle }>();
let savedScrollBehavior: SavedStyle | null = null;
let savedDocumentSnap: SavedStyle | null = null;
let scrollbarStyle: HTMLStyleElement | null = null;
let htmlScrollbarHidden = false;
/** 전체 페이지 캡처: 측정(page:probe)부터 복원까지 Esc로 중단할 수 있게 한다. 페이지를 바꾸기 전 구간 포함(#86) */
let fullPageArmed = false;

function scrollingElement(): Element {
  return document.scrollingElement ?? document.documentElement;
}

function areaState(area: HTMLElement): ScrollArea {
  return { box: boxOf(area), scrollTop: area.scrollTop, scrollHeight: area.scrollHeight };
}

/** area를 주면 문서 대신 스크롤할 그 영역의 상태도 담는다 */
export function probe(area: HTMLElement | null = null): PageProbe {
  const root = scrollingElement();
  return {
    viewport: { w: innerWidth, h: innerHeight },
    dpr: devicePixelRatio,
    scroll: { x: scrollX, y: scrollY },
    scrollSize: { w: root.scrollWidth, h: root.scrollHeight },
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

function prepareScroller(el: HTMLElement): void {
  const saved = {
    el,
    top: el.scrollTop,
    left: el.scrollLeft,
    snap: saveStyle(el, 'scroll-snap-type'),
    scrollbar: false,
  };
  savedScrollers.push(saved);
  el.style.setProperty('scroll-snap-type', 'none', 'important');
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
  for (const { el, top, left, snap, scrollbar } of savedScrollers) {
    if (scrollbar) el.removeAttribute(SCROLLBAR_ATTR);
    el.scrollTo({ top, left, behavior: 'instant' });
    restoreStyle(el, 'scroll-snap-type', snap);
  }
  savedScrollers = [];
  sliceHeight = 0;
  outerMoved = false;
}

/** 영역 안쪽의 offset부터 한 조각이 보이도록 바깥 영역과 창을 각각 필요한 만큼만 움직인다. */
function revealSlice(area: HTMLElement, offset: number): boolean {
  const dpr = devicePixelRatio;
  const height = Math.floor(Math.fround(sliceHeight * dpr));
  for (let i = 1; i <= savedScrollers.length; i++) {
    const outer = savedScrollers[i]?.el;
    const view = outer ? boxOf(outer) : { y: 0, h: viewportHeight() };
    const start = deviceEdge(view.y, dpr);
    const end = deviceEdge(view.y + view.h, dpr);
    const top = deviceEdge(boxOf(area).y + offset, dpr);
    const shift = top < start ? top - start : Math.max(0, top + height - end);
    if (!shift) continue;
    (outer ?? window).scrollBy({ top: shift / dpr, behavior: 'instant' });
    outerMoved = true;
    const after = deviceEdge(boxOf(area).y + offset, dpr);
    if (after < start - 1 || after + height > end + 1) return false;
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
  for (const el of [area, ...parents]) prepareScroller(el);
  const sizes = savedScrollers.some(({ scrollbar }) => !scrollbar)
    ? await whileVisible(measureScrollers)
    : undefined;
  sliceHeight = Math.min(
    viewportHeight(),
    ...savedScrollers.map(({ el }) => boxOf(el, sizes?.get(el)).h),
  );
  // 고정된 틀 등에서 윗부분만 보이면 기존의 일부 캡처로 돌아간다. 안쪽 목록의 크기는 바꾸지 않는다.
  const end = boxOf(area, sizes?.get(area)).h - sliceHeight;
  if (sliceHeight < 1 || (end > 0 && !revealSlice(area, end)) || !revealSlice(area, 0)) {
    restoreScrollers();
    window.scrollTo({ ...before, behavior: 'instant' });
    return null;
  }
  captureArea = area;
  captureTarget = target ?? area;
  const box = boxOf(area, sizes?.get(area));
  return {
    box: { ...box, h: sliceHeight },
    scrollTop: area.scrollTop,
    scrollHeight: area.scrollHeight,
    target: areaTargetOf(target, area, box, sizes),
  };
}

/**
 * 영역 내용 기준 캡처 범위. 영역 자신(전체 페이지, 스크롤 영역을 고른 요소 캡처)이면 내용 전체,
 * 영역 안의 요소면 그 요소. 가로는 스크롤하지 않으므로 보이는 만큼만 담는다
 */
function areaTargetOf(
  target: Element | null,
  area: HTMLElement,
  box: ScrollArea['box'],
  sizes?: ReadonlyMap<Element, DOMRectReadOnly>,
): AreaCapture['target'] {
  if (!target || target === area) {
    const visible = visibleRectOf(area, sizes).rect;
    const left = Math.max(0, visible.left, box.x);
    const right = Math.min(innerWidth, visible.right, box.x + box.w);
    return { x: left, y: 0, w: Math.max(1, right - left), h: area.scrollHeight };
  }
  const visible = visibleRectOf(target, sizes).rect;
  const left = Math.max(0, visible.left);
  const right = Math.min(innerWidth, visible.right);
  const r = target.getBoundingClientRect();
  return {
    x: left,
    y: r.top - box.y + area.scrollTop,
    w: Math.max(1, right - left),
    h: Math.max(1, r.height),
  };
}

/**
 * 반복되는 고정 요소를 숨긴다. 대상 안의 sticky는 세로 고정만 풀어 뒤쪽 제목과 가로 고정 열을 남긴다.
 */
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
    if (position === 'sticky' && (!keep || encloses(keep, el))) {
      if (unstuck.has(el) || (style.top === 'auto' && style.bottom === 'auto')) return;
      unstuck.set(el, { top: saveStyle(el, 'top'), bottom: saveStyle(el, 'bottom') });
      el.style.setProperty('top', 'auto', 'important');
      el.style.setProperty('bottom', 'auto', 'important');
      return;
    }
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
function sliceVisible(area: HTMLElement | null, y: number, height: number): boolean {
  if (!area) return y >= -1 && y + height <= innerHeight + 1;
  if (!area.isConnected || y < -1 || y + height > area.clientHeight + 1) return false;
  const top = boxOf(area).y + y;
  const { rect } = visibleRectOf(area);
  return (
    top >= Math.max(0, rect.top) - 1 && top + height <= Math.min(viewportHeight(), rect.bottom) + 1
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

export function scrollToY(request: ScrollRequest): Promise<ScrollPosition> {
  return whileVisible((signal) => renderSlice(request, signal));
}

/** 렌더 대기 중 위치가 달라지면 한 번 더 맞춘다. 잘못된 조각을 이어 붙이지 않는다. */
async function renderSlice(
  { y, top, height, lazyWaitMs }: ScrollRequest,
  signal: AbortSignal,
): Promise<ScrollPosition> {
  const area = captureArea;
  const deadline = performance.now() + 3000;
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    const before = area?.scrollTop ?? scrollY;
    if (area) {
      area.scrollTo({ top: y, behavior: 'instant' });
      // 목록이 끝까지 스크롤돼도 마지막 조각은 목록 안쪽의 더 아래에 있을 수 있다.
      if (!revealSlice(area, Math.max(0, y - area.scrollTop))) break;
    } else window.scrollTo({ left: scrollX, top: y, behavior: 'instant' });
    const moved = outerMoved || Math.abs((area?.scrollTop ?? scrollY) - before) > 0.5;
    outerMoved = false;
    await settleFrames(signal);
    const timedOut = await waitForContent(
      captureTarget ?? document.body,
      moved,
      lazyWaitMs,
      deadline,
      signal,
    );
    await settleFrames(signal);
    const actual = area?.scrollTop ?? scrollY;
    if (sliceVisible(area, top - actual, height)) {
      return { scrollY: actual, originY: area ? boxOf(area).y : 0, timedOut };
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
  for (const [el, saved] of hiddenFixed) restoreStyle(el, 'visibility', saved);
  hiddenFixed.clear();
  for (const [el, styles] of unstuck) {
    restoreStyle(el, 'top', styles.top);
    restoreStyle(el, 'bottom', styles.bottom);
  }
  unstuck.clear();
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
  if (savedDocumentSnap) {
    restoreStyle(html, 'scroll-snap-type', savedDocumentSnap);
    savedDocumentSnap = null;
  }
}
