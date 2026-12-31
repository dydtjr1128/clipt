import type { ScrollPosition } from './page';

/**
 * 스크롤 스티칭 계획 (docs/architecture.md 8.1절). 브라우저 API에 의존하지 않는다.
 * 좌표는 모두 스크롤하는 대상(문서 또는 스크롤 영역)의 내용 기준 CSS px이며,
 * 조각의 경계는 물리 픽셀에서 계산한다.
 */

/** Chrome 캔버스 한계: 한 변 32767px, 면적 16384² */
export const CANVAS_MAX_SIDE = 32767;
export const CANVAS_MAX_AREA = 16384 * 16384;

export interface StitchInput {
  /** 문서 또는 안쪽 스크롤 영역의 내용 기준 좌표 */
  target: { x: number; y: number; w: number; h: number };
  viewport: { w: number; h: number };
  scrollSize: { w: number; h: number };
  scroll: { x: number; y: number };
  /** 안쪽 상자의 화면 위치. 문서이면 (0, 0) */
  origin?: { x: number; y: number };
  dpr: number;
  maxSide?: number;
  maxArea?: number;
}

export interface StitchPiece {
  scrollX: number;
  scrollY: number;
  /** 캡처 대상 안에서의 위치와 크기 (CSS px) */
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

export interface StitchPlan {
  columns: number;
  total: number;
  piece: (index: number) => StitchPiece;
  /** 캔버스 한계 때문에 줄인 배율 (1이면 원본) */
  scale: number;
  width: number;
  height: number;
}

/** DOM 좌표와 DPR의 단정도 오차로 229.5가 229.499996이 되는 경우를 포함해 픽셀 경계를 맞춘다. */
export function deviceEdge(css: number, dpr: number): number {
  return Math.round(Math.fround(css * dpr));
}

/** 한쪽 변만 길어도 축소된 캔버스에는 짧은 변이 최소 1px 남는다. */
function scaledEdge(px: number, scale: number): number {
  return px === 0 ? 0 : Math.max(1, Math.floor(px * scale));
}

/** 한 축을 정수 픽셀로 나눈다. 145 CSS px × 1.25에서 182px을 복사하면 테두리가 섞일 수 있다. */
function planAxis(
  start: number,
  size: number,
  view: number,
  extent: number,
  current: number,
  origin: number,
  dpr: number,
) {
  const from = Math.max(0, start);
  const to = Math.min(extent, start + size);
  const first = deviceEdge(origin + from, dpr);
  const pixels = Math.max(0, deviceEdge(origin + to, dpr) - first);
  const visible = from >= current && to <= current + view;
  const step = visible ? Math.max(1, pixels) : Math.max(1, Math.floor(Math.fround(view * dpr)));
  const base = deviceEdge(origin, dpr);
  const maxScroll = Math.max(0, deviceEdge(origin + extent, dpr) - base - step);
  return {
    pixels,
    count: Math.ceil(pixels / step),
    at(index: number) {
      const offset = index * step;
      return {
        scroll: visible ? current : Math.min(first - base + offset, maxScroll) / dpr,
        offset: offset / dpr,
        size: Math.min(step, pixels - offset) / dpr,
      };
    },
  };
}

export function planStitch(input: StitchInput): StitchPlan {
  const { target, viewport, scrollSize, scroll, dpr, origin = { x: 0, y: 0 } } = input;
  const x = planAxis(target.x, target.w, viewport.w, scrollSize.w, scroll.x, origin.x, dpr);
  const y = planAxis(target.y, target.h, viewport.h, scrollSize.h, scroll.y, origin.y, dpr);
  const scale = Math.min(
    1,
    (input.maxSide ?? CANVAS_MAX_SIDE) / Math.max(x.pixels, 1),
    (input.maxSide ?? CANVAS_MAX_SIDE) / Math.max(y.pixels, 1),
    Math.sqrt((input.maxArea ?? CANVAS_MAX_AREA) / Math.max(x.pixels * y.pixels, 1)),
  );
  return {
    columns: x.count,
    total: x.count * y.count,
    // 큰 표도 가로×세로 개수만큼 객체를 미리 만들지 않는다.
    piece(index) {
      const row = Math.floor(index / x.count);
      const column = index % x.count;
      // 다음 줄은 반대 방향으로 이동해 같은 열을 유지한 채 세로로만 스크롤한다.
      const col = x.at(row % 2 ? x.count - 1 - column : column);
      const line = y.at(row);
      return {
        scrollX: col.scroll,
        scrollY: line.scroll,
        offsetX: col.offset,
        offsetY: line.offset,
        width: col.size,
        height: line.size,
      };
    },
    scale,
    width: scaledEdge(x.pixels, scale),
    height: scaledEdge(y.pixels, scale),
  };
}

/** 양쪽 이웃과 같은 경계를 공유한다. 요청 위치와 달리 끝에 걸린 스크롤은 실제 값으로 자른다. */
export function pieceRects(
  piece: StitchPiece,
  position: Omit<ScrollPosition, 'timedOut'>,
  target: { x: number; y: number },
  dpr: number,
  scale: number,
) {
  const left = deviceEdge(piece.offsetX, dpr);
  const top = deviceEdge(piece.offsetY, dpr);
  const right = deviceEdge(piece.offsetX + piece.width, dpr);
  const bottom = deviceEdge(piece.offsetY + piece.height, dpr);
  const sx =
    deviceEdge(position.originX + Math.max(0, target.x), dpr) +
    left -
    deviceEdge(position.scrollX, dpr);
  const sy =
    deviceEdge(position.originY + Math.max(0, target.y), dpr) +
    top -
    deviceEdge(position.scrollY, dpr);
  const dx = scaledEdge(left, scale);
  const dy = scaledEdge(top, scale);
  return {
    sx,
    sy,
    sw: right - left,
    sh: bottom - top,
    dx,
    dy,
    dw: scaledEdge(right, scale) - dx,
    dh: scaledEdge(bottom, scale) - dy,
  };
}
