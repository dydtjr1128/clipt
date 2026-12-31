import { restore, scrollToPiece } from '@/content/page';

afterEach(() => vi.unstubAllGlobals());

it.each(['hidden', 'restore'])('프레임이 멈춰도 렌더 대기를 중단한다 (%s)', async (reason) => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  const scroll = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', { scrollTo: scroll });
  vi.stubGlobal('scrollX', 0);
  vi.stubGlobal('scrollY', 0);
  // 백그라운드 탭처럼 다음 화면 갱신 콜백을 실행하지 않는다.
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', cancel);

  const pending = scrollToPiece({
    x: 0,
    left: 0,
    width: 300,
    y: 100,
    top: 100,
    height: 200,
    lazyWaitMs: 300,
  });
  if (reason === 'hidden') {
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
  } else restore();
  await expect(pending).rejects.toMatchObject({
    code: reason === 'hidden' ? 'CAPTURE_FAILED' : 'NO_JOB',
  });
  expect(cancel).toHaveBeenCalledWith(1);
  expect(scroll).toHaveBeenCalledTimes(1);
});
