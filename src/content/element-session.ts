import { h, render } from 'preact';
import { current, moveSibling, selectionOf, withDepth, type Selection } from '@/core/element-path';
import {
  domTree,
  documentScrollsX,
  labelOf,
  selectionRect,
  sizeOf,
  visibleRectOf,
} from './dom-tree';
import { startElementPicker } from './element-picker';
import { captureBox, scrollAreaOf, scrollsX, scrollsY } from './scroll-area';
import { el } from './overlay/host';
import { SelectionPanel } from './panel/SelectionPanel';
import type { RegionTarget } from './region-selector';
import { loadSettings, saveSetting } from '@/shared/settings';

/**
 * 요소 선택 전체 흐름: 호버·고정(element-picker) + 선택 패널 + 키보드 조정 (docs/ux-design.md 5절).
 * 확정하면 오버레이를 지우고 대상 범위와 선택자 경로를 넘긴다.
 */
export interface ElementSessionOptions {
  forRecording: boolean;
  onConfirm: (
    target: RegionTarget,
    selector: string,
    element: Element,
    warnings: string[],
    /** 요소 녹화: 요소 따라가기 */
    follow: boolean,
    /** 요소 캡처: 요소를 가려 스크롤하며 담을 스크롤 영역 */
    area: HTMLElement | null,
  ) => void;
  onCancel: () => void;
}

const MARGIN = 16;
const DEFAULT_PANEL = { w: 360, h: 280 };

function intersects(a: DOMRect, b: { left: number; top: number; w: number; h: number }): boolean {
  return a.left < b.left + b.w && a.right > b.left && a.top < b.top + b.h && a.bottom > b.top;
}

/** 요소를 가리지 않는 모서리를 오른쪽 아래부터 고른다 */
export function placePanel(
  target: DOMRect,
  panel: { w: number; h: number },
  viewport: { w: number; h: number },
): { left: number; top: number } {
  const right = viewport.w - panel.w - MARGIN;
  const bottom = viewport.h - panel.h - MARGIN;
  const candidates = [
    { left: right, top: bottom },
    { left: MARGIN, top: bottom },
    { left: right, top: MARGIN },
    { left: MARGIN, top: MARGIN },
  ];
  const free = candidates.find((c) => !intersects(target, { ...c, ...panel }));
  const chosen = free ?? candidates[0]!;
  return { left: Math.max(MARGIN, chosen.left), top: Math.max(MARGIN, chosen.top) };
}

function clampPosition(
  pos: { left: number; top: number },
  panel: { w: number; h: number },
): { left: number; top: number } {
  return {
    left: Math.min(Math.max(8, pos.left), Math.max(8, innerWidth - panel.w - 8)),
    top: Math.min(Math.max(8, pos.top), Math.max(8, innerHeight - panel.h - 8)),
  };
}

/**
 * 확정 대상: x는 뷰포트, y는 문서 기준. overflow 조상에 잘린 부분은 빼고,
 * 가로는 녹화하거나 문서를 좌우로 스크롤할 수 없을 때 화면 안으로 자른다. 스크롤 영역에 가린 요소를 펼쳐 담을 때는
 * 캡처 직전 page:prepare가 영역 내용 기준으로 다시 잰다.
 */
export function targetOf(element: Element, forRecording: boolean): RegionTarget {
  const r =
    element === document.body ? selectionRect(element, forRecording) : visibleRectOf(element).rect;
  const wide = !forRecording && documentScrollsX();
  const left = wide ? r.left : Math.max(0, r.left);
  const right = wide ? r.right : Math.min(innerWidth, r.right);
  const top = Math.max(0, r.top + scrollY);
  const bottom = r.bottom + scrollY;
  return {
    x: left,
    y: top,
    w: Math.max(1, forRecording ? Math.round(right - left) : right - left),
    h: Math.max(1, forRecording ? Math.round(bottom - top) : bottom - top),
  };
}

/**
 * 캡처는 스크롤로 드러낼 수 있는 부분까지 이어 붙인다. 녹화는 보이는 부분만 담는다.
 */
export function clipOf(
  element: Element,
  forRecording: boolean,
): { area: HTMLElement | null; clipped: boolean } {
  const area = forRecording ? null : scrollAreaOf(element);
  if (!area) return { area, clipped: visibleRectOf(element).clipped };
  const { box, hidden } = captureBox(area);
  if (element === area) return { area, clipped: hidden > 0.5 };
  const { rect, clipped } = visibleRectOf(element, undefined, area);
  // 바깥에서 세로를, 안쪽에서 가로를 움직이는 표도 두 축 모두 드러낼 수 있다.
  return {
    area,
    clipped:
      clipped ||
      hidden > 0.5 ||
      (!scrollsX(area) && (rect.left < box.x - 0.5 || rect.right > box.x + box.w + 0.5)) ||
      (!scrollsY(area) && (rect.top < box.y - 0.5 || rect.bottom > box.y + box.h + 0.5)),
  };
}

export function startElementSession(options: ElementSessionOptions): () => void {
  let selection: Selection<Element> | null = null;
  let position: { left: number; top: number } | null = null;
  // 패널을 열 때 한 번만 자리를 고른다. 이후 깊이·형제를 바꿔도 패널이 움직이지 않게 한다
  let placed = false;
  let userMoved = false;
  let disposed = false;
  // 요소 따라가기: 마지막 선택을 설정에 기억한다. 읽기 전에는 기본값(켬)
  let follow = true;
  if (options.forRecording) {
    void loadSettings()
      .then((settings) => {
        follow = settings.record.followElement;
        if (selection) renderPanel(current(selection));
      })
      .catch(() => undefined);
  }

  const picker = startElementPicker({
    forRecording: options.forRecording,
    onLock: (target) => {
      selection = selectionOf(target, document.body, domTree);
      addEventListener('keydown', onKey, true);
      update();
    },
    onUnlock: () => closePanel(),
    onCancel: () => {
      finish();
      options.onCancel();
    },
  });

  const panelRoot = el('div', 'panel-root');
  const preview = el('div', 'preview-box', { hidden: '' });
  picker.overlay.layer.append(preview, panelRoot);

  function panelSize(): { w: number; h: number } {
    const node = panelRoot.firstElementChild as HTMLElement | null;
    return node ? { w: node.offsetWidth, h: node.offsetHeight } : DEFAULT_PANEL;
  }

  function showPreview(depth: number | null): void {
    const node = depth === null || !selection ? null : selection.path[depth];
    if (!node) {
      preview.hidden = true;
      return;
    }
    const r = selectionRect(node, options.forRecording);
    preview.hidden = false;
    Object.assign(preview.style, {
      transform: `translate(${r.left}px, ${r.top}px)`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
  }

  function update(): void {
    if (!selection || disposed) return;
    const target = current(selection);
    picker.lock(target);
    if (!placed || !position) {
      position = placePanel(selectionRect(target, options.forRecording), panelSize(), {
        w: innerWidth,
        h: innerHeight,
      });
    }
    position = clampPosition(position, panelSize());
    renderPanel(target);
    // 첫 렌더 전에는 패널 크기를 어림값으로 잡는다. 실제 크기로 다시 맞춰 화면 밖으로 나가지 않게 한다
    const measured = panelSize();
    const fitted = clampPosition(
      placed
        ? position
        : placePanel(selectionRect(target, options.forRecording), measured, {
            w: innerWidth,
            h: innerHeight,
          }),
      measured,
    );
    placed = true;
    if (fitted.left !== position.left || fitted.top !== position.top) {
      position = fitted;
      renderPanel(target);
    }
  }

  function renderPanel(target: Element): void {
    if (!selection || !position) return;
    const sel = selection;
    const clip = clipOf(target, options.forRecording);
    const area = clip.area === target ? captureBox(clip.area) : null;
    render(
      h(SelectionPanel, {
        forRecording: options.forRecording,
        path: sel.path.map((node) => ({ label: labelOf(node) })),
        depth: sel.depth,
        info: {
          tag: target.localName,
          id: target.id,
          classes: [...target.classList].slice(0, 6),
          size: sizeOf(
            area
              ? { width: area.scrollWidth, height: area.scrollHeight }
              : selectionRect(target, options.forRecording),
          ),
          clipped: clip.clipped,
        },
        position,
        follow,
        onFollow: (next) => {
          follow = next;
          void saveSetting('record.followElement', next).catch(() => undefined);
          renderPanel(target);
        },
        onDepth: (depth) => setSelection(withDepth(sel, depth)),
        onPreview: showPreview,
        onConfirm: confirm,
        onReselect: () => {
          picker.unlock();
          closePanel();
        },
        onCancel: () => {
          finish();
          options.onCancel();
        },
        onDragStart: startDrag,
      }),
      panelRoot,
    );
  }

  function setSelection(next: Selection<Element>): void {
    selection = next;
    showPreview(null);
    update();
  }

  function closePanel(): void {
    selection = null;
    // 다시 선택하면 새 요소 기준으로 자리를 고른다. 사용자가 옮긴 자리는 유지한다
    if (!userMoved) placed = false;
    removeEventListener('keydown', onKey, true);
    render(null, panelRoot);
    preview.hidden = true;
  }

  function startDrag(event: PointerEvent): void {
    if (event.button !== 0 || !position) return;
    const header = event.currentTarget as HTMLElement;
    const start = { x: event.clientX, y: event.clientY, ...position };
    // 포인터를 헤더에 붙잡아 이동·놓기 이벤트가 오버레이 안에서 오게 한다(페이지 클릭 차단과 무관)
    header.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => {
      userMoved = true;
      position = clampPosition(
        { left: start.left + e.clientX - start.x, top: start.top + e.clientY - start.y },
        panelSize(),
      );
      if (selection) renderPanel(current(selection));
    };
    const up = () => {
      header.removeEventListener('pointermove', move);
      header.removeEventListener('pointerup', up);
      header.removeEventListener('pointercancel', up);
    };
    header.addEventListener('pointermove', move);
    header.addEventListener('pointerup', up);
    header.addEventListener('pointercancel', up);
    event.preventDefault();
  }

  function onKey(event: KeyboardEvent): void {
    if (!selection) return;
    const origin = event.composedPath()[0];
    let next: Selection<Element>;
    switch (event.key) {
      case 'ArrowUp':
        next = withDepth(selection, selection.depth - 1);
        break;
      case 'ArrowDown':
        next = withDepth(selection, selection.depth + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        next = moveSibling(selection, event.key === 'ArrowLeft' ? -1 : 1, document.body, domTree);
        break;
      case 'Enter':
        // 다른 버튼에 포커스가 있으면 그 버튼의 기본 동작(클릭)을 따른다
        if (origin instanceof HTMLButtonElement && !origin.classList.contains('panel-confirm')) {
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        confirm();
        return;
      default:
        return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    setSelection(next);
  }

  function confirm(): void {
    if (!selection || disposed) return;
    const target = current(selection);
    const measured = targetOf(target, options.forRecording);
    const clip = clipOf(target, options.forRecording);
    const warnings = clip.clipped ? ['clipped'] : [];
    const selector = selection.path
      .slice(0, selection.depth + 1)
      .map((node) => labelOf(node))
      .join(' > ');
    finish();
    options.onConfirm(
      measured,
      selector,
      target,
      warnings,
      options.forRecording && follow,
      clip.area,
    );
  }

  const onResize = () => update();
  addEventListener('resize', onResize);

  function finish(): void {
    if (disposed) return;
    disposed = true;
    removeEventListener('keydown', onKey, true);
    removeEventListener('resize', onResize);
    render(null, panelRoot);
    picker.dispose();
  }

  return finish;
}
