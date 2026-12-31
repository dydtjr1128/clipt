import { browser, type Browser } from 'wxt/browser';
import { CliptError, toErrorPayload, type ErrorPayload } from '@/core/errors';
import type { Job, Mode } from '@/core/job';
import type { TabAccess } from '@/core/restricted';
import type { AreaCapture, PageProbe, ScrollPosition, ScrollRequest } from '@/core/page';
import type { RecordFormat } from '@/core/media-profile';
import type { NormalizedRect } from '@/core/crop';
import type { Settings } from '@/core/settings';

/** 선택 UI 종류 */
export type SelectKind = 'region' | 'element';

/** 사용자가 확정한 캡처 대상. x는 뷰포트 기준, y는 문서 기준 CSS px */
export interface SelectionTarget {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 컨텍스트 간 메시지 프로토콜 (docs/architecture.md 6절).
 * 수신 컨텍스트별로 메시지 이름 → (payload) => 응답 시그니처를 정의한다.
 * 새 메시지는 여기에만 추가하고, 보낼 때는 send*, 받을 때는 listen을 사용한다.
 */
export interface Protocol {
  background: {
    /** 작업 시작. tabId를 생략하면 마지막으로 포커스된 창의 활성 탭 */
    'job:start': (payload: { mode: Mode; tabId?: number }) => Job;
    /** 진행 중인 작업 취소. jobId를 주면 해당 작업일 때만 취소 */
    'job:cancel': (payload: { jobId?: string }) => null;
    /** 녹화 중지. 녹화 결과 저장은 녹화 파이프라인(#11)에서 연결하며 지금은 작업만 끝낸다 */
    'job:stop': (payload: { jobId?: string }) => null;
    'job:get': (payload: null) => Job | null;
    /** 녹화 일시정지·재개 */
    'job:pause': (payload: { jobId?: string }) => null;
    'job:resume': (payload: { jobId?: string }) => null;
    /** 오프스크린: 탭이 닫히는 등으로 녹화 스트림이 끝나 그때까지 저장함 */
    'rec:ended': (payload: {
      jobId: string;
      resultId: string | null;
      /** 저장하지 못하고 끝났을 때의 사유 */
      error?: ErrorPayload;
    }) => null;
    /** 탭에서 캡처·녹화를 시작할 수 있는지 확인 (팝업 메뉴 활성화 판단) */
    'tab:status': (payload: { tabId: number }) => TabAccess;
    /** 콘텐츠 선택 UI에서 사용자가 범위를 확정함. 오버레이는 이미 제거된 상태 */
    'select:done': (payload: {
      jobId: string;
      target: SelectionTarget;
      page: PageProbe;
      selector?: string;
      /** 요소 녹화: 요소 따라가기를 켰는지 */
      follow?: boolean;
      /** 결과에 알릴 주의 사항 (예: clipped) */
      warnings?: string[];
    }) => null;
    /** 사용자가 선택 UI에서 Esc·취소를 누름 */
    'select:cancelled': (payload: { jobId: string }) => null;
    /** 영역·요소 녹화 중 대상 페이지 뷰포트 크기가 바뀜 */
    /** 영역·요소 녹화 대상 뷰포트 크기 변경. 그 작업을 계속 감시해야 하면 true(끝난 작업이면 false) */
    'page:resized': (payload: { jobId: string }) => boolean;
  };
  offscreen: {
    'offscreen:ping': (payload: null) => 'pong';
    /** 녹화 시작. 실제 쓰인 mimeType·해상도·오디오 트랙 수를 돌려준다 */
    'rec:start': (payload: {
      jobId: string;
      mode: Mode;
      streamId: string;
      audio: Settings['record']['audio'];
      format: RecordFormat;
      fps: Settings['record']['fps'];
      bitrate: Settings['record']['bitrate'];
      size: { width: number; height: number };
      crop?: NormalizedRect;
      /** 요소 추적: 시작 시점 요소 위치(자르지 않은 뷰포트 비율) */
      track?: NormalizedRect;
      warnings?: string[];
      /** 최대 녹화 길이(ms). 넘으면 자동으로 끝낸다 */
      maxMs?: number;
    }) => {
      mime: string;
      fallbackFrom?: RecordFormat;
      width: number;
      height: number;
      audioTracks: number;
      frameRate: number;
      warnings: string[];
    };
    /** 요소 추적: 콘텐츠 스크립트가 달라진 요소 위치를 바로 보낸다 */
    'rec:track': (payload: { jobId: string; rect: NormalizedRect }) => null;
    'rec:pause': (payload: null) => null;
    'rec:resume': (payload: null) => null;
    /** 녹화 종료·결과 저장 */
    /** 녹화 종료·결과 저장. jobId가 같으면 이미 진행 중인 저장(자동 종료)의 결과를 돌려준다 */
    'rec:stop': (payload: { warning?: string; jobId?: string } | null) => { resultId: string };
    /** 진행 중이거나 끝난 마지막 저장의 결과. 저장 중 재기동한 서비스 워커가 이어 받는다 */
    'rec:result': (payload: { jobId: string }) => { resultId: string };
    /** 녹화 버림(취소) */
    'rec:discard': (payload: null) => null;
    'rec:status': (payload: null) => {
      jobId: string;
      state: 'recording' | 'paused';
      chunks: number;
      frames?: { in: number; out: number };
    } | null;
    /** 결과 Blob의 object URL (서비스 워커 다운로드용) */
    'result:objectUrl': (payload: { resultId: string }) => string;
  };
  content: {
    /** 주입 여부 확인. 응답이 없으면 아직 주입되지 않은 것 */
    'content:ping': (payload: null) => 'pong';
    /** 선택 UI 시작. 결과는 select:done·select:cancelled로 따로 알린다 */
    'select:start': (payload: { jobId: string; kind: SelectKind; forRecording: boolean }) => null;
    /** 팝업 취소 등으로 선택 UI를 닫는다 */
    'select:cancel': (payload: null) => null;
    /** 녹화 전 카운트다운. true면 완료, false면 사용자가 Esc로 취소 */
    'countdown:start': (payload: { seconds: number; mode: Mode }) => boolean;
    'countdown:cancel': (payload: null) => null;
    /** 녹화 중 표시(설정 옵션) */
    'indicator:show': (payload: {
      kind: 'border' | 'widget';
      jobId: string;
      crop?: NormalizedRect;
      state: { startedAt: number; pausedAt?: number; pausedTotal?: number };
    }) => null;
    'indicator:state': (payload: {
      startedAt: number;
      pausedAt?: number;
      pausedTotal?: number;
    }) => null;
    'indicator:hide': (payload: null) => null;
    /** 요소 추적 시작. 지금 요소 위치를 돌려준다. 기억한 요소가 없으면 null */
    'track:start': (payload: { jobId: string }) => NormalizedRect | null;
    'track:stop': (payload: null) => null;
    /** 전체 페이지 캡처 전 측정: 뷰포트·스크롤·DPR, 문서 대신 스크롤할 안쪽 영역 */
    'page:probe': (payload: null) => PageProbe;
    /**
     * 캡처 전 준비: 스크롤 위치 기억, 부드러운 스크롤·스크롤바 끄기. area면 그 스크롤 영역을 화면 안에 두고
     * 영역 상태와 영역 내용 기준 대상을 돌려준다(main: 가장 큰 안쪽 영역, target: 선택한 요소를 가린 영역).
     * 영역을 쓸 수 없으면 null이고 문서를 스크롤한다
     */
    'page:prepare': (payload: {
      hideScrollbar: boolean;
      area?: 'main' | 'target';
    }) => AreaCapture | null;
    /** fixed·sticky 요소 숨김. keepDescendants가 false면 캡처 대상 안의 요소도 숨긴다. 숨긴 요소 수 */
    'page:hideFixed': (payload: { keepDescendants: boolean } | null) => number;
    /** 문서(준비한 스크롤 영역이 있으면 그 영역)를 스크롤하고 렌더 안정까지 기다려 실제 위치 반환 */
    'page:scrollTo': (payload: ScrollRequest) => ScrollPosition;
    /** 캡처 후·취소 시 원상 복구 */
    'page:restore': (payload: null) => null;
  };
}

export type Target = keyof Protocol;
type Handlers<T extends Target> = Protocol[T];
export type MessageType<T extends Target> = Extract<keyof Handlers<T>, string>;
export type Payload<T extends Target, K extends MessageType<T>> = Handlers<T>[K] extends (
  payload: infer P,
) => unknown
  ? P
  : never;
export type Reply<T extends Target, K extends MessageType<T>> = Handlers<T>[K] extends (
  ...args: never[]
) => infer R
  ? R
  : never;

/** 전송 봉투. 다른 확장·페이지 메시지와 구분하기 위해 표식을 둔다 */
export interface Envelope<T extends Target = Target> {
  __clipt: 1;
  target: T;
  type: string;
  payload: unknown;
}

export type Response<R = unknown> = { ok: true; data: R } | { ok: false; error: ErrorPayload };

export function isEnvelope(message: unknown): message is Envelope {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as Envelope).__clipt === 1 &&
    typeof (message as Envelope).target === 'string' &&
    typeof (message as Envelope).type === 'string'
  );
}

function unwrap<R>(response: Response<R> | undefined, type: string): R {
  if (!response) throw new CliptError('NO_HANDLER', `No handler responded to ${type}`);
  if (!response.ok) throw new CliptError(response.error.code, response.error.message);
  return response.data;
}

function envelope<T extends Target>(target: T, type: string, payload: unknown): Envelope<T> {
  return { __clipt: 1, target, type, payload };
}

/** 서비스 워커 또는 오프스크린 문서로 보낸다 */
export async function send<T extends Exclude<Target, 'content'>, K extends MessageType<T>>(
  target: T,
  type: K,
  payload: Payload<T, K>,
): Promise<Reply<T, K>> {
  const response = (await browser.runtime.sendMessage(envelope(target, type, payload))) as
    Response<Reply<T, K>> | undefined;
  return unwrap(response, type);
}

/** 특정 탭의 콘텐츠 스크립트로 보낸다 */
export async function sendToTab<K extends MessageType<'content'>>(
  tabId: number,
  type: K,
  payload: Payload<'content', K>,
): Promise<Reply<'content', K>> {
  const response = (await browser.tabs.sendMessage(tabId, envelope('content', type, payload))) as
    Response<Reply<'content', K>> | undefined;
  return unwrap(response, type);
}

export type Sender = Browser.runtime.MessageSender;

export type HandlerMap<T extends Target> = {
  [K in MessageType<T>]?: (
    payload: Payload<T, K>,
    sender: Sender,
  ) => Reply<T, K> | Promise<Reply<T, K>>;
};

/**
 * 이 컨텍스트가 target으로 지정된 메시지를 처리하도록 등록한다.
 * 다른 target의 메시지에는 응답하지 않아 올바른 수신자가 답할 수 있게 한다.
 * 반환값은 등록 해제 함수.
 */
export function listen<T extends Target>(target: T, handlers: HandlerMap<T>): () => void {
  const listener = (
    message: unknown,
    sender: Sender,
    sendResponse: (response: Response) => void,
  ): boolean => {
    if (!isEnvelope(message) || message.target !== target) return false;
    // 프로토타입 속성(toString 등)이 핸들러로 잡히지 않도록 자기 속성만 본다
    const handler = (
      Object.hasOwn(handlers, message.type) ? handlers[message.type as MessageType<T>] : undefined
    ) as ((payload: unknown, sender: Sender) => unknown) | undefined;
    if (!handler) {
      sendResponse({
        ok: false,
        error: { code: 'NO_HANDLER', message: `${target} has no handler for ${message.type}` },
      });
      return false;
    }
    Promise.resolve()
      .then(() => handler(message.payload, sender))
      .then(
        (data) => sendResponse({ ok: true, data: data ?? null }),
        (error: unknown) => sendResponse({ ok: false, error: toErrorPayload(error) }),
      );
    return true; // 비동기 응답
  };
  browser.runtime.onMessage.addListener(listener);
  return () => browser.runtime.onMessage.removeListener(listener);
}
