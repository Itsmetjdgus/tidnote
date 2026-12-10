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

  // 99일차: 닉네임과 아이디 둘 다에서 찾는다. @로 시작하면 아이디만
  // 아이디는 허용 글자(a-z 0-9 . _)만 있어 원래 입력(rawQuery)을 그대로 쓴다. _ 는 ilike 에서 한 글자 대신이므로 \_ 로
  const handle = rawQuery.trim().toLowerCase().replace(/^@/, '');
  const byHandle = /^[a-z0-9._]{2,20}$/.test(handle);
  const onlyHandle = rawQuery.trim().charAt(0) === '@';
  const results = await Promise.all([
    onlyHandle ? { data: [] } : selectProfilesWithUsername('id, nickname, bio, avatar_path', function (q) {
      return q.ilike('nickname', '%' + keyword + '%').limit(50);
    }),
    byHandle ? db.from('profiles').select('id, nickname, bio, avatar_path, username').ilike('username', '%' + handle.replace(/_/g, '\\_') + '%').limit(50) : { data: [] },
  ]);
  const error = results[0].error || (onlyHandle ? results[1].error : null);
  const seen = {};
  const data = [];
  results.forEach(function (r) {
    (r.data || []).forEach(function (p) {
      if (seen[p.id]) return;
      seen[p.id] = true;
      data.push(p);
    });
  });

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
  function rankOf(text, word) {
    const n = (text || '').toLowerCase();
    if (!n) return 3;
    if (n === word) return 0;
    if (n.startsWith(word)) return 1;
    return 2;
  }
  function rank(person) {
    return Math.min(rankOf(person.nickname, lower), rankOf(person.username, handle));
  }
  visible.sort(function (a, b) {
    return rank(a) - rank(b) || a.nickname.localeCompare(b.nickname);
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
    const handleLine = usernameLine(person.username);
    if (handleLine) info.append(handleLine);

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
