# 변경기록

버전별 변경 이력이다. 최신이 위, 오래된 것이 아래다. 언제 버전을 올리는지는 [AGENTS.md](AGENTS.md)의 버전과 변경기록 절이 정본이고, 행의 형식은 아래 작성 규칙이 정본이다. 사용자에게 보이는 릴리스 노트는 `releases/X.Y.Z.md`이며 GitHub Release 본문으로 쓴다. 이 파일은 개발·사람용 이력이다.

## 작성 규칙

- 한 버전에 한 행. 버전을 올리는 PR(릴리스 PR)이 맨 위에 그 버전 행을 추가한다. 버전을 올리지 않는 PR은 이 파일을 건드리지 않고, 그 변경은 다음 버전 행에 함께 요약된다.
- 행은 직전 릴리스 태그 이후 main에 머지된 PR 전체를 다룬다. 빠뜨리지 않도록 `git log --merges --oneline v<직전 버전>..origin/main`과 릴리스 PR 자신을 확인한다.
- 날짜는 릴리스 PR이 머지된 날(`YYYY-MM-DD`)이다. 머지 직후 CI가 성공하면 같은 커밋에 `vX.Y.Z` 태그가 붙는다.
- 주요 변경내역은 `-` 불릿 개조식으로 사용자·운영에 보이는 변화만 요약한다. PR 순서가 아니라 영역별로 묶어 최대 6개로 쓰며 각 불릿을 `**영역**:`으로 시작한다(예: 녹화, 캡처·선택, UI, 결과, 문서, 검증·배포). 명사형 또는 `~음` 종결만 쓰고 `~습니다`·`~한다` 같은 서술형 종결은 쓰지 않는다. 셀 안 줄바꿈은 `<br>`.
- 무엇이 달라지는지를 독자 관점으로 쓴다. 커밋 bullet을 그대로 복사하지 않고, 판단 배경이 필요하면 불릿 끝에 `(이유: …)`로 짧게 덧붙인다.
- 셀 마지막 줄에 그 버전의 PR을 `PR: [#번호], [#번호]` 참조 링크로 번호 순으로 나열하고, 파일 끝 링크 정의 블록에 `[#번호]: PR URL`을 추가한다. 이슈 번호는 적지 않는다. PR 본문의 `Closes`/`Refs`가 정본이다.
- `scripts/release-assets.mjs`가 아직 태그가 없는 버전(릴리스 PR과 태그 빌드)에서 맨 위 행의 버전이 `package.json`과 같은지 확인한다.

## 이력

| 버전 | 날짜 | 주요 변경내역 |
| --- | --- | --- |
| 1.3.0 | 2026-12-31 | - **캡처**: 가로·세로로 스크롤되는 표와 본문을 양쪽 끝까지 한 장으로 저장, 스크롤 뒤에 그리는 열 대기<br>- **고정 행·열**: 위아래 고정 행과 좌우 고정 열의 중복과 본문 가림 방지, 캡처·취소 후 위치와 스타일 복원<br>- **선택**: 스크롤 상자를 고르면 패널에 펼친 크기 표시, 스크롤로 드러낼 수 있는 열의 잘림 경고 해소<br>PR: [#110] |
| 1.2.0 | 2026-12-31 | - **캡처**: 작은 패널 안의 목록과 창보다 높은 스크롤 영역을 요소로 선택해 전체 저장, 캡처·취소 후 안팎의 스크롤 위치 복원<br>- **렌더링**: 가상 목록·지연 이미지 대기 및 시간 초과 안내, 문서 스냅·고정 높이 본문·가로 고정 열에서 내용 누락 개선<br>- **화면 배율**: 125% 등 소수 배율에서 행 경계 번짐과 테두리·스크롤바 혼입 수정<br>- **선택**: 범위 조절 시 패널 위치 유지, 화면 전체를 채우는 요소·모달 위의 패널과 iframe 선택 복구<br>- **탭 전환**: 촬영 중 대상 탭이 바뀌면 다른 화면이 저장되지 않도록 중단<br>- **검증·배포**: Preact 11·WXT·Playwright 등 의존성과 CI·릴리스 도구 갱신, 캡처 결과 픽셀과 탭 전환 회귀 검사 추가<br>PR: [#94], [#102], [#103], [#105], [#106], [#108] |
| 1.1.1 | 2026-11-12 | - **캡처**: 전체 페이지 캡처를 시작한 직후 누른 Esc가 무시되고 캡처가 끝까지 진행되던 문제 수정(이유: 작업은 캡처 중으로 보이는데 페이지의 Esc 처리는 페이지 준비 뒤에야 켜짐)<br>- **녹화**: 소리를 켠 녹화를 시작 직후 중지하면 결과 없이 오류로 끝나던 문제 수정. 합성 오디오가 실제로 흐른 뒤에 녹화를 시작해 녹화 중 표시·타이머가 실제 기록 시점과 맞고, 시작 직후 중지하면 첫 데이터를 최대 10초 기다림(이유: 오디오 장치가 늦게 열리거나 부하로 인코더 첫 데이터가 늦는 동안 데이터가 없음)<br>- **검증**: 녹화 영상 색 검사가 실패하면 알파 값과 읽은 프레임 정보를 남겨 그려지지 않은 판독과 실제 검은 프레임을 구분, 오디오 시작 대기 단위 테스트<br>PR: [#87], [#88], [#89], [#90], [#92] |
| 1.1.0 | 2026-11-11 | - **UI**: 팝업 머리글 이름 옆에 설치된 버전(`vX.Y.Z`) 표시, 머리글 여백과 이름 글자를 줄여 높이를 약 52px에서 40px로(이유: 업데이트 반영 여부를 팝업에서 바로 확인, 머리글이 메뉴보다 커 보임)<br>- **릴리스**: 릴리스 워크플로가 만든 빌드 아티팩트를 게시 실행에만 하루 보관(이유: 저장소 아티팩트 용량 절약)<br>- **검증**: 팝업 버전 표시 E2E, README 화면 캡처 갱신<br>PR: [#82], [#83], [#84] |
| 1.0.2 | 2026-10-08 | - **캡처·선택**: 본문만 따로 스크롤되는 앱형 페이지(머리글 아래 본문, body 스크롤, 왼쪽 메뉴 + 오른쪽 본문, 고정 앱 틀과 Shadow DOM)에서 전체 페이지 캡처가 현재 화면만 담던 문제 수정(스크롤 영역 전체를 이어 붙이고 결과에 안내), 스크롤 영역에 가려진 요소와 스크롤 영역 자체의 요소 캡처를 영역을 스크롤해 전체로, 영역 안 sticky 머리 한 번만, 스크롤 스냅 영역 대응, 캡처 뒤 스크롤 위치 복원(이유: 메일·문서·대시보드 같은 웹앱 대부분이 이 구조)<br>- **검증**: 앱형 레이아웃 E2E(머리글형, body 스크롤, 왼쪽 메뉴형, 고정 앱 틀 + Shadow DOM, slot, 스크롤 스냅, 왼쪽 고정 메뉴 + 문서 스크롤)와 오판 방지 E2E(짧은 일반 문서, 모달 잠금, 가운데 부유 패널, 확대·축소된 영역, 스크롤로 펼칠 수 없게 가린 요소)<br>PR: [#80] |
| 1.0.1 | 2026-10-04 | - **녹화**: 작은 요소·영역 영상에 최소 크기(160px, 4:1 이내) 여백, 96kHz 오디오 장치에서 MP4가 빈 파일이 되던 문제 수정(오디오 48kHz), 저장 중 중지 연타·자동 종료와 겹친 중지·인코더/저장 오류·시작 직후 중지에도 결과 보존, 카운트다운 중 리사이즈·위젯 드래그로 범위가 어긋나거나 위젯이 찍히던 문제 수정, 요소 따라가기 순간 이동 뒤 잘못된 정지 화면 보정<br>- **캡처·선택**: 그린 뒤 화면 밖으로 스크롤한 영역 캡처 결과 오류 수정, 요소 선택을 Enter·↑·↓로 키보드만으로 시작, Shadow DOM 최상위 요소 사이 ←/→ 이동, 요소 경로 칩이 넘친 쪽 가장자리를 흐리게 표시<br>- **UI·결과**: 녹화 중 팝업의 중지 버튼 문구가 두 줄로 깨지던 문제 수정(단축키는 버튼 아래 힌트로), 글꼴 기호 아이콘을 SVG로 교체, 한국어 문장을 어절 단위로 줄바꿈, 보존 한도보다 큰 최신 녹화 결과 삭제 방지, 바로 다운로드 실패·취소 시 결과 페이지로 대체, 좁은 창에서도 영상 재생 컨트롤 공간 확보<br>- **릴리스**: 버전을 올린 main 커밋의 CI가 성공하면 `vX.Y.Z` 태그와 GitHub Release 자동 게시, 배포 빌드가 바뀌었는데 버전을 올리지 않은 PR에 CI 경고, 변경기록을 버전별 한 행으로 전환(이유: 머지된 수정이 릴리스되지 않고 쌓이던 문제)<br>- **검증**: 배포 빌드를 실제 툴바 클릭으로 조작하는 E2E, 녹화 프레임레이트·메모리 실측 스크립트(`npm run measure:recording`), 태그 릴리스 게시 전 커밋 CI 성공 확인<br>- **문서·절차**: README를 기능과 화면 캡처 중심으로 정리(설정·단축키 포함), 스토어 이미지 생성 스크립트(`npm run screenshots`), 이슈·PR 양식과 작업 지침을 project-starter-kit 최신본에 맞춤<br>PR: [#45], [#58], [#59], [#61], [#62], [#63], [#64], [#65], [#66], [#67], [#69], [#70], [#71], [#72], [#73], [#74], [#75], [#76], [#77] |
| 1.0.0 | 2026-09-20 | - **저장소 절차**: 이슈 템플릿을 결함·변경·부모 3종으로 개편(AS-IS/TO-BE, 우선순위, 등록 확인), 라벨을 성격·우선순위·영역 축으로 정리, 변경기록 도입<br>- **녹화 중 표시**: 위젯을 둘 빈 모서리가 없으면 숨김, 요소 따라가기가 숨겨진 요소로 시작해도 정상 크기로 녹화<br>- **릴리스**: 첫 정식 버전 1.0.0. 태그 빌드에서 변경기록 최신 행과 버전 일치 확인, 게시 실패 후 재실행 가능, 설치 안내에 최소 Chrome 버전과 설정 동기화 설명<br>PR: [#44] |
| 0.1.0 | 2026-09-20 | - **스크린샷**: 보이는 화면, 전체 페이지(스크롤 스티칭, 고정 요소·지연 로딩 처리), 요소(호버·클릭 고정·경로 패널·키보드 조정, 잘린·대형 요소), 영역(드래그) 캡처<br>- **녹화**: 탭·영역·요소 녹화, 요소 따라가기(출력 크기 고정·레터박스·화면 밖 직전 화면 유지), 카운트다운·일시정지·최대 길이·녹화 중 표시·중단 복구, MP4/WebM(VP9·VP8·AV1) 포맷과 품질 프로파일<br>- **UI**: 팝업 메뉴와 작업 상태, 설정(검증·마이그레이션), 결과 페이지(미리보기·다운로드·클립보드), 권한 페이지, 단축키 Alt+Shift+1~4, 한국어·영어<br>- **권한**: activeTab 기반, host 권한 없음, 제한 페이지 안내<br>- **검증**: 단위 153개·E2E 87개, PR·main CI, 수동 체크리스트<br>- **배포**: 아이콘·개인정보 처리방침·스토어 문안, 태그 푸시로 `clipt.zip`·체크섬을 GitHub Release에 게시, 설치 안내<br>PR: [#22], [#23], [#24], [#25], [#26], [#27], [#28], [#29], [#30], [#31], [#32], [#33], [#34], [#35], [#36], [#37], [#38], [#39], [#40], [#41], [#42], [#43] |

<!-- PR 링크 정의: 번호 순으로 추가한다 -->
[#22]: https://github.com/dydtjr1128/clipt/pull/22
[#23]: https://github.com/dydtjr1128/clipt/pull/23
[#24]: https://github.com/dydtjr1128/clipt/pull/24
[#25]: https://github.com/dydtjr1128/clipt/pull/25
[#26]: https://github.com/dydtjr1128/clipt/pull/26
[#27]: https://github.com/dydtjr1128/clipt/pull/27
[#28]: https://github.com/dydtjr1128/clipt/pull/28
[#29]: https://github.com/dydtjr1128/clipt/pull/29
[#30]: https://github.com/dydtjr1128/clipt/pull/30
[#31]: https://github.com/dydtjr1128/clipt/pull/31
[#32]: https://github.com/dydtjr1128/clipt/pull/32
[#33]: https://github.com/dydtjr1128/clipt/pull/33
[#34]: https://github.com/dydtjr1128/clipt/pull/34
[#35]: https://github.com/dydtjr1128/clipt/pull/35
[#36]: https://github.com/dydtjr1128/clipt/pull/36
[#37]: https://github.com/dydtjr1128/clipt/pull/37
[#38]: https://github.com/dydtjr1128/clipt/pull/38
[#39]: https://github.com/dydtjr1128/clipt/pull/39
[#40]: https://github.com/dydtjr1128/clipt/pull/40
[#41]: https://github.com/dydtjr1128/clipt/pull/41
[#42]: https://github.com/dydtjr1128/clipt/pull/42
[#43]: https://github.com/dydtjr1128/clipt/pull/43
[#44]: https://github.com/dydtjr1128/clipt/pull/44
[#45]: https://github.com/dydtjr1128/clipt/pull/45
[#58]: https://github.com/dydtjr1128/clipt/pull/58
[#59]: https://github.com/dydtjr1128/clipt/pull/59
[#61]: https://github.com/dydtjr1128/clipt/pull/61
[#62]: https://github.com/dydtjr1128/clipt/pull/62
[#63]: https://github.com/dydtjr1128/clipt/pull/63
[#64]: https://github.com/dydtjr1128/clipt/pull/64
[#65]: https://github.com/dydtjr1128/clipt/pull/65
[#66]: https://github.com/dydtjr1128/clipt/pull/66
[#67]: https://github.com/dydtjr1128/clipt/pull/67
[#69]: https://github.com/dydtjr1128/clipt/pull/69
[#70]: https://github.com/dydtjr1128/clipt/pull/70
[#71]: https://github.com/dydtjr1128/clipt/pull/71
[#72]: https://github.com/dydtjr1128/clipt/pull/72
[#73]: https://github.com/dydtjr1128/clipt/pull/73
[#74]: https://github.com/dydtjr1128/clipt/pull/74
[#75]: https://github.com/dydtjr1128/clipt/pull/75
[#76]: https://github.com/dydtjr1128/clipt/pull/76
[#77]: https://github.com/dydtjr1128/clipt/pull/77
[#80]: https://github.com/dydtjr1128/clipt/pull/80
[#82]: https://github.com/dydtjr1128/clipt/pull/82
[#83]: https://github.com/dydtjr1128/clipt/pull/83
[#84]: https://github.com/dydtjr1128/clipt/pull/84
[#87]: https://github.com/dydtjr1128/clipt/pull/87
[#88]: https://github.com/dydtjr1128/clipt/pull/88
[#89]: https://github.com/dydtjr1128/clipt/pull/89
[#90]: https://github.com/dydtjr1128/clipt/pull/90
[#92]: https://github.com/dydtjr1128/clipt/pull/92
[#94]: https://github.com/dydtjr1128/clipt/pull/94
[#102]: https://github.com/dydtjr1128/clipt/pull/102
[#103]: https://github.com/dydtjr1128/clipt/pull/103
[#105]: https://github.com/dydtjr1128/clipt/pull/105
[#106]: https://github.com/dydtjr1128/clipt/pull/106
[#108]: https://github.com/dydtjr1128/clipt/pull/108
[#110]: https://github.com/dydtjr1128/clipt/pull/110
