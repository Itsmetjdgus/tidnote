// 91일차: 로그아웃 상태 "로그인 벽" (인스타그램처럼)
// 화면은 그대로 보이고 스크롤도 되지만, 글·닉네임·좋아요·댓글·칩·탭·검색(엔터)·사이드바 단추 등
// 무엇을 누르든 로그인 창이 뜬다. 로그인하면 원래 누르려던 곳으로 간다.
// 막지 않는 것: 로그인·회원가입 단추, 바닥글(이용약관·개인정보처리방침·신고·도움말), 로그인 창 안쪽, 검색창에 글자 입력.
// 글·블로그·사람 찾기 화면을 주소로 바로 열면 곧바로 로그인 창을 띄운다(홈만 막으면 링크로 우회할 수 있으므로).
// 주의: 화면에서만 막는 장치다. 공개 계정의 글은 데이터베이스 규칙(RLS)상 로그인 없이도 읽을 수 있다.
(async function () {
  const { data } = await db.auth.getSession();
  if (data.session) return;

  // 이 요소들 안을 누르는 것은 그대로 둔다
  const ALLOW = [
    '.modal-overlay',          // 로그인·회원가입 창 안쪽
    'footer',                  // 바닥글 링크
    '#main-nav',               // 헤더의 글쓰기(이미 로그인 창)·로그인·회원가입
    '.side-profile',           // 사이드바의 가입하기·로그인
    '.header-search input',    // 검색창에 글자 입력
    '.header-search select',   // 검색 종류 고르기
    'a[href^="terms.html"]', 'a[href^="privacy.html"]', 'a[href^="help.html"]', 'a[href^="report.html"]',
    '[data-anon-ok]',
  ].join(', ');
  const ACTIVE = 'a[href], button, [role="button"], summary, label, input[type="checkbox"], [tabindex]:not([tabindex="-1"])';

  function wall(next, reason) {
    if (typeof openLogin === 'function') openLogin(next || undefined, reason || 'default');
  }

  // 92일차: 누른 것에 따라 로그인 창에 보여 줄 이유
  function reasonFor(el) {
    const href = el.getAttribute('href') || '';
    if (el.closest('.follow-btn')) return 'follow';
    if (el.closest('.like-btn, .like-count-btn, .post-like-row')) return 'like';
    if (el.closest('.card-comments') || href.indexOf('#comments') !== -1) return 'comment';
    if (el.closest('.side-prompt')) return 'prompt';
    if (href.indexOf('write.html') === 0) return 'write';
    if (el.closest('.post-menu, .post-menu-wrap, [aria-haspopup]')) return 'menu';
    if (el.closest('#category-bar, .chip, #feed-tabs')) return 'category';
    if (href.indexOf('tag=') !== -1 || el.closest('.card-tags')) return 'tag';
    if (href.indexOf('people.html') === 0 || el.closest('.side-all')) return 'people';
    if (href.indexOf('author.html') === 0 || el.closest('.card-author, .side-person-card, .avatar, .avatar-sm')) return 'profile';
    if (href.indexOf('post.html') === 0 || el.closest('.post-link, .card-thumb')) return 'post';
    if (el.closest('.header-search')) return 'search';
    if (el.closest('#feed-more, .feed-more')) return 'more';
    return 'default';
  }

  // 클릭(키보드 Enter 로 링크·단추를 누른 것도 click 으로 들어온다). 다른 코드보다 먼저 받기 위해 capture 단계에서 막는다
  document.addEventListener('click', function (event) {
    const el = event.target.closest && event.target.closest(ACTIVE);
    if (!el || el.closest(ALLOW)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    // 같은 사이트 안의 링크였으면 로그인 뒤 그곳으로
    let next = null;
    if (el.tagName === 'A') {
      const href = el.getAttribute('href') || '';
      if (href && href.charAt(0) !== '#' && !/^[a-z]+:/i.test(href)) next = href;
    }
    wall(next, reasonFor(el));
  }, true);

  // 검색(엔터·돋보기)
  document.addEventListener('submit', function (event) {
    if (event.target.closest('.modal-overlay, [data-anon-ok]')) return; // 로그인·회원가입 창의 양식은 그대로
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    wall(null, event.target.closest('.header-search') ? 'search' : 'default');
  }, true);

  // 홈이 아닌 콘텐츠 화면을 주소로 바로 열었으면 바로 로그인 창(로그인하면 이 화면을 다시 보여 줌)
  const page = window.location.pathname.split('/').pop() || 'index.html';
  const PAGE_REASON = { 'post.html': 'post', 'author.html': 'profile', 'people.html': 'people', 'connections.html': 'profile' };
  if (PAGE_REASON[page]) {
    wall(page + window.location.search + window.location.hash, PAGE_REASON[page]);
  }
})();
