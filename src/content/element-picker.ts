import { t } from '@/shared/i18n';
import {
  deepElementFromPoint,
  isSelectable,
  labelOf,
  layoutParent,
  overflowOf,
  selectionRect,
  sizeOf,
  visibleRectOf,
} from './dom-tree';
import { createOverlay, el, fromOverlay, type Overlay } from './overlay/host';

/**
 * 요소 선택 1·2단계: 호버 하이라이트와 클릭 고정 (docs/ux-design.md 5.1·5.2절).
 * 선택 중 페이지 클릭·링크 이동은 막고, 오버레이(패널) 안의 조작만 통과시킨다.
 * 3단계 선택 패널과 키보드 조정은 onLock 이후 호출자가 붙인다(#9).
 */
export interface PickerOptions {
  forRecording: boolean;
  /** 클릭으로 요소가 고정됨 */
  onLock: (target: Element) => void;
  /** 고정 해제(다시 선택·Esc) */
  onUnlock: () => void;
  /** 호버 단계에서 Esc: 선택 종료 */
  onCancel: () => void;
}

export interface Picker {
  overlay: Overlay;
  /** 고정된 요소. 호버 단계면 null */
  readonly locked: Element | null;
  /** 고정 상태에서 대상을 바꾼다(패널·키보드 조정) */
  lock(target: Element): void;
  unlock(): void;
  dispose(): void;
}

const BLOCKED_EVENTS = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'touchstart',
  'touchend',
] as const;

/** 모달 바깥의 요소는 최상위 레이어에 표시해도 입력을 받지 못한다. slot과 Shadow 경계도 따라간다. */
function pickerParent(): Element {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  for (const start of [active, deepElementFromPoint(innerWidth / 2, innerHeight / 2)]) {
    for (let node = start; node; node = layoutParent(node)) {
      if (node.matches('dialog:modal')) return node;
    }
  }
  return document.querySelector('dialog:modal') ?? document.documentElement;
}

export function startElementPicker(options: PickerOptions): Picker {
  const overlay = createOverlay('picker', pickerParent());
  // 패널 클릭이 페이지의 모달 닫기 등으로 이어지지 않게 한다. 확정 시 host가 제거된 뒤에도
  // 이미 시작한 클릭은 기존 경로로 버블링하므로 Shadow root에서 막는다.
  for (const type of BLOCKED_EVENTS) {
    overlay.root.addEventListener(type, (event) => event.stopPropagation());
  }

  // iframe 안의 클릭은 상위 창으로 오지 않는다. 포인터가 들어간 프레임 앞에서만 입력을 받는다.
  const cover = el('div', 'frame-cover', { hidden: '' });
  overlay.layer.append(cover);
  function coverFrame(frame: Element): void {
    const { rect } = visibleRectOf(frame);
    cover.hidden = false;
    Object.assign(cover.style, {
      transform: `translate(${rect.left}px, ${rect.top}px)`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  }

  const initialFrame = document.querySelector('iframe:hover');
  if (initialFrame) coverFrame(initialFrame);
  function onFrameEnter(event: PointerEvent): void {
    const target = event.composedPath()[0];
    if (target instanceof HTMLIFrameElement) {
      coverFrame(target);
      onMove(event);
    }
  }

  function targetAt(x: number, y: number): Element | null {
    if (!cover.hidden) cover.hidden = true;
    const target = deepElementFromPoint(x, y);
    if (target instanceof HTMLIFrameElement) coverFrame(target);
    return target;
  }

  function fromControls(event: Event): boolean {
    return fromOverlay(event, overlay) && event.composedPath()[0] !== cover;
  }

  cover.addEventListener('wheel', (event) => {
    if (event.ctrlKey || !event.deltaY) return;
    // 덮개가 받은 세로 휠은 원래 위치의 목록부터 스크롤한다. 끝에 닿으면 상위 영역으로 넘긴다.
    for (let node = targetAt(event.clientX, event.clientY); node; node = layoutParent(node)) {
      if (node === document.scrollingElement) break;
      if (
        node.scrollHeight <= node.clientHeight ||
        !['auto', 'scroll'].includes(overflowOf(node).y)
      )
        continue;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1;
      const before = node.scrollTop;
      node.scrollBy({ top: event.deltaY * unit, behavior: 'instant' });
      if (before !== node.scrollTop) {
        event.preventDefault();
        break;
      }
    }
  });

  const box = el('div', 'hl-box', { hidden: '' });
  for (const corner of ['tl', 'tr', 'bl', 'br']) box.append(el('i', `corner corner-${corner}`));
  const label = el('div', 'hl-label', { hidden: '' });
  const labelName = el('span', 'hl-name');
  const labelSize = el('span', 'hl-size');
  label.append(labelName, labelSize);
  const toast = el('div', 'toast', { role: 'status' });
  const toastKeys = el('span', 'keys');
  toastKeys.textContent = 'Enter · ↑↓ · Esc';
  toast.append(t(options.forRecording ? 'hintPickElementRec' : 'hintPickElement'), toastKeys);
  overlay.layer.append(box, label, toast);
  const html = document.documentElement;
  const savedCursor = {
    value: html.style.getPropertyValue('cursor'),
    priority: html.style.getPropertyPriority('cursor'),
    hadAttr: html.hasAttribute('style'),
  };
  html.style.setProperty('cursor', 'crosshair');

  let hovered: Element | null = null;
  let locked: Element | null = null;
  let pointer = { x: -1, y: -1 };
  let raf = 0;
  let disposed = false;

  function render(): void {
    const target = locked ?? hovered;
    if (!target || !target.isConnected) {
      box.hidden = label.hidden = true;
      return;
    }
    const r = selectionRect(target, options.forRecording);
    box.hidden = label.hidden = false;
    box.classList.toggle('is-locked', locked !== null);
    label.classList.toggle('is-locked', locked !== null);
    Object.assign(box.style, {
      transform: `translate(${r.left}px, ${r.top}px)`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
    labelName.textContent = labelOf(target);
    labelSize.textContent = sizeOf(r);
    // 라벨: 박스 위 바깥 → 공간이 없으면 아래 → 그래도 없으면 안쪽 위
    const labelH = 22;
    const labelW = label.offsetWidth || 120;
    let top = r.top - labelH - 4;
    if (top < 2) top = r.bottom + 4;
    if (top + labelH > innerHeight - 2) top = Math.max(2, r.top + 4);
    const left = Math.min(Math.max(2, r.left), innerWidth - labelW - 2);
    label.style.transform = `translate(${left}px, ${top}px)`;
  }

  function schedule(): void {
    if (raf || disposed) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (pointer.x >= 0 && (!locked || !cover.hidden)) {
        const target = targetAt(pointer.x, pointer.y);
        if (!locked) hovered = target;
      }
      render();
    });
  }

  function onMove(event: PointerEvent): void {
    if (fromControls(event)) return;
    pointer = { x: event.clientX, y: event.clientY };
    if (event.clientY < 60) toast.classList.remove('is-hidden');
    if (!locked || !cover.hidden) schedule();
  }

  function onBlocked(event: Event): void {
    if (disposed || fromControls(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click' || locked) return;
    const click = event as MouseEvent;
    if (click.button !== 0) return;
    const target = targetAt(click.clientX, click.clientY) ?? hovered;
    if (target) api.lock(target);
  }

  /** 키보드로 고정할 요소: 호버 요소 → 포인터 아래 → 화면 가운데. 페이지가 바뀌어 분리됐거나 선택할 수 없으면 건너뛴다 */
  function keyboardTarget(): Element | null {
    const valid = (el: Element | null) => (el?.isConnected && isSelectable(el) ? el : null);
    return (
      valid(hovered) ??
      (pointer.x >= 0 ? valid(targetAt(pointer.x, pointer.y)) : null) ??
      valid(targetAt(innerWidth / 2, innerHeight / 2))
    );
  }

  function onKey(event: KeyboardEvent): void {
    // 키보드만으로 시작: 호버 단계의 Enter·↑·↓는 호버한 요소(없으면 화면 가운데 요소)를 고정한다.
    // 고정 뒤의 키는 선택 패널(element-session)이 맡는다
    if (
      !locked &&
      (event.key === 'Enter' || event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const target = keyboardTarget();
      // 고를 수 있는 요소가 없으면(빈 화면 등) 고정하지 않는다
      if (target) api.lock(target);
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (locked) {
      api.unlock();
      options.onUnlock();
    } else {
      api.dispose();
      options.onCancel();
    }
  }

  const onViewportChange = () => schedule();
  const toastTimer = setTimeout(() => toast.classList.add('is-hidden'), 3000);
  addEventListener('pointermove', onMove, { capture: true, passive: true });
  addEventListener('pointerover', onFrameEnter, true);
  for (const type of BLOCKED_EVENTS) addEventListener(type, onBlocked, true);
  addEventListener('keydown', onKey, true);
  addEventListener('scroll', onViewportChange, true);
  addEventListener('resize', onViewportChange);

  const api: Picker = {
    overlay,
    get locked() {
      return locked;
    },
    lock(target) {
      const first = locked === null;
      locked = target;
      hovered = null;
      render();
      if (first) {
        box.classList.remove('is-pulse');
        void box.offsetWidth; // 애니메이션 재시작
        box.classList.add('is-pulse');
        options.onLock(target);
      }
    },
    unlock() {
      locked = null;
      schedule();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(toastTimer);
      removeEventListener('pointermove', onMove, { capture: true });
      removeEventListener('pointerover', onFrameEnter, true);
      for (const type of BLOCKED_EVENTS) removeEventListener(type, onBlocked, true);
      removeEventListener('keydown', onKey, true);
      removeEventListener('scroll', onViewportChange, true);
      removeEventListener('resize', onViewportChange);
      if (savedCursor.value)
        html.style.setProperty('cursor', savedCursor.value, savedCursor.priority);
      else html.style.removeProperty('cursor');
      if (!savedCursor.hadAttr && html.getAttribute('style') === '') html.removeAttribute('style');
      overlay.dispose();
    },
  };
  return api;
}
