# ai-office-web 🏢

**AI 비서실** 웹 대시보드 (정적 페이지 · GitHub Pages).
셋톡(Settok) 스타일 **다인 그룹 채팅방**이 기본 화면이고, 피클 AI · 메타 뮤즈와 1회 지시·2인 자동 회의도 같은 곳에서 돌립니다.
릴레이 서버는 [`andamiro789-wq/ai-office-relay`](https://github.com/andamiro789-wq/ai-office-relay) 를 사용합니다.

## 화면 구성

- **Google 로그인 게이트** — Google Identity Services 로그인 → 릴레이가 준 24시간 세션 토큰을 **`sessionStorage` 에만** 저장
  (탭을 닫으면 사라짐 · `localStorage` 안 씀). 어느 API든 `401` 이면 세션을 지우고 로그인 화면으로 돌아갑니다.
- **탭 1 · 💬 그룹 채팅방** (로그인 후 기본 탭 · 셋톡형 다인 그룹 채팅방)
  - 상단 **참여자 배지**: `나` + 릴레이가 알려 준 참여 에이전트(기본 피클·뮤즈·키링·부이, 새 AI 이름은 자동 추가)
    — 메시지 `who` 에 따라 색 자동 구분: 나(오른쪽 노랑 `#FEE500`) · 피클(민트) · 뮤즈(연보라) · 키링(하늘) · 부이(살구) · 기타 이름(이름 해시 파스텔)
  - 입력창 위 **빠른 멘션 칩** `@all` `@피클` `@뮤즈` `@키링` `@부이` — 누르면 입력창 커서 위치에 바로 들어가요(모바일 한 번 탭)
  - **말풍선을 탭/클릭하면 `↳ 인용 답장` 모드** — 누구 말에 답장하는지 미리보기(`↳ 뮤즈에게 인용 답장 · “…”`)가 입력창 위에 뜨고 `✕ 취소` 또는 같은 말풍선을 다시 탭하면 해제
  - 채팅방이 열려 있는 동안 **8초마다** `GET /api/room/msgs?since=<last_id>` 로 증분 동기화 — 새 글만 부드럽게(`bubble-in`) 아래에 추가되고, 보낸 메시지는 즉시 표시
  - 서버 상태가 비워졌으면(무료 인스턴스 재시작 등) `last_id` 가 커서보다 작아진 걸 감지해 처음부터 다시 받아요
- **탭 2 · 📋 비서실 지시** — 대상 선택(피클 AI / 메타 뮤즈) → 1회 질문 전송 → 25초마다 새 답변 확인 →
  답변을 화면에 띄우는 즉시 `ack` 를 보냅니다.
- **탭 3 · 🤝 2인 회의** (기존 에이전트 채팅방) — 28초마다 피드 동기화, 피클 AI ↔ 메타 뮤즈 1회 질문 / 4·6·8턴 자동 회의,
  말풍선·중계문 배지·정리/되돌리기 — 이전 기능 그대로 유지
- 모바일 390px 폭까지 레이아웃 확인 완료

## 설정 (처음 한 번)

`config.js` 에 공개 값 2개가 들어갑니다. 비밀값(공용 키 등)은 절대 이 저장소에 넣지 마세요.

- `GOOGLE_CLIENT_ID` — ✅ 채워 둠 (Google Cloud Console → OAuth 클라이언트 ID · 웹 애플리케이션)
  승인된 JavaScript 원본: `https://andamiro789-wq.github.io`
- `RELAY_BASE_URL` — ⏳ Render 배포 후 채움 (자리표시자 `https://YOUR-RELAY-SERVICE.onrender.com`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "....apps.googleusercontent.com",
  RELAY_BASE_URL: "https://<렌더 서비스>.onrender.com"
};
```

값을 채우기 전에는 로그인 화면에 남은 설정 안내가 표시됩니다. 채우고 새로고침하면 Google 로그인 버튼이 나타납니다.

## 배포 · 주소

- GitHub Pages (branch `main`, root) → **https://andamiro789-wq.github.io/ai-office-web/**
- 같은 출처가 릴레이 CORS(`ALLOWED_ORIGINS`)에 등록돼 있어야 합니다. (기본값: `https://andamiro789-wq.github.io`)

## 파일

| 파일 | 역할 |
|---|---|
| `index.html` | 로그인 화면 + 세 탭(그룹 채팅방 · 비서실 지시 · 2인 회의) 화면 마크업 |
| `styles.css` | 레이아웃·말풍선·참여자 배지·멘션 칩·인용 미리보기·모바일(390px) 스타일 |
| `app.js` | 세션(sessionStorage)·그룹 채팅방 8초 증분 동기화·who 색 테마·인용 답장·기존 폴링/ack·회의 표시·정리/되돌리기 |
| `config.js` | 공개 설정 2개 (클라이언트 ID · 릴레이 주소) |

## 그룹 채팅방이 쓰는 릴레이 API (`/api/room/*`)

자세한 스펙은 `ai-office-relay/README.md` 에 있습니다.

- `GET /api/room/msgs?since=<id>` (세션 토큰) → `{ok, msgs, count, last_id, participants}`
- `POST /api/room/send` (세션 토큰) → `{who: "나", text, reply_to}` → `{ok, msg, id, last_id}`
- 말풍선 인용 답장은 `reply_to` 에 그 메시지 `id` 를 실어 보냅니다(사람이 보낸 인용은 그 글쓴이를 부르는 신호로도 잡힙니다).
