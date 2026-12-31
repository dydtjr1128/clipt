import { fakeBrowser } from 'wxt/testing/fake-browser';
import { captureShot, MIN_INTERVAL_MS, resetCaptureQueue } from '@/background/capture-service';
import { waitForPopupClosed } from '@/background/pipelines/visible';

describe('captureShot', () => {
  const target = { tabId: 42, windowId: 7 };
  const active = { id: target.tabId, windowId: target.windowId, active: true };
  beforeEach(() => {
    resetCaptureQueue();
    vi.useFakeTimers();
    vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue(active as never);
    // fake-browser에는 탭을 다른 창으로 떼는 이벤트 구현이 없다.
    vi.spyOn(fakeBrowser.tabs.onDetached, 'addListener').mockImplementation(() => undefined);
    vi.spyOn(fakeBrowser.tabs.onDetached, 'removeListener').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('연속 호출 사이에 최소 간격을 둔다', async () => {
    const times: number[] = [];
    vi.spyOn(fakeBrowser.tabs, 'captureVisibleTab').mockImplementation((async () => {
      times.push(Date.now());
      return 'data:image/png;base64,';
    }) as never);

    const shots = [1, 2, 3].map(() => captureShot(target, { format: 'png' }));
    await vi.runAllTimersAsync();
    await Promise.all(shots);

    expect(times).toHaveLength(3);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
  });

  it('JPEG 품질을 0~100으로 넘기고, PNG에는 품질을 넘기지 않는다', async () => {
    const spy = vi
      .spyOn(fakeBrowser.tabs, 'captureVisibleTab')
      .mockResolvedValue('data:,' as never);
    const jpeg = captureShot(target, { format: 'jpeg', quality: 0.92 });
    await vi.runAllTimersAsync();
    await jpeg;
    const png = captureShot(target, { format: 'png', quality: 0.92 });
    await vi.runAllTimersAsync();
    await png;
    expect(spy.mock.calls).toEqual([
      [7, { format: 'jpeg', quality: 92 }],
      [7, { format: 'png' }],
    ]);
  });

  it('API 오류는 CAPTURE_FAILED로 바꾸고 다음 호출은 계속된다', async () => {
    const spy = vi.spyOn(fakeBrowser.tabs, 'captureVisibleTab');
    spy.mockRejectedValueOnce(new Error('quota'));
    spy.mockResolvedValueOnce('data:,' as never);
    const first = captureShot(target, { format: 'png' });
    const firstResult = expect(first).rejects.toMatchObject({ code: 'CAPTURE_FAILED' });
    const second = captureShot(target, { format: 'png' });
    await vi.runAllTimersAsync();
    await firstResult;
    await expect(second).resolves.toBe('data:,');
  });

  it.each([{ active: false }, { windowId: 8 }])(
    '대기 중 대상 탭 상태가 바뀌면 촬영하지 않는다 %o',
    async (patch) => {
      const capture = vi
        .spyOn(fakeBrowser.tabs, 'captureVisibleTab')
        .mockResolvedValue('data:,' as never);
      await captureShot(target, { format: 'png' });
      const next = captureShot(target, { format: 'png' });
      const rejected = expect(next).rejects.toMatchObject({ code: 'CAPTURE_FAILED' });
      await vi.advanceTimersByTimeAsync(100);
      vi.mocked(fakeBrowser.tabs.get).mockResolvedValue({ ...active, ...patch } as never);
      await vi.runAllTimersAsync();
      await rejected;
      expect(capture).toHaveBeenCalledTimes(1);
    },
  );

  it('촬영 중 같은 창의 탭이 잠시 바뀌면 버리고, 다른 창의 전환은 허용한다', async () => {
    const listen = vi.spyOn(fakeBrowser.tabs.onActivated, 'addListener');
    const remove = vi.spyOn(fakeBrowser.tabs.onActivated, 'removeListener');
    let windowId = target.windowId;
    vi.spyOn(fakeBrowser.tabs, 'captureVisibleTab').mockImplementation((async () => {
      const handler = listen.mock.calls.at(-1)![0];
      handler({ tabId: 11, windowId });
      handler(target);
      return 'data:,';
    }) as never);
    await expect(captureShot(target, { format: 'png' })).rejects.toMatchObject({
      code: 'CAPTURE_FAILED',
    });
    windowId = 8;
    const next = captureShot(target, { format: 'png' });
    await vi.runAllTimersAsync();
    await expect(next).resolves.toBe('data:,');
    expect(remove.mock.calls).toEqual(listen.mock.calls);
  });

  it('촬영 중 탭을 다른 창으로 옮겼다가 되돌려도 이미지를 버리고 리스너를 제거한다', async () => {
    const detached = fakeBrowser.tabs.onDetached;
    vi.spyOn(fakeBrowser.tabs, 'captureVisibleTab').mockImplementation((async () => {
      const handler = vi.mocked(detached.addListener).mock.calls[0]![0];
      handler(target.tabId, { oldWindowId: target.windowId, oldPosition: 0 });
      return 'data:,';
    }) as never);
    await expect(captureShot(target, { format: 'png' })).rejects.toMatchObject({
      code: 'CAPTURE_FAILED',
    });
    expect(vi.mocked(detached.removeListener).mock.calls).toEqual(
      vi.mocked(detached.addListener).mock.calls,
    );
  });

  it('촬영 직후 대상이 사라지면 받은 화면도 버린다', async () => {
    vi.spyOn(fakeBrowser.tabs, 'captureVisibleTab').mockImplementation((async () => {
      vi.mocked(fakeBrowser.tabs.get).mockRejectedValue(new Error('closed'));
      return 'data:,';
    }) as never);
    await expect(captureShot(target, { format: 'png' })).rejects.toMatchObject({
      code: 'TAB_CLOSED',
    });
  });
});

describe('waitForPopupClosed', () => {
  it('팝업 컨텍스트가 사라질 때까지 기다린다', async () => {
    let open = 3;
    const spy = vi
      .spyOn(fakeBrowser.runtime, 'getContexts')
      .mockImplementation(async () => (open-- > 0 ? ([{}] as never) : []));
    await waitForPopupClosed(2000);
    expect(spy).toHaveBeenCalledTimes(4);
  });

  it('팝업이 닫히지 않아도 제한 시간 뒤에는 진행한다', async () => {
    vi.spyOn(fakeBrowser.runtime, 'getContexts').mockResolvedValue([{}] as never);
    const started = Date.now();
    await waitForPopupClosed(150);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
