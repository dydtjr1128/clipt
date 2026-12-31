import { deviceEdge } from '@/core/stitch-plan';
import { eachElement, layoutParent } from './dom-tree';

type Cell = HTMLElement | SVGElement;
const changed = new Map<Cell, { effect: KeyframeEffect; animation: Animation }>();
const vertical = { top: 'auto', bottom: 'auto' };
const both = { ...vertical, left: 'auto', right: 'auto' };

/**
 * position과 고정 거리가 모두 !important인 셀만 원래 위치와의 차이를 잰다.
 * 인라인 변경은 같은 호출 안에서 되돌린다. 복제본에 임시 스타일을 남기지 않는다.
 */
function alignPinned(cells: Cell[]) {
  if (!cells.length) return;
  const before = cells.map((el) => ({
    rect: el.getBoundingClientRect(),
    style: el.getAttribute('style'),
  }));
  const shifts = new Map<Element, { x: number; y: number }>();
  const dpr = devicePixelRatio;
  try {
    for (const el of cells) el.style.setProperty('position', 'static', 'important');
    for (const [i, el] of cells.entries()) {
      const { rect } = before[i]!;
      const normal = el.getBoundingClientRect();
      // 열 너비가 소수일 때도 선을 그린 물리 픽셀에 맞춰 이동한다.
      shifts.set(el, {
        x: deviceEdge(normal.x, dpr) - deviceEdge(rect.x, dpr),
        y: deviceEdge(normal.y, dpr) - deviceEdge(rect.y, dpr),
      });
    }
  } finally {
    for (const [i, el] of cells.entries()) {
      const { style } = before[i]!;
      // CSSOM의 지연된 style 속성 쓰기를 먼저 반영해야 삭제 뒤 빈 속성이 다시 생기지 않는다.
      if (el.getAttribute('style') === style) continue;
      if (style === null) el.removeAttribute('style');
      else el.setAttribute('style', style);
    }
  }
  for (const el of cells) {
    // 행과 열이 만나는 셀에는 조상이 옮기는 거리까지 더하지 않는다.
    const shift = shifts.get(el)!;
    let parent = layoutParent(el);
    while (parent && !shifts.has(parent)) parent = layoutParent(parent);
    const outer = parent && shifts.get(parent);
    const x = shift.x - (outer?.x ?? 0);
    const y = shift.y - (outer?.y ?? 0);
    const frame: Keyframe = {
      translate: `${x / dpr}px ${y / dpr}px`,
      composite: 'add',
    };
    changed.get(el)!.effect.setKeyframes(x || y ? [frame, frame] : []);
  }
}

/** 셀마다 레이아웃을 다시 계산하지 않도록 단계별로 읽고 쓴다. */
function release(cells: Cell[], bothAxes: boolean) {
  const offsets = bothAxes ? both : vertical;
  const sides = Object.keys(offsets);
  for (const el of cells) {
    // 정지 효과는 원본 style을 바꾸지 않아 복제한 셀과 inset:var(...)를 보존한다.
    const effect = new KeyframeEffect(el, [offsets, offsets], { duration: 1, fill: 'both' });
    const animation = new Animation(effect);
    animation.currentTime = 0;
    changed.set(el, { effect, animation });
  }
  // !important 거리 지정은 효과보다 우선한다. 이때만 고정 방식 자체를 푼다.
  const pinned = cells.filter((el) => {
    const style = getComputedStyle(el);
    return sides.some((side) => style.getPropertyValue(side) !== 'auto');
  });
  for (const el of pinned) {
    // 고정 셀이 자식의 위치 기준이었던 경우에도 같은 기준을 남긴다.
    const frame = { position: 'static', willChange: 'transform' };
    changed.get(el)!.effect.setKeyframes([frame, frame]);
  }
  alignPinned(pinned.filter((el) => getComputedStyle(el).position === 'sticky'));
}

/** 스크롤 후 추가·복제되거나 조상의 상태에 따라 뒤늦게 고정되는 열도 촬영 직전에 확인한다. */
export function unpinTable(root: Element, bothAxes: boolean): boolean {
  const cells: Cell[] = [];
  eachElement(
    root,
    (el) => {
      if (
        el === root ||
        !(el instanceof HTMLElement || el instanceof SVGElement) ||
        changed.has(el)
      )
        return;
      const style = getComputedStyle(el);
      if (style.position !== 'sticky') return;
      if (
        style.top !== 'auto' ||
        style.bottom !== 'auto' ||
        (bothAxes && (style.left !== 'auto' || style.right !== 'auto'))
      )
        cells.push(el);
    },
    true,
  );
  release(cells, bothAxes);
  return cells.length > 0;
}

export function restoreSticky() {
  for (const { animation } of changed.values()) animation.cancel();
  changed.clear();
}
