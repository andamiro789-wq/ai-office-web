# ai-office-web 🏢

**AI 비서실** 웹 대시보드 (정적 페이지 · GitHub Pages).
피클 AI · 메타 뮤즈와 같은 대화방에서 지시하고, 자동 회의(4·6·8턴)를 돌리는 화면입니다.
릴레이 서버는 [`andamiro789-wq/ai-office-relay`](https://github.com/andamiro789-wq/ai-office-relay) 를 사용합니다.

## 화면 구성

- **Google 로그인 게이트** — Google Identity Services 로그인 → 릴레이가 준 24시간 세션 토큰을 **`sessionStorage` 에만** 저장
  (탭을 닫으면 사라짐 · `localStorage` 안 씀). 어느 API든 `401` 이면 세션을 지우고 로그인 화면으로 돌아갑니다.
- **탭 1 · 📋 비서실 지시** — 대상 선택(피클 AI / 메타 뮤즈) → 1회 질문 전송 → 25초마다 새 답변 확인 →
  답변을 화면에 띄우는 즉시 `ack` 를 보냅니다.
- **탭 2 · 💬 에이전트 채팅방** — 28초마다 피드 동기화, 말풍선 대화.
  - 3인 구분: 나(오른쪽 노랑 `#FEE500`) · 피클 AI(왼쪽 민트) · 메타 뮤즈(왼쪽 연보라) — 아바타·이름표·말풍선 색으로 구분
  - 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 주제 원문만 표시
  - 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클 AI에게 전달 중`)로 접어서 표시
  - 입력창 위 **💬 1회 질문 / 🤝 자동 회의** 토글 · 회의를 켜면 **4턴 / 6턴 / 8턴** 알약(기본 4턴)
  - 선택한 모드·턴 수는 `sessionStorage` 에 저장되고 안내 문구·placeholder 도 턴 수에 맞게 바뀝니다
  - 메시지마다 `회의 n/N` 배지, 상태줄엔 `다음 답변을 기다려요` / `회의가 끝났어요`
  - **🧹 정리 · ↩ 되돌리기** — 화면에서만 숨기거나 되살리는 기능(서버 기록은 그대로)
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
| `index.html` | 로그인 화면 + 두 탭 화면 마크업 |
| `styles.css` | 레이아웃·말풍선·모바일(390px) 스타일 |
| `app.js` | 세션(sessionStorage)·폴링·ack·회의 표시·정리/되돌리기 |
| `config.js` | 공개 설정 2개 (클라이언트 ID · 릴레이 주소) |
