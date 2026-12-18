// AI 비서실 웹 대시보드 설정
// ⚠️ 여기에는 비밀값을 절대 넣지 마세요. Google 클라이언트 ID 와 Render 릴레이 주소만 들어갑니다.
//    (RELAY_SHARED_KEY 같은 공용 키는 Render 환경변수에만 둡니다.)
window.AI_OFFICE_CONFIG = {
  // ① Google OAuth "웹 애플리케이션" 클라이언트 ID (공개 값 · 비밀값 아님)
  //    승인된 JavaScript 원본에 대시보드 주소를 등록:  https://andamiro789-wq.github.io
  GOOGLE_CLIENT_ID: "566864898201-flbivv92o412oip4630kpvbnunornucj.apps.googleusercontent.com",

  // ② Render 에 배포한 ai-office-relay 주소 (끝에 / 없이) — Render 배포 후 이 자리표시자를 바꿔 주세요
  //    예: "https://ai-office-relay.onrender.com"
  RELAY_BASE_URL: "https://ai-office-relay-h10k.onrender.com"
};
