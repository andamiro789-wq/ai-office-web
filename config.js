// AI 비서실 웹 대시보드 설정
// ⚠️ 여기에는 비밀값을 절대 넣지 마세요. Google 클라이언트 ID 와 Render 릴레이 주소만 들어갑니다.
//    (RELAY_SHARED_KEY 같은 공용 키는 Render 환경변수에만 둡니다.)
window.AI_OFFICE_CONFIG = {
  // ① Google OAuth "웹 애플리케이션" 클라이언트 ID
  //    Google Cloud Console → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID
  //    승인된 JavaScript 원본에 대시보드 주소를 등록:  https://andamiro789-wq.github.io
  GOOGLE_CLIENT_ID: "YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com",

  // ② Render 에 배포한 ai-office-relay 주소 (끝에 / 없이)
  //    예: "https://ai-office-relay.onrender.com"
  RELAY_BASE_URL: "https://YOUR-RELAY-SERVICE.onrender.com"
};
