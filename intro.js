// 94일차: 홈 맨 위 - 로그아웃이면 소개 칸(가입·로그인), 로그인했으면 "오늘은 어떤 이야기를 남겨 볼까요?" 한 줄
// 개인정보 주의 문구는 글쓰기 화면 위쪽에 있으므로 홈에서는 뺐다.
(async function () {
  const hero = document.getElementById('intro-hero');
  const welcome = document.getElementById('home-welcome');
  if (!hero || !welcome) return;
  const { data } = await db.auth.getSession();
  if (data.session) {
    welcome.hidden = false;
    return;
  }
  hero.hidden = false;
  document.getElementById('intro-signup').addEventListener('click', function () { openSignup(); });
  document.getElementById('intro-login').addEventListener('click', function () { openLogin(); });
})();
