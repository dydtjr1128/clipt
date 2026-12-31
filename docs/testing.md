# 테스트·검증 전략

## 세 겹의 검증

| 층 | 도구 | 대상 | 실행 |
| --- | --- | --- | --- |
| 정적 검사 | `tsc`, ESLint, Prettier | 타입, 메시지 프로토콜·`t()` 키 오타, JSX 문자열 리터럴 금지 | `npm run typecheck`, `npm run lint`, `npm run format:check` |
| 단위 테스트 | Vitest + fake browser + fake IndexedDB | 브라우저 없이 확인할 수 있는 계산과 규칙 | `npm test` |
| E2E | Playwright + Chromium에 확장 로드 | 실제 캡처·녹화 결과의 픽셀·길이·상태 | `npm run test:e2e` |
| 수동 | [manual-checklist.md](manual-checklist.md) | 자동화할 수 없는 것(툴바 클릭, 실제 단축키, 소리, 장시간 녹화) | 릴리스 전, 관련 영역 변경 시 |

CI(`.github/workflows/ci.yml`)는 PR과 main 푸시마다 정적 검사·단위 테스트·빌드와 E2E 전체를 돌린다.

## 도구 버전을 갱신할 때

- `typescript-eslint`의 TypeScript 지원 범위를 먼저 확인한다. 현재 8.79.0은 `>=4.8.4 <6.1.0`을 요구하므로 프로젝트의 컴파일러는 6.0.3을 유지한다.
- 빌드 도구가 가져오는 `css-what`·`domutils`의 감사 경고를 해소하기 위해 `package.json`에서 `linkedom@0.18.15`와 `vite-prerender-plugin@0.5.15`에 한해 HTML 파서 버전을 지정한다. 상위 패키지를 갱신할 때는 이 지정을 뺀 잠금 파일로 `npm audit`을 확인하고, 더는 필요 없는 지정은 제거한다.
- `npm ci`, `npm audit --omit=dev`, 전체 검사와 `npm run check:release`로 실제 설치·테스트·배포 파일을 확인한다.

## 단위 테스트가 맡는 것 (`tests/unit`)

계산과 규칙은 `src/core`에 순수 함수로 두고 여기서 확인한다.

| 모듈 | 확인하는 것 |
| --- | --- |
| `core/stitch-plan` | 가로·세로 조각이 전체 영역을 한 번씩 덮는지, 마지막 행·열에서 남은 부분만 자르는지, 캔버스 한계 축소, 소수 DPR 이음새 |
| `core/region`, `core/crop` | 드래그·핸들·경계 제한, 뷰포트 비율 크롭, 짝수 정렬, 화면 비율 변화, 최소 출력 크기 여백 |
| `core/element-path` | 경로 생성, 깊이 왕복, 형제 이동, 표시 이름 |
| `core/job`, `background/jobs` | 단계 전이, 동시 시작 방지, 서비스 워커 재기동 복원, 제한 페이지 거부 |
| `core/settings` | 기본값 병합, 값 검증, 버전 마이그레이션 |
| `core/media-profile`, `core/filename`, `core/format`, `core/retention`, `core/restricted`, `core/menu`, `core/time` | 포맷 폴백, 파일명, 서식, 보존 정책, URL 판정, 단축키 구성 |
| `background/commands`, `background/access`, `background/offscreen`, `background/capture` | 단축키 처리 규칙, 주입·PING, 오프스크린 단일 생성, 캡처 호출 간격 |
| `shared/messages`, `shared/db`, `offscreen/audio-mixer` | 메시지 라우팅·오류 직렬화, 결과·chunk 저장, 오디오 연결·48kHz 고정 |
| `offscreen/recorder`, `background/pipelines/recording` | 인코더 오류·chunk 저장 실패·빈 결과의 종료 처리와 자원 해제, 바로 다운로드 실패·중단 시 결과 페이지 대체 |
| `locales` | ko·en 키·치환자 일치, 미사용 키, 주석 밖 한글 문자열 |

## E2E가 맡는 것 (`tests/e2e`)

- 테스트 사이트는 네트워크 없이 `context.route`로 응답한다(`site.ts`): 색 띠로 된 긴 페이지, 고정 헤더, 지연 로딩 이미지, 위치가 정해진 블록·링크·Shadow DOM·스크롤 영역, 안쪽 영역이 스크롤되는 앱형 레이아웃(`/app`: 머리글형, body 스크롤, 왼쪽 메뉴형(가운데 부유 패널 옵션), 고정 앱 틀 + Shadow DOM, Shadow DOM 고정 틀 + slot, 왼쪽 고정 메뉴 + 문서 스크롤, 머리글·스크롤 목록·바닥글의 짧은 일반 문서와 모달로 스크롤을 잠근 상태, sticky 머리·스크롤 스냅 옵션). 결과는 **픽셀 색**으로 검증한다(`result.ts`, `rec.ts`).
- 확장은 E2E 전용 빌드(`npm run build:e2e`)를 쓴다. Playwright는 툴바 클릭·단축키로 activeTab을 줄 수 없어 `<all_urls>`와 고정 `key`를 더하고, `--allowlisted-extension-id`로 탭 캡처를 허용한다. 배포 빌드 manifest에 이것들이 없다는 것도 E2E가 확인한다.
- 배포 빌드 검증(`toolbar.spec.ts`, `build: 'production'`): host 권한·고정 key·allowlist 없는 배포 빌드를 `--enable-unsafe-extension-debugging`으로 띄우고 CDP `Extensions.triggerAction`으로 실제 툴바 아이콘을 눌러 activeTab을 받는다. 툴바 팝업은 Playwright Page로 잡히지 않아 CDP 세션으로 조작한다(`toolbar.ts`). 보이는 화면·영역·요소 캡처, 탭 녹화 시작·중지, `chrome://extensions` 안내를 확인한다.
- `table-capture.spec.ts`는 가로·세로로 스크롤되는 표의 셀마다 다른 색을 채우고 결과 이미지 전체를 비교한다. 위·아래 고정 행과 좌·우 고정 열의 교차점, 가로로만 긴 표, 중첩된 상자, RTL, slot, 나중에 그리는 열, 문서와 앱의 전체 페이지 캡처를 다룬다. 완료·취소·실패 후 스크롤 위치와 인라인 스타일도 확인한다.
- `scroll-render.spec.ts`는 일부 행만 늦게 그리는 목록, 창보다 큰 목록, 중첩된 스크롤 영역, 문서 스냅, 고정 높이 body, 열린 Shadow DOM의 지연 이미지를 다룬다. 결과 이미지의 행 경계와 원래 스크롤 위치·스타일을 확인한다. 125%에서 테두리·행 색과 한 화면 요소의 크기, 150%에서 좌우 스크롤바를 제외한 본문 너비도 검사한다.
- `capture-tab.spec.ts`는 배포 빌드에서 두 탭 모두 툴바 클릭으로 권한을 받은 뒤 캡처 도중 탭을 전환한다. 결과 미생성과 원래 페이지 복원을 확인한다. Playwright가 포커스를 에뮬레이션할 수 있으므로 화면 갱신이 멈춘 경우는 `scroll-interrupt.test.ts`에서 따로 검사한다.
- `scaleFactor`(DPR), `nativeScrollbars`(Chromium의 스크롤바 숨김 해제), `windowSize`, `lang`을 지정할 수 있다. 조작용 확장 페이지는 `openControlWindow`로 별도 창에 띄워 대상 탭을 활성 상태로 둔다.
- 알려진 한계: 브라우저 수준 키 입력(단축키는 `commands.onCommand` 이벤트를 직접 발생), 확장 origin의 마이크 권한(가짜 UI 플래그 없이는 권한을 줄 수 없고, 그 플래그는 탭 캡처를 막음), 실제 소리 출력, 헤드리스 탭 캡처의 프레임레이트(약 21fps).

## 실측 스크립트 (`npm run measure:recording`)

수동 체크리스트 중 시간·화면이 필요한 두 항목을 같은 조건으로 다시 잰다. E2E 빌드를 쓰며 CI에서는 돌리지 않는다.

| 모드 | 조건 | 출력 |
| --- | --- | --- |
| `-- fps` | 헤드풀 1920×1200 창, 매 프레임 바뀌는 페이지의 왼쪽 절반 영역, 30fps 10초 | 화면 주사율, 크롭 단계 입력·출력 fps, 결과 재생 프레임·드롭 |
| `-- memory [1~59분]` | 헤드리스, 탭 녹화(화질 높음) N분(기본 10, 최대 길이 60분 자동 종료와 겹치지 않게 59분까지). 같은 실행 파일의 프로세스 합계라 측정 중 다른 Playwright 브라우저를 띄우지 않음 | 시점별 저장된 chunk 크기와 브라우저 메모리 합계, 결과 길이·탐색 |

기록(2026-10-03, Windows 11, Chromium 153): 60Hz 화면 30.0fps(입력=출력), 10분 녹화에서 chunk 47.7→486.2 MiB 동안 메모리 699→725 MB.

## 새 기능을 추가할 때

1. 계산·규칙은 `src/core`에 순수 함수로 두고 단위 테스트를 먼저 쓴다.
2. 화면에 보이는 결과는 E2E에서 크기와 픽셀 색으로 확인한다. "오버레이가 결과에 찍히지 않는다"는 가장자리 픽셀 검사로 확인한다.
3. 자동화할 수 없는 조건은 [manual-checklist.md](manual-checklist.md)에 항목을 추가하고 PR 본문 검증 항목에 수동 확인 여부를 적는다.
