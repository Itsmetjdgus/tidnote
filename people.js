// 닉네임 검색: 부분 일치, 대소문자 무시, 정확히 일치하는 사람을 맨 위로
(async function () {
  const list = document.getElementById('people-list');
  const MAX_SHOWN = 20;

  const rawQuery = (new URLSearchParams(location.search).get('q') || '').slice(0, 20);
  // feed.js와 같은 방식으로 특수문자를 제거한다(% _ 등은 검색 패턴을 깨뜨림)
  const keyword = rawQuery.replace(/[%_,()*\\]/g, ' ').trim();

  list.textContent = '';

  function note(text) {
    const p = document.createElement('p');
    p.className = 'state-message';
    p.textContent = text;
    list.append(p);
  }

  if (!rawQuery.trim()) {
    await renderSuggestions();
    return;
  }
  if (keyword.length < 2) {
    note(t('people.too_short'));
    return;
  }

  const { data: sessionData } = await db.auth.getSession();
  const myId = sessionData.session ? sessionData.session.user.id : null;

  const { data, error } = await db
    .from('profiles')
        .select('id, nickname, bio, avatar_path')
    .ilike('nickname', '%' + keyword + '%')
    .limit(50);

  if (error) {
    note(t('people.error'));
    return;
  }
    // 차단 관계인 사람(내가 차단 + 나를 차단)은 결과에서 뺀다. 로그아웃이면 빈 배열.
  const hidden = myId ? await getHiddenIds() : [];
  const visible = (data || []).filter(function (p) {
    return hidden.indexOf(p.id) === -1;
  });

  if (visible.length === 0) {
    note(t('people.none'));
    return;
  }

  const lower = keyword.toLowerCase();
  function rank(nickname) {
    const n = nickname.toLowerCase();
    if (n === lower) return 0;
    if (n.startsWith(lower)) return 1;
    return 2;
  }
  visible.sort(function (a, b) {
    return rank(a.nickname) - rank(b.nickname) || a.nickname.localeCompare(b.nickname);
  });

  visible.slice(0, MAX_SHOWN).forEach(function (person) {
    const card = document.createElement('a');
    card.className = 'person-card';
    card.href = 'author.html?id=' + encodeURIComponent(person.id);

       const avatar = createAvatar(person.nickname, person.avatar_path, true);

    const info = document.createElement('div');

    const name = document.createElement('p');
    name.className = 'person-name';
    name.textContent = person.nickname + (person.id === myId ? ' (' + t('people.you') + ')' : '');
    info.append(name);

    if (person.bio) {
      const bio = document.createElement('p');
      bio.className = 'person-bio';
      bio.textContent = person.bio;
      info.append(bio);
    }

    card.append(avatar, info);
    list.append(card);
  });

  if (visible.length > MAX_SHOWN) note(t('people.more_hint'));

  // ---- 82일차: 검색어가 없을 때 "회원님을 위한 추천" (최대 30명) ----
  async function renderSuggestions() {
    const { data: sessionData } = await db.auth.getSession();
    const session = sessionData.session;

    const heading = document.createElement('h3');
    heading.className = 'suggest-title';
    heading.textContent = t('suggest.title');
    list.append(heading);

    const { data, error } = await db.rpc('get_suggested_people', { p_limit: 30 });
    if (error || !data || data.length === 0) {
      if (error) console.error(error);
      note(t('people.prompt')); // 추천을 못 받으면 예전 안내 문구
      return;
    }

    data.forEach(function (person) {
      const row = document.createElement('div');
      row.className = 'person-row suggest-row';

      const card = document.createElement('a');
      card.className = 'person-card';
      card.href = 'author.html?id=' + encodeURIComponent(person.id);
      const info = document.createElement('div');
      info.className = 'suggest-info';
      const name = document.createElement('p');
      name.className = 'person-name';
      name.textContent = person.nickname;
      info.append(name);
      if (person.bio) {
        const bio = document.createElement('p');
        bio.className = 'person-bio';
        bio.textContent = person.bio;
        info.append(bio);
      }
      const why = document.createElement('p');
      why.className = 'suggest-reason';
      why.textContent = t('suggest.r_' + (['follows_you', 'mutual', 'similar', 'active', 'new'].indexOf(person.reason) !== -1 ? person.reason : 'member'));
      info.append(why);
      card.append(createAvatar(person.nickname, person.avatar_path, true), info);

      const actions = document.createElement('div');
      actions.className = 'person-actions';
      actions.append(followButton(person, session));
      row.append(card, actions);
      list.append(row);
    });
  }

  // 팔로우 단추: 누르면 팔로우(비공개 계정이면 요청), 다시 누르면 취소. 로그아웃이면 로그인 창
  function followButton(person, session) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'follow-btn';
    let state = 'none'; // none | following | requested
    function paint() {
      btn.textContent = t(state === 'none' ? (person.reason === 'follows_you' ? 'suggest.follow_back' : 'suggest.follow') : state === 'requested' ? 'conn.requested' : 'suggest.following');
      btn.classList.toggle('secondary', state !== 'none');
      btn.setAttribute('aria-pressed', state === 'none' ? 'false' : 'true');
      btn.setAttribute('aria-label', btn.textContent + ': ' + person.nickname);
    }
    paint();
    btn.addEventListener('click', async function () {
      if (!session) {
        if (typeof openLogin === 'function') openLogin();
        return;
      }
      btn.disabled = true;
      if (state === 'none') {
        const { data, error } = await db.from('follows').insert({ following_id: person.id }).select('status').maybeSingle();
        if (!error) state = data && data.status === 'pending' ? 'requested' : 'following';
        else alert(t('suggest.failed'));
      } else {
        const { error } = await db.from('follows').delete().eq('follower_id', session.user.id).eq('following_id', person.id);
        if (!error) state = 'none';
        else alert(t('suggest.failed'));
      }
      btn.disabled = false;
      paint();
    });
    return btn;
  }
})();
