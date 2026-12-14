// 104일차: 베타 오픈(2027-01-01 00:00 한국 시간) 전에는 안내 페이지(soon.html)만 보이게 하는 문.
// 모든 페이지의 <head> 맨 앞에서 불러온다(다른 스크립트보다 먼저, 화면이 그려지기 전에 이동).
// - 열어 두는 페이지: soon.html, 이용약관·개인정보처리방침·운영정책(안내 페이지 바닥글에서 연결)
// - 팀 미리보기: soon.html#preview=코드 로 한 번 들어오면 이 브라우저는 계속 통과(soon.js 가 표시를 남김)
// - 오픈 시각이 지나면 이 파일은 아무것도 하지 않는다(따로 배포할 필요 없음)
// 화면 쪽 문이라 서버 데이터 보호는 하지 않는다(그건 RLS 가 한다).
(function () {
  var OPEN_AT = Date.UTC(2026, 11, 31, 15, 0, 0); // = 2027-01-01 00:00 KST
  if (Date.now() >= OPEN_AT) return;
  try { if (localStorage.getItem('tidnote_preview') === '1') return; } catch (e) {}
  var page = window.location.pathname.split('/').pop() || 'index.html';
  var open = { 'soon.html': 1, 'terms.html': 1, 'privacy.html': 1, 'policy.html': 1 };
  if (open[page]) return;
  document.documentElement.style.display = 'none';
  window.location.replace('/soon.html'); // 절대 주소: 404 페이지처럼 깊은 주소에서도 안내 페이지로(tidnote.com 기준)
})();
