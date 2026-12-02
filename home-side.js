// 88일차: PC 홈 화면 오른쪽 사이드바(폭 1100px 이상에서만). DB 변경 없이 있는 기능만 쓴다.
//   ① 내 프로필 카드 + [글쓰기]  (로그아웃: Tidnote 소개 + [가입하기] [로그인])
//   ② 오늘의 글감: 한국 날짜 기준으로 날마다 바뀌는 질문 → write.html?prompt=N
//   ③ 회원님을 위한 추천 5명 + [팔로우] (82일차 get_suggested_people), 모두 보기 → 사람 찾기
// 폰·태블릿 폭에서는 만들지도, 불러오지도 않는다(요청 낭비 방지). 창을 넓히면 그때 만든다.
const WRITING_PROMPT_COUNT = 30;

// 오늘(한국 시간)의 글감 번호 1~30
function todayPromptNumber() {
  const day = Math.floor((Date.now() + 9 * 3600 * 1000) / 86400000);
  return (day % WRITING_PROMPT_COUNT) + 1;
}

(function () {
  const aside = document.getElementById('home-side');
  if (!aside || !window.matchMedia) return;
  const wide = window.matchMedia('(min-width: 1100px)');
  let built = false;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  async function build() {
    if (built || !wide.matches) return;
    built = true;
    aside.setAttribute('aria-label', t('side.label'));
    const { data: sessionData } = await db.auth.getSession();
    const session = sessionData.session;

    const profileBox = el('section', 'side-card side-profile');
    const promptBox = el('section', 'side-card side-prompt');
    const suggestBox = el('section', 'side-card side-suggest');
    suggestBox.hidden = true;
    aside.append(profileBox, promptBox, suggestBox);
    aside.hidden = false;

    renderPrompt(promptBox, session);
    await Promise.all([renderProfile(profileBox, session), renderSuggest(suggestBox, session)]);
  }

  // ① 내 프로필 카드
  async function renderProfile(box, session) {
    if (!session) {
      box.append(el('h2', 'side-title', 'Tidnote'), el('p', 'side-text', t('side.intro')));
      const row = el('div', 'side-actions');
      const signup = el('button', 'side-btn', t('side.signup'));
      signup.type = 'button';
      signup.addEventListener('click', function () { openSignup(); });
      const login = el('button', 'side-btn secondary', t('side.login'));
      login.type = 'button';
      login.addEventListener('click', function () { openLogin(); });
      row.append(signup, login);
      box.append(row);
      return;
    }
    const me = session.user.id;
    const [{ data: profile }, { count }] = await Promise.all([
      db.from('profiles').select('nickname, avatar_path, bio').eq('id', me).maybeSingle(),
      db.from('posts').select('id', { count: 'exact', head: true }).eq('author_id', me),
    ]);
    const nickname = profile && profile.nickname ? profile.nickname : '';
    const link = el('a', 'side-me');
    link.href = 'author.html?id=' + encodeURIComponent(me);
    const info = el('span', 'side-me-info');
    info.append(el('strong', 'side-me-name', nickname), el('span', 'side-me-count', t('side.posts', { n: count || 0 })));
    link.append(createAvatar(nickname, profile ? profile.avatar_path : null, false), info);
    box.append(link);
    if (profile && profile.bio) box.append(el('p', 'side-text side-bio', profile.bio));
    const write = el('a', 'side-btn', t('side.write'));
    write.href = 'write.html';
    box.append(write);
  }

  // ② 오늘의 글감
  function renderPrompt(box, session) {
    const n = todayPromptNumber();
    const id = 'side-prompt-title';
    const title = el('h2', 'side-title', t('side.prompt_title'));
    title.id = id;
    box.setAttribute('aria-labelledby', id);
    const q = el('p', 'side-prompt-text', t('prompt.' + n));
    const go = el('a', 'side-btn', t('side.prompt_write'));
    go.href = 'write.html?prompt=' + n;
    if (!session) {
      go.addEventListener('click', function (e) {
        e.preventDefault();
        openLogin('write.html?prompt=' + n);
      });
    }
    box.append(title, q, go);
  }

  // ③ 회원님을 위한 추천 5명
  async function renderSuggest(box, session) {
    const { data, error } = await db.rpc('get_suggested_people', { p_limit: 5 });
    if (error || !data || data.length === 0) return;
    const id = 'side-suggest-title';
    const head = el('div', 'side-head');
    const title = el('h2', 'side-title', t('suggest.title'));
    title.id = id;
    const all = el('a', 'side-all', t('side.see_all'));
    all.href = 'people.html';
    head.append(title, all);
    box.setAttribute('aria-labelledby', id);
    box.append(head);
    const ul = el('ul', 'side-people');
    data.forEach(function (person) {
      const li = el('li', 'side-person');
      const card = el('a', 'side-person-card');
      card.href = 'author.html?id=' + encodeURIComponent(person.id);
      const info = el('span', 'side-person-info');
      const reason = ['follows_you', 'mutual', 'similar', 'active', 'new'].indexOf(person.reason) !== -1 ? person.reason : 'member';
      info.append(el('span', 'side-person-name', person.nickname), el('span', 'side-person-reason', t('suggest.r_' + reason)));
      card.append(createAvatar(person.nickname, person.avatar_path, true), info);
      li.append(card, createFollowButton(person, session));
      ul.append(li);
    });
    box.append(ul);
    box.hidden = false;
  }

  build();
  if (wide.addEventListener) wide.addEventListener('change', build);
})();
