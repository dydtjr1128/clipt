import { pieceRects, planStitch, type StitchInput, type StitchPlan } from '@/core/stitch-plan';

const base: StitchInput = {
  target: { x: 0, y: 0, w: 1000, h: 3000 },
  viewport: { w: 1000, h: 800 },
  scrollSize: { w: 1000, h: 3000 },
  scroll: { x: 0, y: 0 },
  dpr: 1,
};

function pieces(plan: StitchPlan) {
  return Array.from({ length: plan.total }, (_, i) => plan.piece(i));
}
const origin = { originX: 0, originY: 0 };
describe('planStitch', () => {
  it('문서 전체를 뷰포트 높이 단위로 나누고 마지막 조각은 남은 만큼만 붙인다', () => {
    const plan = planStitch(base);
    expect(
      pieces(plan).map(({ scrollY, offsetY, height }) => ({ scrollY, offsetY, height })),
    ).toEqual([
      { scrollY: 0, offsetY: 0, height: 800 },
      { scrollY: 800, offsetY: 800, height: 800 },
      { scrollY: 1600, offsetY: 1600, height: 800 },
      // 최대 스크롤 2200에서 2400~3000 구간만 사용
      { scrollY: 2200, offsetY: 2400, height: 600 },
    ]);
    expect(plan).toMatchObject({ scale: 1, width: 1000, height: 3000 });
  });

  it('조각 높이의 합이 대상 높이와 같고 겹치지 않는다', () => {
    for (const h of [1, 799, 800, 801, 2999, 12345]) {
      const plan = planStitch({
        ...base,
        target: { ...base.target, h },
        scrollSize: { w: 1000, h },
      });
      const total = pieces(plan).reduce((sum, p) => sum + p.height, 0);
      expect(total).toBe(h);
      pieces(plan).forEach((p, i) => {
        if (i > 0)
          expect(p.offsetY).toBe(pieces(plan)[i - 1]!.offsetY + pieces(plan)[i - 1]!.height);
        // 조각은 해당 스크롤 위치의 화면 안에 있어야 한다
        expect(p.offsetY - p.scrollY).toBeGreaterThanOrEqual(0);
        expect(p.offsetY + p.height - p.scrollY).toBeLessThanOrEqual(800);
      });
    }
  });

  it('대상이 이미 화면 안에 있으면 스크롤하지 않고 한 번에 찍는다', () => {
    const plan = planStitch({
      ...base,
      target: { x: 100, y: 1200, w: 300, h: 200 },
      scroll: { x: 0, y: 1000 },
    });
    expect(
      pieces(plan).map(({ scrollY, offsetY, height }) => ({ scrollY, offsetY, height })),
    ).toEqual([{ scrollY: 1000, offsetY: 0, height: 200 }]);
    expect(plan).toMatchObject({ width: 300, height: 200 });
  });

  it('문서 중간의 큰 요소는 요소 위치부터 스크롤한다', () => {
    const plan = planStitch({ ...base, target: { x: 0, y: 500, w: 1000, h: 1500 } });
    expect(
      pieces(plan).map(({ scrollY, offsetY, height }) => ({ scrollY, offsetY, height })),
    ).toEqual([
      { scrollY: 500, offsetY: 0, height: 800 },
      { scrollY: 1300, offsetY: 800, height: 700 },
    ]);
  });

  it('너비와 높이의 끝에서 스크롤 위치가 막혀도 마지막 열과 행의 남은 부분만 붙인다', () => {
    const target = { x: 0, y: 0, w: 640, h: 384 };
    const plan = planStitch({ ...base, target, scrollSize: target, viewport: { w: 273, h: 147 } });
    expect(plan.total).toBe(9);
    const tail = plan.piece(8);
    expect([tail.scrollX, tail.scrollY]).toEqual([367, 237]);
    expect(pieceRects(tail, { ...tail, originX: 103, originY: 103 }, target, 1, 1)).toEqual({
      sx: 282,
      sy: 160,
      sw: 94,
      sh: 90,
      dx: 546,
      dy: 294,
      dw: 94,
      dh: 90,
    });
  });

  it('시작점이 안쪽인 표도 소수 배율과 축소 후 출력의 네 변까지 한 번씩만 채운다', () => {
    const target = { x: 14.5, y: 17.5, w: 761, h: 611 };
    const frame = { x: 101.5, y: 152.5 };
    for (const dpr of [0.9, 1.25, 1.5, 1.75]) {
      const plan = planStitch({
        ...base,
        target,
        viewport: { w: 249, h: 143 },
        origin: frame,
        dpr,
        maxSide: 512,
      });
      const pixels = new Uint8Array(plan.width * plan.height);
      for (const piece of pieces(plan)) {
        const r = pieceRects(
          piece,
          { ...piece, originX: frame.x, originY: frame.y },
          target,
          dpr,
          plan.scale,
        );
        expect(r.sx).toBeGreaterThanOrEqual(Math.round(frame.x * dpr));
        expect(r.sx + r.sw).toBeLessThanOrEqual(Math.round((frame.x + 249) * dpr));
        expect(r.dx + r.dw).toBeLessThanOrEqual(plan.width);
        expect(r.dy + r.dh).toBeLessThanOrEqual(plan.height);
        for (let y = r.dy; y < r.dy + r.dh; y++)
          for (let x = r.dx; x < r.dx + r.dw; x++) {
            const i = y * plan.width + x;
            pixels[i] = pixels[i]! + 1;
          }
      }
      expect(pixels.every((n) => n === 1)).toBe(true);
    }
  });

  it('캔버스 한계를 넘으면 배율을 줄이고 결과 크기가 한계 안에 들어온다', () => {
    const plan = planStitch({
      ...base,
      target: { x: 0, y: 0, w: 1000, h: 20000 },
      scrollSize: { w: 1000, h: 20000 },
      dpr: 2,
    });
    expect(plan.scale).toBeLessThan(1);
    expect(plan.height).toBeLessThanOrEqual(32767);
    expect(plan.width * plan.height).toBeLessThanOrEqual(16384 * 16384);
  });
});

describe('pieceRects', () => {
  it('유난히 긴 행이나 열을 축소해도 짧은 변의 한 픽셀은 채운다', () => {
    for (const [w, h] of [
      [80000, 2],
      [2, 80000],
    ] as const) {
      const target = { x: 0, y: 0, w, h };
      const plan = planStitch({ ...base, target, scrollSize: target });
      const filled = pieces(plan).reduce((sum, piece) => {
        const r = pieceRects(piece, { ...piece, ...origin }, target, 1, plan.scale);
        return sum + r.dw * r.dh;
      }, 0);
      expect(filled).toBe(plan.width * plan.height);
    }
  });

  it('소수 배율의 스크롤 위치가 물리 픽셀 단위로 맞춰져도 원본을 늘리거나 줄이지 않는다', () => {
    for (const dpr of [0.9, 1.25, 1.5, 1.75]) {
      const target = { x: 0, y: 0, w: 419, h: 1536 };
      const viewport = { w: 419, h: 145 };
      const plan = planStitch({
        ...base,
        target,
        viewport,
        scrollSize: { w: 1000, h: target.h },
        origin: { x: 7.5, y: 60.5 },
        dpr,
      });
      let next = 0;
      for (const piece of pieces(plan)) {
        const scroll = Math.round(piece.scrollY * dpr);
        const r = pieceRects(
          piece,
          { ...piece, scrollY: scroll / dpr, originX: 7.5, originY: 60.5 },
          target,
          dpr,
          plan.scale,
        );
        const origin = Math.round(60.5 * dpr);
        expect(r.sy).toBeGreaterThanOrEqual(origin);
        expect(r.sy + r.sh).toBeLessThanOrEqual(Math.round((60.5 + viewport.h) * dpr));
        expect(r.sy - origin + scroll).toBe(next);
        expect([r.dy, r.dw, r.dh]).toEqual([next, plan.width, r.sh]);
        expect(r.sw).toBe(plan.width);
        next += r.sh;
      }
      expect(next).toBe(plan.height);
    }
  });

  it('안쪽 요소의 첫 행과 스크롤 끝을 물리 픽셀에 맞춘다', () => {
    const dpr = 1.25;
    const target = { x: 0, y: 101, w: 400, h: 640 };
    const plan = planStitch({
      ...base,
      target,
      viewport: { w: 400, h: 144 },
      origin: { x: 0, y: 181 },
      dpr,
    });
    // 181 CSS px에서 시작하는 상자의 안쪽은 [226, 406). 요소가 시작하는 화면 좌표는 353px이다.
    const first = plan.piece(0);
    expect(pieceRects(first, { ...first, originX: 0, originY: 181 }, target, dpr, 1)).toMatchObject(
      {
        sy: 226,
        sh: 180,
      },
    );
    const full = { ...target, y: 0, h: 514 };
    const tail = planStitch({
      ...base,
      target: full,
      viewport: { w: 400, h: 145 },
      scrollSize: { w: 400, h: 514 },
      dpr,
    });
    const last = tail.piece(tail.total - 1);
    const r = pieceRects(last, { ...last, ...origin }, full, dpr, 1);
    expect(r.sy + r.sh).toBe(181);
    expect(r.dy + r.dh).toBe(643);
  });

  it('소수 배율에서 캔버스를 축소해도 모든 조각이 출력 경계를 채운다', () => {
    const target = { x: 122, y: 0, w: 419, h: 32170 };
    const plan = planStitch({
      ...base,
      target,
      viewport: { w: 419, h: 145 },
      scrollSize: { w: 1000, h: target.h },
      dpr: 1.25,
    });
    expect(plan.scale).toBeLessThan(1);
    let next = 0;
    for (const piece of pieces(plan)) {
      const rect = pieceRects(piece, { ...piece, ...origin }, target, 1.25, plan.scale);
      expect([rect.dy, rect.dw]).toEqual([next, plan.width]);
      next += rect.dh;
    }
    expect(next).toBe(plan.height);
  });

  it('이웃 조각의 대상 사각형이 소수 배율에서도 이어진다', () => {
    const dpr = 1.25;
    const target = { x: 10, y: 0, w: 500 };
    const plan = planStitch({ ...base, target: { ...target, h: 3000 }, dpr });
    let nextDy = 0;
    for (const piece of pieces(plan)) {
      const r = pieceRects(piece, { ...piece, ...origin }, target, dpr, plan.scale);
      expect(r.dy).toBe(nextDy);
      expect(r.sy).toBeGreaterThanOrEqual(0);
      expect(r.sy + r.sh).toBeLessThanOrEqual(Math.round(800 * dpr));
      nextDy = r.dy + r.dh;
    }
    expect(nextDy).toBe(plan.height);
  });

  it('스크롤 영역은 영역 안쪽 상자의 화면 위치만큼 내려 잘라도 조각이 이어진다', () => {
    const dpr = 1.25;
    const box = { y: 60.5, h: 645 };
    const target = { x: 200, y: 0, w: 785 };
    const plan = planStitch({
      target: { ...target, h: 3040 },
      viewport: { w: 785, h: box.h },
      scrollSize: { w: 1000, h: 3040 },
      scroll: { x: 0, y: 200 },
      dpr,
    });
    let nextDy = 0;
    for (const piece of pieces(plan)) {
      const r = pieceRects(
        piece,
        { ...piece, originX: 0, originY: box.y },
        target,
        dpr,
        plan.scale,
      );
      expect(r.dy).toBe(nextDy);
      // 영역 밖(머리글 등)은 자르지 않는다
      expect(r.sy).toBeGreaterThanOrEqual(Math.round(box.y * dpr));
      expect(r.sy + r.sh).toBeLessThanOrEqual(Math.round((box.y + box.h) * dpr));
      nextDy = r.dy + r.dh;
    }
    expect(nextDy).toBe(plan.height);
  });

  it('브라우저가 요청과 다른 위치로 스크롤해도 실제 위치 기준으로 자른다', () => {
    const piece = {
      scrollX: 500,
      offsetX: 500,
      width: 340,
      scrollY: 1000,
      offsetY: 1000,
      height: 800,
    };
    const r = pieceRects(piece, { scrollX: 466, scrollY: 990, ...origin }, { x: 0, y: 0 }, 1, 1);
    expect([r.sx, r.sy]).toEqual([34, 10]);
  });
});
