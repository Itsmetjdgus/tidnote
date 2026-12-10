// 지금 시행 중인 약관 버전. terms.html / privacy.html 시행일, DB 함수 current_terms_version() 과 같아야 한다.
const TERMS_VERSION = '2027-01-01';

// 85일차: 배포 버전 번호. 나중에 불러오는 스크립트 주소에도 붙여, 옛 파일이 섞이지 않게 한다(node bump-version.js 로 올림)
const ASSET_VERSION = '101';

// 필요할 때만 스크립트를 불러온다
function loadScript(src) {
  return new Promise(function (resolve, reject) {
    const s = document.createElement('script');
    s.src = src + (src.indexOf('?') === -1 ? '?v=' + ASSET_VERSION : '');
    s.onload = resolve;
    s.onerror = reject;
    document.head.append(s);
  });
}

// 로그인한 사용자가 현재 약관 버전에 동의한 기록이 없으면 재동의 창을 띄운다.
// 확인 자체가 실패하면(네트워크 문제 등) 사용을 막지 않고 조용히 넘어간다.
async function maybeAskTermsConsent(userId) {
  const page = window.location.pathname.split('/').pop();
  if (page === 'terms.html' || page === 'privacy.html') return;
  try {
    const { data, error } = await db
      .from('user_consents')
      .select('terms_version')
      .eq('user_id', userId)
      .eq('terms_version', TERMS_VERSION)
      .limit(1);
    if (error) {
      console.error(error);
      return;
    }
    if (data && data.length > 0) return;
    if (typeof t !== 'function') await loadScript('i18n.js');
    if (typeof showConsentModal !== 'function') await loadScript('consent.js');
    showConsentModal();
  } catch (e) {
    console.error(e);
  }
}

// 회원가입 창 열기: 번역 도우미와 가입 창 스크립트가 없으면 불러온 뒤 연다
async function openSignup() {
  try {
    if (typeof t !== 'function') await loadScript('i18n.js');
    if (typeof showSignupModal !== 'function') await loadScript('signup-modal.js');
    showSignupModal();
  } catch (e) {
    window.location.href = 'login.html';
  }
}

// 로그인 창 열기. next 가 있으면 로그인한 뒤 그 주소로 가고, 없으면 지금 화면을 새로고침한다.
// 로그인 화면(login.html)에서는 창을 또 띄우지 않고 이메일 칸으로 커서만 옮긴다.
async function openLogin(next, reason) {
  if (window.location.pathname.endsWith('login.html')) {
    const emailInput = document.getElementById('email');
    if (emailInput) emailInput.focus();
    return;
  }
  try {
    if (typeof t !== 'function') await loadScript('i18n.js');
    if (typeof showLoginModal !== 'function') await loadScript('login-modal.js');
    showLoginModal(next, reason);
  } catch (e) {
    window.location.href = 'login.html';
  }
}

// 창(모달)을 닫을 때 서서히 사라지게 한 뒤 지운다. 기기의 "동작 줄이기" 설정이 켜져 있으면 바로 지운다.
function removeOverlay(overlay, done) {
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let finished = false;
  function end() {
    if (finished) return;
    finished = true;
    overlay.remove();
    if (done) done();
  }
  if (reduce) {
    end();
    return;
  }
  overlay.classList.add('closing');
  overlay.addEventListener('animationend', end);
  setTimeout(end, 300);
}

// 번역 도우미(t)가 없는 환경에서도 영어 문구로 동작하게 한다
function tt(key, fallback, vars) {
  return typeof t === 'function' ? t(key, vars) : fallback;
}

// ---------- 아이콘 ----------
// 직접 그린 단순한 선 그림(SVG)이다. 글자 이모지와 달리 어떤 기기에서도 모양이 같다.
const NAV_ICONS = {
  search: [['circle', { cx: 11, cy: 11, r: 6.5 }], ['path', { d: 'M16 16l5 5' }]],
  pen: [['path', { d: 'M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z' }], ['path', { d: 'M14.5 6.5l3 3' }]],
  user: [['circle', { cx: 12, cy: 8, r: 4 }], ['path', { d: 'M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7' }]],
  comment: [['path', { d: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4 4v-4H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z' }]],
  heart: [['path', { d: 'M12 21C5 16.5 2.5 12.5 2.5 9a5 5 0 0 1 9.5-2.2A5 5 0 0 1 21.5 9c0 3.5-2.5 7.5-9.5 12z' }]],
  bell: [['path', { d: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z' }], ['path', { d: 'M10 20.5a2 2 0 0 0 4 0' }]],
  eye: [['path', { d: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z' }], ['circle', { cx: 12, cy: 12, r: 3 }]],
  eyeOff: [['path', { d: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z' }], ['circle', { cx: 12, cy: 12, r: 3 }], ['path', { d: 'M4 4l16 16' }]],
  camera: [['path', { d: 'M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z' }], ['circle', { cx: 12, cy: 13.5, r: 3.5 }]],
  image: [['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }], ['circle', { cx: 8.5, cy: 9.5, r: 1.5 }], ['path', { d: 'M21 16l-5-5-9 9' }]],
};

function navIcon(name, size) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const attrs = {
    viewBox: '0 0 24 24',
    width: String(size || 22),
    height: String(size || 22),
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  };
  Object.keys(attrs).forEach(function (k) { svg.setAttribute(k, attrs[k]); });
  NAV_ICONS[name].forEach(function (shape) {
    const el = document.createElementNS(ns, shape[0]);
    Object.keys(shape[1]).forEach(function (k) { el.setAttribute(k, shape[1][k]); });
    svg.append(el);
  });
  return svg;
}

// ---------- 99일차: 아이디(@username) ----------
// 아이디 규칙(서버와 같음): 영어 소문자·숫자·.·_ 3~20자, 마침표로 시작·끝·연속 불가
const USERNAME_RE = /^[a-z0-9._]{3,20}$/;
const USERNAME_RESERVED = ['tidnote', 'admin', 'administrator', 'root', 'system', 'support', 'help', 'official',
  'operator', 'staff', 'moderator', 'mod', 'manager', 'security', 'null', 'undefined',
  'me', 'settings', 'login', 'signup', 'api', 'www', 'mail', 'about', 'terms', 'privacy',
  'policy', 'report', 'notice', 'everyone'];

// 아이디 줄(@아이디). 아이디가 없으면(SQL 실행 전) null
function usernameLine(username, cls) {
  if (!username) return null;
  const p = document.createElement('p');
  p.className = cls || 'person-username';
  p.textContent = '@' + username;
  return p;
}

// profiles 읽기: 아이디 칸이 아직 없으면(SQL 실행 전, 42703) 아이디 없이 다시 읽는다
// extra: 아이디와 함께 읽을 99일차 칸(기본 ', username')
async function selectProfilesWithUsername(cols, build, extra) {
  let res = await build(db.from('profiles').select(cols + (extra || ', username')));
  if (res.error && res.error.code === '42703') res = await build(db.from('profiles').select(cols));
  return res;
}

// ---------- 96일차: 비밀번호 칸 오른쪽 눈 아이콘(네이버처럼). 누르면 보이기 ↔ 숨기기 ----------
// 페이지에 있는 비밀번호 칸과 나중에 생기는 칸(로그인·회원가입 창)에 자동으로 붙는다.
function addPasswordToggle(input) {
  if (!input || input.dataset.pwToggle || !input.parentNode) return;
  input.dataset.pwToggle = '1';
  const wrap = document.createElement('span');
  wrap.className = 'pw-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.append(input);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pw-eye';
  if (input.id) btn.setAttribute('aria-controls', input.id);
  function paint() {
    const shown = input.type === 'text';
    btn.replaceChildren(navIcon(shown ? 'eyeOff' : 'eye', 20));
    btn.setAttribute('aria-pressed', shown ? 'true' : 'false');
    const label = shown ? tt('pw.hide_one', 'Hide password') : tt('pw.show_one', 'Show password');
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
  btn.addEventListener('click', function () {
    input.type = input.type === 'password' ? 'text' : 'password';
    paint();
    input.focus();
  });
  input.addEventListener('tidnote:pw-hide', function () {
    input.type = 'password';
    paint();
  });
  paint();
  wrap.append(btn);
}
// 저장한 뒤 등에서 보이게 해 둔 비밀번호를 다시 숨긴다
function hidePasswords(root) {
  (root || document).querySelectorAll('input[data-pw-toggle]').forEach(function (input) {
    input.dispatchEvent(new Event('tidnote:pw-hide'));
  });
}
(function () {
  function scan(root) {
    if (root.matches && root.matches('input[type="password"]')) addPasswordToggle(root);
    if (root.querySelectorAll) root.querySelectorAll('input[type="password"]').forEach(addPasswordToggle);
  }
  scan(document);
  if (window.MutationObserver) {
    new MutationObserver(function (list) {
      list.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) scan(n); }); });
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
})();

// 아이콘만 있는 링크. 글자가 없으므로 이름표(aria-label)와 말풍선(title)을 꼭 붙인다
function makeIconLink(href, icon, label) {
  const a = document.createElement('a');
  a.className = 'icon-btn';
  a.href = href;
  a.setAttribute('aria-label', label);
  a.title = label;
  a.append(navIcon(icon));
  return a;
}

// ---------- 가운데 검색창: [글 제목 | 닉네임 | 해시태그] 선택 + 입력칸 + 돋보기 버튼 ----------
// 71일차: 해시태그를 고르면 입력칸 앞에 # 이 고정되고, 스페이스를 두 번 누르면 " #" 이 붙어 태그를 하나 더 쓸 수 있다.

// "여행 #맛집, 카페" → ['여행', '맛집', '카페'] (최대 5개, 각 20자, 영문은 소문자)
function parseSearchTags(text) {
  const out = [];
  String(text || '').split(/[\s#,]+/).forEach(function (raw) {
    const tag = Array.from(raw).slice(0, 20).join('').toLowerCase();
    if (tag && out.indexOf(tag) === -1 && out.length < 5) out.push(tag);
  });
  return out;
}

function renderSearch() {
  const h1 = document.querySelector('header h1');
  if (!h1 || document.getElementById('header-search')) return;

  const pageName = window.location.pathname.split('/').pop() || 'index.html';
  const onPeople = pageName === 'people.html';
  const onHome = pageName === 'index.html';
  const params = new URLSearchParams(window.location.search);
  const tagParam = onHome ? parseSearchTags((params.get('tag') || '').replace(/,/g, ' ')) : [];

  const form = document.createElement('form');
  form.id = 'header-search';
  form.className = 'header-search';
  form.setAttribute('role', 'search');

  const select = document.createElement('select');
  select.setAttribute('aria-label', tt('search.type_label', 'Search type'));
  [['post', tt('search.type_post', 'Post title')], ['person', tt('search.type_person', 'Name/username')], ['tag', tt('search.type_tag', 'Hashtag')]].forEach(function (o) {
    const opt = document.createElement('option');
    opt.value = o[0];
    opt.textContent = o[1];
    select.append(opt);
  });
  select.value = onPeople ? 'person' : tagParam.length ? 'tag' : 'post';

  const hash = document.createElement('span');
  hash.className = 'search-hash';
  hash.textContent = '#';
  hash.setAttribute('aria-hidden', 'true');

  const input = document.createElement('input');
  input.type = 'search';
  input.name = 'q';
  input.maxLength = 120;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', tt('search.label', 'Search'));

  function isTag() { return select.value === 'tag'; }

  function updateMode() {
    hash.hidden = !isTag();
    form.classList.toggle('tag-mode', isTag());
    input.placeholder = select.value === 'person'
      ? tt('people.placeholder', 'Search by nickname')
      : isTag() ? tt('search.tag_ph', 'Tag (space twice for another)') : tt('blog.search_ph', 'Search post titles');
    input.setAttribute('aria-label', isTag() ? tt('search.tag_label', 'Search hashtags. Press space twice to add another tag.') : tt('search.label', 'Search'));
  }
  select.addEventListener('change', function () {
    updateMode();
    input.focus();
  });

  // 해시태그 칸: 맨 앞의 # 은 고정이므로 지우고, 스페이스 두 번은 " #" 으로 바꾼다
  input.addEventListener('input', function (e) {
    if (!isTag() || e.isComposing) return;
    let v = input.value;
    const before = v;
    v = v.replace(/^[#\s]+/, '');
    if (/ {2}$/.test(v)) {
      v = v.replace(/\s+$/, '');
      if (v && !/#$/.test(v)) v += ' #';
    }
    if (v !== before) input.value = v;
  });

  // 검색 결과 화면에서는 검색어를 입력칸에 다시 채워 둔다
  if (tagParam.length) {
    input.value = tagParam.join(' #');
  } else if (onPeople || onHome) {
    input.value = (params.get('q') || '').slice(0, 50);
  }
  updateMode();

  const button = document.createElement('button');
  button.type = 'submit';
  button.setAttribute('aria-label', tt('search.label', 'Search'));
  button.append(navIcon('search'));

  form.append(select, hash, input, button);

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (isTag()) {
      const tags = parseSearchTags(input.value);
      window.location.href = 'index.html' + (tags.length ? '?tag=' + tags.map(encodeURIComponent).join(',') : '');
      return;
    }
    const person = select.value === 'person';
    const q = input.value.trim().slice(0, person ? 20 : 50);
    const target = person ? 'people.html' : 'index.html';
    window.location.href = target + (q ? '?q=' + encodeURIComponent(q) : '');
  });

  h1.after(form);
}

// ---------- 계정 메뉴: 사람 아이콘을 누르면 펼쳐지는 목록 ----------
function buildAccountMenu(userId, pendingCount) {
  const wrap = document.createElement('div');
  wrap.className = 'account';

  const label = tt('nav.account', 'Account menu');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-btn';
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-haspopup', 'true');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'account-menu');
  button.title = label;
  button.append(navIcon('user'));

  // 받은 팔로우 요청이 있으면 아이콘에 숫자를 붙여 메뉴를 열지 않아도 보이게 한다
  if (pendingCount > 0) {
    const badge = document.createElement('span');
    badge.className = 'count-badge';
    badge.textContent = pendingCount > 9 ? '9+' : String(pendingCount);
    button.append(badge);
  }

  const menu = document.createElement('div');
  menu.id = 'account-menu';
  menu.className = 'account-menu';
  menu.hidden = true;

  function addLink(text, href) {
    const a = document.createElement('a');
    a.href = href;
    a.textContent = text;
    menu.append(a);
  }

  addLink(tt('nav.myblog', 'My Blog'), 'author.html?id=' + encodeURIComponent(userId));
  if (pendingCount > 0) {
    addLink(tt('nav.requests', 'Requests (' + pendingCount + ')', { n: pendingCount }), 'connections.html?tab=requests');
  }
  addLink(tt('nav.settings', 'Settings'), 'settings.html');

  const logout = document.createElement('button');
  logout.type = 'button';
  logout.textContent = tt('nav.logout', 'Logout');
  logout.addEventListener('click', async function () {
    try { localStorage.removeItem('tidnote_draft'); } catch (e) {}
    await db.auth.signOut();
    window.location.href = 'index.html';
  });
  menu.append(logout);

  function setOpen(open) {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  button.addEventListener('click', function (event) {
    event.stopPropagation();
    setOpen(menu.hidden);
  });
  document.addEventListener('click', function (event) {
    if (!wrap.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !menu.hidden) {
      setOpen(false);
      button.focus();
    }
  });

  wrap.append(button, menu);
  return wrap;
}

// ---------- 오른쪽 구역: 글쓰기 아이콘 + (로그인/회원가입 또는 계정 메뉴) ----------
async function renderNav() {
  const nav = document.getElementById('main-nav');
  if (!nav) return;

  const { data } = await db.auth.getSession();
  const session = data.session;

  nav.innerHTML = '';

  // 글쓰기 아이콘은 로그인 여부와 관계없이 보인다.
  // 로그아웃 상태에서 누르면 로그인 창이 뜨고, 로그인하면 글쓰기 화면으로 간다.
  // (주소를 직접 입력해 들어온 경우는 write.js가 로그인 화면으로 보낸다)
  const writeLink = makeIconLink('write.html', 'pen', tt('nav.write', 'Write'));
  if (!session) {
    writeLink.addEventListener('click', function (event) {
      event.preventDefault();
      openLogin('write.html');
    });
  }
  nav.append(writeLink);

  if (!session) {
    const login = document.createElement('a');
    login.className = 'nav-link';
    login.href = 'login.html';
    login.textContent = tt('nav.login', 'Login');
    login.addEventListener('click', function (event) {
      event.preventDefault();
      openLogin();
    });
    nav.append(login);

    const signup = document.createElement('a');
    signup.className = 'nav-cta';
    signup.href = 'login.html';
    signup.textContent = tt('nav.signup', 'Sign up');
    signup.addEventListener('click', function (event) {
      event.preventDefault();
      openSignup();
    });
    nav.append(signup);
    return;
  }

  maybeAskTermsConsent(session.user.id);

  const { count: pendingCount } = await db
    .from('follows')
    .select('follower_id', { count: 'exact', head: true })
    .eq('following_id', session.user.id)
    .eq('status', 'pending');

  nav.append(buildNotifBell());
  nav.append(buildAccountMenu(session.user.id, pendingCount || 0));
  refreshNotifBadge();
  applyAccountFlags();
  // 화면을 보고 있는 동안 1분마다 새 알림 수를 확인한다
  setInterval(function () {
    if (document.visibilityState === 'visible') refreshNotifBadge();
  }, 60000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') refreshNotifBadge();
  });
}

// ---------- 87일차: 내 계정 상태(관리자 메뉴, 이용 제한 안내 띠) ----------
// DB 함수 my_account_flags 는 로그인한 사람 자신의 상태만 돌려준다. 함수가 아직 없으면(SQL 실행 전) 아무것도 하지 않는다.
async function applyAccountFlags() {
  let flags = null;
  try {
    const { data, error } = await db.rpc('my_account_flags');
    if (!error) flags = data;
  } catch (e) {}
  if (!flags) return;

  if (flags.admin) {
    const menu = document.getElementById('account-menu');
    const settingsLink = menu && menu.querySelector('a[href="settings.html"]');
    if (menu && !menu.querySelector('.admin-link')) {
      const a = document.createElement('a');
      a.href = 'admin.html';
      a.className = 'admin-link';
      a.textContent = tt('nav.admin', 'Admin');
      if (settingsLink) settingsLink.before(a);
      else menu.prepend(a);
    }
  }

  if (flags.suspended && typeof t === 'function' && !document.querySelector('.suspend-banner')) {
    const main = document.querySelector('main');
    if (!main) return;
    const box = document.createElement('div');
    box.className = 'suspend-banner';
    box.setAttribute('role', 'status');
    const title = document.createElement('strong');
    title.textContent = t('suspend.title');
    const text = document.createElement('p');
    text.textContent = flags.until
      ? t('suspend.body', { until: new Date(flags.until).toLocaleString(typeof dateLocale === 'function' ? dateLocale() : undefined, { dateStyle: 'medium', timeStyle: 'short' }) })
      : t('suspend.body_forever');
    box.append(title, text);
    if (flags.reason) {
      const reason = document.createElement('p');
      reason.textContent = t('suspend.reason', { reason: flags.reason });
      box.append(reason);
    }
    const help = document.createElement('p');
    const link = document.createElement('a');
    link.href = 'settings.html?tab=about&item=feedback';
    link.textContent = t('suspend.contact');
    help.append(link);
    box.append(help);
    main.prepend(box);
  }
}

// ---------- 68일차: 알림 종 아이콘 + 안 읽은 알림 수 ----------
function buildNotifBell() {
  const a = makeIconLink('notifications.html', 'bell', tt('nav.notifications', 'Notifications'));
  a.id = 'notif-bell';
  if (window.location.pathname.endsWith('notifications.html')) a.setAttribute('aria-current', 'page');
  return a;
}

async function refreshNotifBadge() {
  const bell = document.getElementById('notif-bell');
  if (!bell) return;
  let n = 0;
  try {
    const { count, error } = await db
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .is('read_at', null);
    if (!error) n = count || 0;
  } catch (e) {}
  let badge = bell.querySelector('.count-badge');
  if (n > 0) {
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'count-badge';
      bell.append(badge);
    }
    badge.textContent = n > 9 ? '9+' : String(n);
  } else if (badge) {
    badge.remove();
  }
  const label = tt('nav.notifications', 'Notifications') + (n > 0 ? ' (' + n + ')' : '');
  bell.setAttribute('aria-label', label);
  bell.title = label;
}

renderNav();

function renderFooter() {
  const footer = document.querySelector('footer');
  if (!footer) return;

  const links = document.createElement('p');
  links.className = 'footer-links';

  [
    { text: tt('footer.terms', 'Terms'), href: 'terms.html' },
    { text: tt('footer.policy', 'Community Guidelines'), href: 'policy.html' },
    { text: tt('footer.privacy', 'Privacy'), href: 'privacy.html', strong: true }, // 개인정보처리방침은 눈에 띄게(관행)
    { text: tt('footer.rights', 'Rights requests'), href: 'rights.html' },
    { text: tt('footer.report', 'Report'), href: 'report.html' },
    { text: tt('footer.help', 'Help'), href: 'help.html' },
  ].forEach((item, index) => {
    if (index > 0) links.append(' · ');
    const a = document.createElement('a');
    a.href = item.href;
    if (item.strong) {
      const b = document.createElement('strong');
      b.textContent = item.text;
      a.append(b);
    } else {
      a.textContent = item.text;
    }
    if (location.pathname.endsWith('/' + item.href)) a.setAttribute('aria-current', 'page');
    links.append(a);
  });

  footer.append(links);
  // 언어는 설정 > 언어에서 바꾼다(57일차: 바닥글의 언어 전환은 뺌)
}

renderFooter();

function renderBrand() {
  const h1 = document.querySelector('header h1');
  if (!h1) return;

  const link = document.createElement('a');
  link.href = 'index.html';
  link.className = 'brand';

  const img = document.createElement('img');
  img.src = 'logo-96.png';
  img.alt = '';
  img.width = 36;
  img.height = 36;

  const name = document.createElement('span');
  name.textContent = 'Tidnote';

  link.append(img, name);
  h1.textContent = '';
  h1.append(link);
}

renderBrand();
renderSearch();
renderAppBack();
renderSettingsBack();
registerServiceWorker();

// ---------- 83일차: 설정 > 정보에서 들어온 페이지(도움말·신고·약관·방침)에 "‹ 정보" 뒤로 가기 ----------
function renderSettingsBack() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('from') !== 'settings') return;
  const main = document.querySelector('main');
  if (!main || main.querySelector('.settings-back')) return;
  const tabs = { about: 'settings.menu_about', account: 'settings.menu_account', privacy: 'settings.menu_privacy', activity: 'activity.menu', security: 'settings.menu_security' };
  // 이 페이지들은 번역 파일(i18n.js)을 불러오지 않으므로 이름을 직접 둔다(사이트 언어 규칙과 같게)
  const names = {
    ko: { about: '정보', account: '계정', privacy: '개인정보 보호', activity: '내 활동', security: '보안' },
    en: { about: 'About', account: 'Account', privacy: 'Privacy', activity: 'Your activity', security: 'Security' },
  };
  let lang = '';
  try { lang = localStorage.getItem('tidnote_lang') || ''; } catch (e) {}
  if (lang !== 'ko' && lang !== 'en') lang = (navigator.language || 'en').toLowerCase().indexOf('ko') === 0 ? 'ko' : 'en';
  const tab = tabs[params.get('tab')] ? params.get('tab') : 'about';
  const a = document.createElement('a');
  a.className = 'settings-back page-settings-back';
  a.href = 'settings.html?tab=' + tab;
  a.textContent = '‹ ' + (typeof t === 'function' ? t(tabs[tab]) : names[lang][tab]);
  main.prepend(a);
}

// ---------- 76일차: 홈 화면에 설치한 앱(PWA)으로 열었을 때 ----------
// 앱처럼 열면 주소창과 뒤로 단추가 없으므로, 메인이 아닌 화면에서는 로고 앞에 "‹" 뒤로 단추를 둔다.
function isStandaloneApp() {
  return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
}

function renderAppBack() {
  if (!isStandaloneApp()) return;
  const h1 = document.querySelector('header h1');
  const page = window.location.pathname.split('/').pop() || 'index.html';
  if (!h1 || page === 'index.html' || h1.querySelector('.app-back')) return;
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'icon-btn app-back';
  back.setAttribute('aria-label', tt('nav.back', 'Back'));
  back.title = tt('nav.back', 'Back');
  back.textContent = '‹';
  back.addEventListener('click', function () {
    if (window.history.length > 1) window.history.back();
    else window.location.href = 'index.html';
  });
  h1.prepend(back);
}

// 서비스 워커: 홈 화면 설치에 필요하다. 사이트 파일은 저장하지 않고, 오프라인 안내만 한다(sw.js)
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || window.location.protocol !== 'https:') return;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function (e) { console.error(e); });
  });
}
