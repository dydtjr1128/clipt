import { describe, type TreeAdapter } from '@/core/element-path';
import { deviceEdge } from '@/core/stitch-plan';
import { HOST_TAG } from './overlay/host';

/**
 * DOM 트리 어댑터 (docs/architecture.md 8.2절).
 * 열린 Shadow DOM 안까지 내려가고, 부모는 Shadow 경계를 넘어 host로 올라간다.
 */
function isOverlay(el: Element): boolean {
  return el.localName === HOST_TAG;
}

export function isSelectable(el: Element): boolean {
  if (isOverlay(el) || el === document.documentElement) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'contents';
}

export const domTree: TreeAdapter<Element> = {
  parent(el) {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  },
  children(el) {
    return [...el.children];
  },
  siblings(el) {
    if (el.parentElement) return [...el.parentElement.children];
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? [...root.children] : [el];
  },
  selectable: isSelectable,
};

/**
 * 화면 배치(평탄 트리) 기준 부모. slot에 배치된 요소는 그 slot, Shadow root 최상위 요소는 host다.
 * 잘림·스크롤 조상과 고정 요소를 따질 때 쓴다(요소 경로는 domTree.parent)
 */
export function layoutParent(el: Element): Element | null {
  return el.assignedSlot ?? domTree.parent(el);
}

/** 화면 배치에서 a가 b 자신이거나 b를 감싸는지. slot과 Shadow 경계를 넘어 올라가며 확인한다 */
export function encloses(a: Element, b: Element): boolean {
  for (let node: Element | null = b; node; node = layoutParent(node)) {
    if (node === a) return true;
  }
  return false;
}

/** 열린 Shadow DOM 안까지 방문한다. flat이면 화면 배치대로 slot에 배정된 요소를 따라간다. */
export function eachElement(root: Element, visit: (el: Element) => void, flat = false): void {
  const stack: Element[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (isOverlay(el)) continue;
    visit(el);
    if (flat && el instanceof HTMLSlotElement) {
      stack.push(...el.assignedElements({ flatten: true }));
      continue;
    }
    if (!flat || !el.shadowRoot) for (const child of el.children) stack.push(child);
    if (el.shadowRoot) for (const child of el.shadowRoot.children) stack.push(child);
  }
}

/**
 * 요소 자신의 overflow. html이 양쪽 모두 visible이면 body의 overflow는 뷰포트로 전파되어
 * body 자신은 자르지도 스크롤하지도 않는다
 */
export function overflowOf(el: Element): { x: string; y: string } {
  if (el === document.body) {
    const root = getComputedStyle(document.documentElement);
    if (root.overflowX === 'visible' && root.overflowY === 'visible') {
      return { x: 'visible', y: 'visible' };
    }
  }
  const style = getComputedStyle(el);
  return { x: style.overflowX, y: style.overflowY };
}

/** 좌표 아래의 가장 깊은 요소. 열린 Shadow root 안으로 반복해서 내려간다 */
export function deepElementFromPoint(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);
  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (el && isOverlay(el)) return null;
  // 크기가 없는 요소면 선택 가능한 조상으로 올라간다
  while (el && !isSelectable(el)) el = domTree.parent(el);
  return el;
}

export function labelOf(el: Element): string {
  return describe({
    tag: el.localName,
    id: el.id || undefined,
    classes: [...el.classList],
  });
}

export function scrollingElement(): Element {
  return document.scrollingElement ?? document.documentElement;
}

/** 창 가장자리의 스크롤바가 차지하는 공간은 조각에서 제외한다. */
export function viewportBox() {
  const root = document.compatMode === 'BackCompat' ? document.body : document.documentElement;
  return {
    x: 0,
    y: 0,
    w: Math.min(innerWidth, root?.clientWidth || innerWidth),
    h: Math.min(innerHeight, root?.clientHeight || innerHeight),
  };
}

export function documentScrollsX(): boolean {
  if (scrollingElement().scrollWidth <= viewportBox().w) return false;
  const root = getComputedStyle(document.documentElement);
  const overflow =
    root.overflowX === 'visible' && root.overflowY === 'visible' && document.body
      ? getComputedStyle(document.body).overflowX
      : root.overflowX;
  return overflow !== 'hidden' && overflow !== 'clip';
}

export function rightOrigin(el: Element): boolean {
  // 표준 모드에서도 문서의 가로 방향은 body가 결정할 수 있다.
  const style = getComputedStyle(el === scrollingElement() ? (document.body ?? el) : el);
  return style.writingMode === 'horizontal-tb'
    ? style.direction === 'rtl'
    : style.writingMode.endsWith('-rl');
}

/** body 너머로 흐르는 표도 문서 스크롤로 볼 수 있다. 녹화는 원래 상자를 쓴다. */
export function selectionRect(el: Element, forRecording: boolean): DOMRect {
  const r = el.getBoundingClientRect();
  if (forRecording || el !== document.body) return r;
  const root = scrollingElement();
  const overflow = overflowOf(el);
  const width =
    overflow.x === 'visible' && documentScrollsX()
      ? Math.max(r.width, Math.min(el.scrollWidth, root.scrollWidth))
      : r.width;
  const left = width > r.width && rightOrigin(root) ? r.right - width : r.left;
  const height =
    overflow.y === 'visible' && root.scrollHeight > innerHeight
      ? Math.max(r.height, Math.min(el.scrollHeight, root.scrollHeight - scrollY - r.top))
      : r.height;
  return new DOMRect(left, r.top, width, height);
}

export function sizeOf(r: Pick<DOMRect, 'width' | 'height'>): string {
  return `${Math.round(r.width)}×${Math.round(r.height)}`;
}

/** client 계열은 정수 CSS px이다. 테두리의 소수 부분을 살리되 스크롤바가 차지한 공간은 제외한다. */
export function boxOf(el: Element, content?: DOMRectReadOnly) {
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const left = parseFloat(style.borderLeftWidth);
  const top = parseFloat(style.borderTopWidth);
  let width = rect.width - left - parseFloat(style.borderRightWidth);
  let height = rect.height - top - parseFloat(style.borderBottomWidth);
  let inset = left;
  if (content) {
    // ResizeObserver의 contentRect는 패딩을 제외한다. 스크롤바만 물리 픽셀 단위로 뺀다.
    const gapX =
      width - content.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const gapY =
      height - content.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const gutter = deviceEdge(gapX, devicePixelRatio) / devicePixelRatio;
    width -= gutter;
    height -= deviceEdge(gapY, devicePixelRatio) / devicePixelRatio;
    if (el.clientLeft > Math.round(left)) {
      inset += style.scrollbarGutter.includes('both-edges') ? gutter / 2 : gutter;
    }
  }
  return {
    x: rect.left + (Math.round(inset) === el.clientLeft ? inset : el.clientLeft),
    y: rect.top + (Math.round(top) === el.clientTop ? top : el.clientTop),
    w: Math.round(width) === el.clientWidth ? width : el.clientWidth,
    h: Math.round(height) === el.clientHeight ? height : el.clientHeight,
  };
}

/**
 * 요소에서 실제로 보이는 사각형(뷰포트 CSS px). overflow로 잘라내는 조상(스스로 스크롤되는 body 포함)과
 * 겹친 부분만 남긴다. 문서 자체 스크롤은 스티칭으로 담으므로 여기서는 자르지 않는다.
 */
export function visibleRectOf(
  el: Element,
  sizes?: ReadonlyMap<Element, DOMRectReadOnly>,
  /** 이 상자부터는 스크롤로 드러내므로 그 안에서 이미 가린 부분만 자른다. */
  stopBefore?: Element,
): { rect: DOMRect; clipped: boolean } {
  const r = el.getBoundingClientRect();
  let left = r.left;
  let top = r.top;
  let right = r.right;
  let bottom = r.bottom;
  const scroller = document.scrollingElement ?? document.documentElement;
  for (
    let node = layoutParent(el);
    node && node !== document.documentElement;
    node = layoutParent(node)
  ) {
    if (node === scroller || node === stopBefore) break;
    const overflow = overflowOf(node);
    const clipsX = overflow.x !== 'visible';
    const clipsY = overflow.y !== 'visible';
    if (!clipsX && !clipsY) continue;
    // 테두리 안쪽(스크롤바 제외) 영역으로 자른다
    const box = boxOf(node, sizes?.get(node));
    if (clipsX) {
      left = Math.max(left, box.x);
      right = Math.min(right, box.x + box.w);
    }
    if (clipsY) {
      top = Math.max(top, box.y);
      bottom = Math.min(bottom, box.y + box.h);
    }
  }
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  const clipped =
    Math.round(width) < Math.round(r.width) || Math.round(height) < Math.round(r.height);
  return { rect: new DOMRect(left, top, width, height), clipped };
}
