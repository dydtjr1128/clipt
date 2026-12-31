import { browser, type Browser } from 'wxt/browser';
import { CliptError } from '@/core/errors';
import type { Job } from '@/core/job';

/**
 * captureVisibleTab 래퍼. Chrome은 초당 2회를 넘으면 오류를 내므로
 * 호출을 한 줄로 세우고 최소 간격을 둔다(전체 페이지 스티칭에서 연속 호출).
 */
export const MIN_INTERVAL_MS = 550;

export interface ShotOptions {
  format: 'png' | 'jpeg';
  /** 0~1. JPEG에만 적용 */
  quality?: number;
}

let queue: Promise<unknown> = Promise.resolve();
let lastShotAt = -Infinity;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Target = Pick<Job, 'windowId' | 'tabId'>;

/** captureVisibleTab은 창 안의 활성 탭만 찍는다. 대상이 원래 창에 남아 있는지도 확인한다. */
export async function activeTargetTab(target: Target): Promise<Browser.tabs.Tab> {
  const tab = await browser.tabs.get(target.tabId).catch(() => null);
  if (!tab) throw new CliptError('TAB_CLOSED');
  if (!tab.active || tab.windowId !== target.windowId) {
    throw new CliptError('CAPTURE_FAILED', 'target tab is not active in its original window');
  }
  return tab;
}

async function takeShot(target: Target, options: ShotOptions): Promise<string> {
  // API 호출 중 잠깐 다른 탭으로 갔다가 돌아와도 해당 이미지는 버린다.
  let changed = false;
  const activated = ({ tabId, windowId }: Target) => {
    if (windowId === target.windowId && tabId !== target.tabId) changed = true;
  };
  const detached = (tabId: number) => {
    if (tabId === target.tabId) changed = true;
  };
  const check = async () => {
    await activeTargetTab(target);
    if (changed) throw new CliptError('CAPTURE_FAILED', 'capture tab changed');
  };
  browser.tabs.onActivated.addListener(activated);
  browser.tabs.onDetached.addListener(detached);
  try {
    await check();
    let data: string;
    try {
      data = await browser.tabs.captureVisibleTab(target.windowId, {
        format: options.format,
        ...(options.format === 'jpeg' && options.quality !== undefined
          ? { quality: Math.round(options.quality * 100) }
          : {}),
      });
    } catch (error) {
      throw new CliptError(
        'CAPTURE_FAILED',
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      lastShotAt = Date.now();
    }
    await check();
    return data;
  } finally {
    browser.tabs.onActivated.removeListener(activated);
    browser.tabs.onDetached.removeListener(detached);
  }
}

/** 큐에서 기다리는 동안에도 활성 탭이 바뀔 수 있으므로 대기 뒤에 대상을 확인한다. */
export function captureShot(target: Target, options: ShotOptions): Promise<string> {
  const run = queue.then(async () => {
    const wait = lastShotAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    return takeShot(target, options);
  });
  queue = run.catch(() => undefined);
  return run;
}

/** 테스트용: 호출 간격 기록 초기화 */
export function resetCaptureQueue(): void {
  queue = Promise.resolve();
  lastShotAt = -Infinity;
}
