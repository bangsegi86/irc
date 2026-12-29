# CLAUDE.md — 사랑방(Sarangbang) 작업 안내

이 파일은 Claude Code가 이 저장소에서 작업을 시작할 때 읽는 안내서다. 사람에게도 "이 프로젝트를 어떻게 다루는지" 요약 역할을 한다.
자세한 기능 설계는 `docs/DESIGN.md`, 실행 방법은 `README.md`.

## 사용자와 일하는 방식

- **답은 한국어로.** 사용자는 비개발 관점의 설명을 선호한다. 전문 용어는 풀어서 쓰고, "무엇이 바뀌었고 사용자가 무엇을 하면 되는지"를 먼저 말한다.
- **질문과 작업 요청을 구분한다.** 사용자가 "질문이야", "개발 작업하지마"라고 하면 코드를 고치지 말고 답만 한다.
- 결과를 보고할 때는 **확인한 것과 확인하지 못한 것을 나눠서** 말한다(특히 윈도우 실기에서만 확인 가능한 것).
- 화면이 바뀌는 작업은 스크린샷이나 시안으로 보여 주는 것을 좋아한다. 디자인 방향이 열려 있으면 시안을 먼저 제안한다.
- 사용자는 배치 파일·설정 파일을 직접 고치는 방식을 싫어한다. 설정은 프로그램 화면에서 바꿀 수 있게 만든다.

## 프로젝트 한 줄 요약

개인 PC를 서버로 쓰는 IRC형 채팅. 서버는 계정·방·글자 메시지를 SQLite에 저장한다. 파일은 보낸 사람 PC에서 직접 받는 것이 기본(P2P, 안 되면 서버 메모리를 통과만 시켜 중계)이고, **작은 파일만 정해진 날짜까지 서버 `data/files/`에 보관**한다(0.15부터, 사용자가 원칙을 바꿈 — DESIGN.md 4.2).

## 구조

```
server/            서버 (Node 22.13+ / Electron 45 GUI)
  src/server.js    WebSocket 프로토콜 전부 + HTTP(같은 포트): 업데이트 내려받기, 작은 파일 보관 PUT/GET /files/<번호>
                   관리자 기능은 startServer() 가 돌려주는 admin.* (서버 화면 전용)
  src/db.js        SQLite(node:sqlite) 스키마·비밀번호 해시
  src/logger.js    서버 기록(로그). 메시지 내용·파일 이름·비밀번호는 절대 남기지 않음
  src/index.js     화면 없는 실행(start-server.bat)
  gui/             서버 화면(현황·기록·사용자·업데이트·설정). main.js는 ESM, preload.cjs
  scripts/admin-harness.mjs  점검용: 서버를 켜고 표준 입력으로 관리 명령을 받음(test/ 폴더에 두면 npm test 가 멈춤)
  test/            node:test 통합 테스트  → npm test
  gui-test/        서버 화면 자동 점검     → npx electron gui-test/smoke.mjs
client/            클라이언트 (Electron 33)
  main.js          창·트레이·알림 팝업·파일 읽기/쓰기·업데이트 설치
  preload.js       화면에 노출하는 API(window.api)
  renderer/        화면: app.js(대화·파일·알림), editor.js(서식 입력기·코드 블록·@자동완성), style.css(색 변수 두 벌)
  test/smoke.js    클라이언트 자동 점검(서버를 PORT=7171 로 켠 뒤)
  test/smoke-p2p.js  클라이언트 2개로 P2P 직접 전송 점검
  test/smoke-offline.js  서버를 실제로 껐다 켜며 연결 안내 점검(서버를 직접 띄움, SB_NODE=node 경로)
  test/smoke-admin.js    비밀번호 찾기·변경, 관리자 조치 안내(서버를 직접 띄움)
  test/smoke-store.js    작은 파일 서버 보관(서버를 직접 띄움)
  test/smoke-capture.js  화면 캡처(서버를 직접 띄움)
  test/smoke-code.js     코드 줄 맞춤·편집(서버를 직접 띄움). DBG=1 이면 맞춘 결과를 보여 줌
  test/smoke-chat.js     맨 아래로·배경색·복사·로그아웃·코드 입력(서버를 직접 띄움)
  test/smoke-read.js     새 메시지 줄·이름 색, 가독성 스크린샷(서버를 직접 띄움)
tools/make-icons.py  아이콘 재생성(rsvg-convert, ImageMagick 필요)
tools/design-tokens.py  색 묶음과 글자/바탕 대비(4.5:1) 확인 — 색을 바꿀 때 먼저 여기서
docs/DESIGN.md     기능 설계서 — 기능을 추가하면 여기도 갱신한다(버전 표기, 기능 표, 해당 절)
```

## 깃 브랜치 규칙 (사용자가 정한 것 — 반드시 지킨다)

- `release` = 배포 버전(테스트 합격분만). `develop` = 개발 통합. 기능마다 `feature/이름` 브랜치.
- 흐름: `develop`에서 `feature/…` 생성 → 작업·커밋 → 테스트 → `develop`에 `--no-ff` 병합 → 합격하면 `release`에 `--no-ff` 병합 → 세 브랜치 모두 푸시.
- 기능을 추가하면 `client/package.json`과 `server/package.json`의 `version`을 함께 올린다(현재 0.25.0). 클라이언트 업데이트 안내가 이 숫자로 동작한다.
- 커밋 메시지는 한국어, `feat:` / `fix:` 접두어.

## 테스트 (커밋 전에 모두 통과시킨다)

```bash
cd server && npm install && npm test                               # 서버 통합 테스트
cd server && npx electron gui-test/smoke.mjs                       # 서버 화면 점검
# 클라이언트: 다른 창에서 서버를 PORT=7171 로 켠 뒤
cd client && npm install && npx electron test/smoke.js             # 클라이언트 점검
cd client && npx electron test/smoke-offline.js                    # 서버 꺼짐 안내 점검(서버 따로 안 켜도 됨)
cd client && npx electron test/smoke-admin.js                      # 비밀번호·관리자 (서버 따로 안 켜도 됨)
cd client && npx electron test/smoke-store.js                      # 작은 파일 서버 보관 (서버 따로 안 켜도 됨)
cd client && npx electron test/smoke-code.js                       # 코드 줄 맞춤 (서버 따로 안 켜도 됨)
cd client && npx electron test/smoke-chat.js                       # 대화창 다듬기 (서버 따로 안 켜도 됨)
cd client && npx electron test/smoke-capture.js                    # 화면 캡처 (서버 따로 안 켜도 됨)
cd client && npx electron test/smoke-read.js                       # 대화 가독성 (서버 따로 안 켜도 됨)
# P2P: 서버(7171)를 켜고, 같은 SB_ROOM·SB_FILE 로 SB_ROLE=recv 를 먼저, 이어서 SB_ROLE=send 를 실행
```

- smoke.js 는 **새 데이터 폴더로 켠 서버**에서 돌린다(예: `PORT=7171 DATA_DIR=$(mktemp -d) LOG=off node src/index.js`). 예전 점검의 사용자가 남아 있으면 1:1 단계가 엉뚱한 사람을 누른다.
- 서버를 직접 띄우는 점검들은 `SB_NODE=$(which node)` 가 필요하다(Electron 안의 Node 로는 node:sqlite 가 없음).

- 리눅스에서는 `xvfb-run -a` 를 앞에 붙이고 Electron에 `--no-sandbox` 를 준다.
- smoke.js 단계 번호를 보려면 `SB_VERBOSE=1`, 스크린샷 저장 위치는 `SB_SHOTS=폴더`.
- 설치 파일은 Wine으로 만들고 시험할 수 있다: `wine wine32:i386` 설치 후 `env -i HOME=/root PATH=$PATH LANG=C.UTF-8 xvfb-run -a npx electron-builder --win nsis --x64 -c.win.signAndEditExecutable=false`. 환경 변수가 많으면 Wine이 죽으므로 `env -i` 필수. 앱 화면은 Wine에서 제대로 안 나온다.
- `client/build/installer.nsh` 를 지우면 업데이트할 때 사용자의 `data` 폴더가 지워진다.
- 업데이트 안내까지 점검하려면 서버 data 폴더에 `updates/client-win.exe`·`client-win.json`을 두고 `SB_SERVER_DATA=그 폴더`.
- 한 PC에서 클라이언트 두 개: `client/start-client-2.bat` (환경 변수 `SARANGBANG_PROFILE=2`).

## 꼭 지킬 원칙

- **서버에 파일을 오래 두지 않는다.** 서버에 두는 파일은 (1) 운영자가 등록하는 클라이언트 설치 파일(`data/updates/`), (2) 작은 파일 보관(`data/files/`, 크기·기한·전체 한도 있음, 기한이 지나면 자동 삭제) 두 가지뿐. 보낸 사람이 켜져 있으면 받기는 그 PC에서 직접 하는 것이 먼저다.
- 관리자 기능은 서버 화면에서만 부른다. 네트워크 요청으로 관리 기능을 열지 않는다. 임시 비밀번호는 기록에 남기지 않는다.
- 사용자 입력은 화면에 **글자로만** 넣는다(`innerHTML` 금지, `el()` 도우미 사용). 서식 메시지는 HTML이 아니라 허용된 조각 목록(`rich`)이고 서버 `cleanRich()`가 검증한다.
- 로그에 메시지 내용·파일 이름·비밀번호를 남기지 않는다(테스트가 검사함).
- 색은 `client/renderer/style.css`, `server/gui/gui.css` 맨 위의 변수 묶음(어두운 모드 기본 + 밝은 모드 `@media`)으로만 정한다. 새 색은 `tools/design-tokens.py` 로 대비 4.5:1 이상을 확인한다. 글자로 쓰는 강조색은 `--accent-text`(채우기용 `--accent` 아님).
- 글꼴은 내장 Pretendard(`assets/fonts/`, OFL). 인터넷에서 글꼴을 받아 오지 않는다(오프라인 환경).
- 누를 수 있는 목록 항목은 `tabIndex: 0, role: 'button'` 을 준다(Enter/Space 처리는 app.js 공통). 마우스를 올려야만 보이는 버튼을 만들지 않는다.
- 데이터 위치: 서버 `server/data/`(DB·기록·설정·업데이트 파일), 클라이언트가 붙여넣어 보낸 이미지는 `client/data/pasted/`(설치본은 실행 파일 옆 `data/pasted/`), 받은 파일은 `다운로드\Sarangbang`(저절로 받은 사진은 `userData/photo-cache`에 24시간만, 다운로드를 눌러야 저장). `data/`는 깃에 올리지 않는다.

## 현재 상태 (2026-12 기준, v0.25.0)

구현됨: 계정·방(공개/비공개)·초대·대화·답글·@호출(자동완성)·1:1 창·파일/이미지 전송(P2P + 서버 중계, 진행 막대)·이미지 붙여넣기 미리보기·서식 입력기(코드 블록은 메시지당 하나, 맨 위)·링크·닉네임 변경·트레이와 알림 팝업·알림 내역·밝은/어두운 모드·서버 화면(현황/기록/업데이트/설정)·서버 기록(로그)·서버 주소 변경·서버에서 받는 클라이언트 업데이트·아이콘(ㅅ, 하늘색)·다시 받기·1:1 대화 본 창(새 창으로/본 창으로)·화면 설정(글자 크기·글꼴·배경·밝기)·대화 검색·도움말(F1)·서버 꺼짐 원인 안내와 자동 재연결·디자인 다듬기(ui-ux-pro-max 기준, Pretendard 내장, 파랑 강조색, 키보드 조작)·비밀번호 변경/분실 재설정·서버 화면 사용자 탭(초기화·정지·강제 로그아웃·방 삭제)·작은 파일 서버 보관(2일 뒤 0시 삭제)·대화 가독성(이름 색·새 메시지 줄·본문 폭·15px)·파일 카드 한 줄로 줄이기·사진 미리보기(확대/축소·넘기기)·사진 묶음과 모두 다운로드·미리보기 24시간·사진 복사·알림 시간 설정과 쌓기·화면 캡처·단축키 설정·저절로 설치되는 업데이트·맨 아래로 단추·메시지 복사·코드 줄 맞춤.

**아직 확인 못 한 것 (윈도우 실기 필요)**
- `npm run dist`로 설치 파일(exe)이 만들어지는지 — 한 번도 실제로 돌려 보지 않았다. 가장 먼저 확인할 것.
- 실제 윈도우에서 '지금 업데이트' 후 저절로 설치·재실행되는지(Wine 9에서는 설치·재실행·`data` 보존 확인함).
- 윈도우 작업 표시줄의 빨간 점 겹침, 트레이 아이콘 모습, "PC를 켜면 자동 실행".

**다음 후보 (사용자가 아직 고르지 않음 — 임의로 시작하지 말 것)**
1. 결함·위험: 연결 생존 확인(ping)이 없어 접속 상태가 오래 틀리게 보임 / 로그아웃해도 서버의 로그인 토큰이 남음·만료 없음 / 로그인 실패 횟수 제한 없음 / 코드 블록 되돌리기(Ctrl+Z) 미검증 / DB 자동 백업 없음
2. 곧 필요할 기능: 메시지 수정·삭제, 꺼져 있던 동안의 안 읽은 수, 방 관리(강퇴·방장 위임·이름 변경 — 방장이 나가도 방장이 넘어가지 않음, 삭제는 서버 화면에서 가능), 보내는 쪽 진행 표시
3. 있으면 좋은 것: 읽음 표시·입력 중 표시, 반응, 알림 소리·방별 알림 끄기, 1:1 목록 정리, 이어받기, 클라이언트에 대화 보관
4. 배포: GitHub 자동 빌드, 통신 암호화(wss), 맥 지원, PC에 쌓이는 파일 정리

## 알려진 함정

- 서버 화면은 Electron 45 이상이어야 한다(내장 `node:sqlite`가 Node 24부터 Electron에 들어 있음). 클라이언트는 33.
- 윈도우에서 `npm run dist` 중 "심볼릭 링크를 만들 수 없음" 오류가 나면 관리자 권한 명령 창에서 다시 실행.
- 붙여넣기·한글 조합: Enter 처리는 `e.isComposing` 을 확인한다(조합 중 Enter로 전송되면 안 됨).
- 화면 미리 보기 같은 예시 메시지에는 `.msg` 대신 `.pmsg` 를 쓴다(점검이 `.msg` 로 실제 메시지를 센다).
- 이 세션(클라우드)에서는 깃 태그 푸시가 거절됐었다. 버전 태그는 GitHub Releases에서 사용자가 만든다.
