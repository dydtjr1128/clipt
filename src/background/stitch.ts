import { CliptError } from '@/core/errors';
import type { Job } from '@/core/job';
import type { AreaCapture, PageProbe } from '@/core/page';
import type { Settings } from '@/core/settings';
import { pieceRects, planStitch, type StitchPlan } from '@/core/stitch-plan';
import { sendToTab } from '@/shared/messages';
import { captureShot } from './capture-service';
import { getJob, patchJob } from './jobs';

/**
 * 문서나 표를 가로·세로로 스크롤하며 찍어 한 장으로 잇는다 (docs/architecture.md 8.1절).
 * 앱형 페이지는 문서 대신 안쪽 스크롤 영역을 스크롤한다.
 * 서비스 워커의 OffscreenCanvas에서 그리며, 결과는 항상 PNG/JPEG Blob이다.
 * 끝나거나 실패·취소되면 페이지 상태를 복원한다.
 */
export interface StitchTarget {
  /** 전체 페이지는 문서 기준, 선택 대상의 x는 뷰포트 기준 (CSS px) */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StitchResult {
  blob: Blob;
  width: number;
  height: number;
  /** 캔버스 한계로 줄인 배율. 1이면 원본 */
  scale: number;
  /** 문서 대신 스크롤 영역을 스크롤해 찍었는지 */
  scrolledArea: boolean;
  /** 로딩이 끝나기 전에 대기 한도에 도달한 조각이 있는지 */
  timedOut: boolean;
}

export interface StitchOptions {
  /**
   * 몇 번째 조각부터 fixed·sticky 요소를 숨길지. 전체 페이지·영역은 1(첫 화면에는 헤더를 남김),
   * 요소는 0(고정 헤더가 요소 위를 덮지 않게). null이면 숨기지 않는다
   */
  hideFixedFrom?: number | null;
  /**
   * 문서 대신 스크롤할 영역. main은 전체 페이지의 가장 큰 안쪽 스크롤 영역, target은 선택한 요소를 가린
   * 스크롤 영역이며 대상 범위는 콘텐츠가 영역 기준으로 다시 잰다. 영역을 쓸 수 없으면 문서 기준 target으로 찍는다
   */
  area?: 'main' | 'target';
}

async function decode(dataUrl: string): Promise<ImageBitmap> {
  return createImageBitmap(await (await fetch(dataUrl)).blob());
}

/** 사용자가 도중에 취소하면 작업이 사라진다 */
async function assertActive(jobId: string): Promise<void> {
  if ((await getJob())?.id !== jobId) throw new CliptError('NO_JOB', 'cancelled');
}

function createCanvas(plan: StitchPlan): {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
} {
  const canvas = new OffscreenCanvas(plan.width, plan.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new CliptError('CANVAS_TOO_LARGE');
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

async function drawPieces(
  job: Job,
  page: PageProbe,
  target: StitchTarget,
  settings: Settings,
  options: StitchOptions,
): Promise<{
  canvas: OffscreenCanvas;
  plan: StitchPlan;
  area: AreaCapture | null;
  timedOut: boolean;
}> {
  const hideFixedFrom = settings.fullpage.hideFixed ? (options.hideFixedFrom ?? 1) : null;
  // 영역은 먼저 준비해야(화면 안으로 옮기고 다시 잼) 계획할 수 있다. 문서는 계획한 조각 수로 스크롤바를 정한다
  const area = options.area
    ? await sendToTab(job.tabId, 'page:prepare', { hideScrollbar: false, area: options.area })
    : null;
  const rect =
    area?.target ?? (job.mode === 'fullpage' ? target : { ...target, x: target.x + page.scroll.x });
  const plan = planStitch(
    area
      ? {
          target: rect,
          viewport: area.box,
          scrollSize: { w: area.scrollWidth, h: area.scrollHeight },
          scroll: { x: area.scrollLeft, y: area.scrollTop },
          origin: area.box,
          dpr: page.dpr,
        }
      : {
          target: rect,
          viewport: page.documentView ?? page.viewport,
          scrollSize: page.scrollSize,
          scroll: page.scroll,
          dpr: page.dpr,
        },
  );
  if (!plan.total) throw new CliptError('CAPTURE_FAILED', 'empty capture area');
  const { canvas, ctx } = createCanvas(plan);
  const multi = plan.total > 1;
  if (!area)
    await sendToTab(job.tabId, 'page:prepare', { hideScrollbar: multi && !page.documentView });
  const wide =
    plan.columns > 1 ||
    (area ? area.scrollWidth > area.box.w : !!page.documentView && job.mode === 'element');
  // 표의 오른쪽 열과 바닥글은 첫 조각도 가린다. 일반 문서·드래그 영역은 첫 화면을 유지한다.
  const unpinFrom = wide || area || job.mode === 'element' ? 0 : 1;
  // 두 번째 조각부터는 대상 안의 fixed 요소도 숨긴다.
  const hideAllFrom =
    (area || job.mode === 'element') && hideFixedFrom !== null ? Math.max(hideFixedFrom, 1) : null;
  let timedOut = false;

  for (let index = 0; index < plan.total; index++) {
    const piece = plan.piece(index);
    await assertActive(job.id);
    if (multi) {
      await patchJob(job.id, { progress: { done: index, total: plan.total } });
    }
    // 고정 헤더 등이 반복해서(요소 캡처면 요소 위에) 찍히지 않도록 숨긴다
    const hideNow = index === hideFixedFrom || index === hideAllFrom;
    if (hideNow) {
      await sendToTab(job.tabId, 'page:hideFixed', {
        keepDescendants: hideAllFrom === null || index < hideAllFrom,
      });
    }
    // 스크롤하거나 스타일을 바꿨으면 렌더가 안정될 때까지 기다린다. 조각이 하나여도 계획한 위치가 지금과 다르면
    // (영역을 그린 뒤 화면 밖으로 스크롤) 스크롤해야 한다. 스크롤 영역은 준비하며 창을 옮겼을 수 있어 항상 기다린다.
    // 자를 위치는 응답받은 실제 위치로 계산한다
    const position =
      area || multi || hideNow || piece.scrollY !== page.scroll.y || piece.scrollX !== page.scroll.x
        ? await sendToTab(job.tabId, 'page:scrollTo', {
            x: piece.scrollX,
            y: piece.scrollY,
            left: Math.max(0, rect.x) + piece.offsetX,
            top: Math.max(0, rect.y) + piece.offsetY,
            width: piece.width,
            ...(hideFixedFrom !== null && (multi || wide) && index >= unpinFrom
              ? { unpin: wide ? 'both' : 'vertical' }
              : {}),
            height: piece.height,
            lazyWaitMs: settings.fullpage.lazyWaitMs,
          })
        : {
            scrollX: page.scroll.x,
            scrollY: page.scroll.y,
            originX: 0,
            originY: 0,
            timedOut: false,
          };
    timedOut ||= position.timedOut;
    await assertActive(job.id);
    const bitmap = await decode(await captureShot(job, { format: 'png' }));
    try {
      const r = pieceRects(piece, position, rect, page.dpr, plan.scale);
      ctx.drawImage(bitmap, r.sx, r.sy, r.sw, r.sh, r.dx, r.dy, r.dw, r.dh);
    } finally {
      bitmap.close();
    }
  }
  if (multi) {
    await patchJob(job.id, { progress: { done: plan.total, total: plan.total } });
  }
  return { canvas, plan, area, timedOut };
}

export async function stitchCapture(
  job: Job,
  page: PageProbe,
  target: StitchTarget,
  settings: Settings,
  options: StitchOptions = {},
): Promise<StitchResult> {
  let drawn: Awaited<ReturnType<typeof drawPieces>>;
  try {
    drawn = await drawPieces(job, page, target, settings, options);
  } finally {
    await sendToTab(job.tabId, 'page:restore', null).catch(() => undefined);
  }

  const { canvas, plan, area } = drawn;
  const type = settings.image.format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const blob = await canvas.convertToBlob(
    type === 'image/jpeg' ? { type, quality: settings.image.jpegQuality } : { type },
  );
  return {
    blob,
    width: plan.width,
    height: plan.height,
    scale: plan.scale,
    scrolledArea: area !== null,
    timedOut: drawn.timedOut,
  };
}
