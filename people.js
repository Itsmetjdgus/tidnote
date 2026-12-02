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
      actions.append(createFollowButton(person, session)); // 88일차: follow-button.js 로 옮김(홈 사이드바와 같이 씀)
      row.append(card, actions);
      list.append(row);
    });
  }
})();
