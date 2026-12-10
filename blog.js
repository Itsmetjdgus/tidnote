// 93일차: 블로그(프로필) 화면. 예전 author.js · profile-header.js · follow.js 를 하나로 합쳤다.
//  - 프로필 카드: 커버 띠, 사진, 닉네임, 소개, 가입 시기, 숫자(글 · 팔로워 · 팔로잉*), 단추
//      내 블로그: [프로필 수정] [블로그 링크 복사] + 공개/비공개 표시(설정 바로가기) + 받은 팔로우 요청
//      남의 블로그: [팔로우·팔로잉·요청함] [⋯ 링크 복사 · 신고 · 차단]
//      * 팔로잉 수는 본인에게만 온다(get_follow_counts). 남의 블로그에서는 글 · 팔로워만 보인다
//  - 글쓰기 기록(본인만): 최근 16주 동안 글 쓴 날. 폰·태블릿은 한 줄로 접어 두고 "보기"로 펼친다
//  - 글 목록: 카테고리 칩(글 수) + [목록 | 사진] 전환(사진 있는 글이 있을 때만). 글이 없으면 안내(본인: 오늘의 글감)
//  - PC(1100px 이상)는 왼쪽 프로필 고정 + 오른쪽 글 목록, 그보다 좁으면 위아래로 쌓는다(CSS)
// 칩은 나중에 "내가 만든 카테고리"(네이버 블로그식)로 바꿀 수 있게 목록 만들기를 한 함수(buildChips)에 모아 둠
(async function () {
  const side = document.getElementById('blog-side');
  const tools = document.getElementById('blog-tools');
  const list = document.getElementById('author-posts');
  const heading = document.getElementById('posts-heading');
  const params = new URLSearchParams(window.location.search);
  const authorId = params.get('id');
  const authorHandle = (params.get('u') || '').replace(/^@/, '').toLowerCase(); // 99일차: author.html?u=아이디
  document.title = t('title.author');

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function note(text) {
    list.replaceChildren(el('p', 'state-message', text));
  }

  if (!authorId && !authorHandle) {
    side.replaceChildren(el('p', 'state-message', t('profile.not_found')));
    list.replaceChildren();
    return;
  }

  // ---------- 데이터 ----------
  const [{ data: profile, error }, { data: sessionData }] = await Promise.all([
    selectProfilesWithUsername('id, nickname, bio, avatar_path, is_private, created_at', function (q) {
      return (authorId ? q.eq('id', authorId) : q.eq('username', authorHandle)).maybeSingle();
    }),
    db.auth.getSession(),
  ]);
  if (error || !profile) {
    side.replaceChildren(el('p', 'state-message', t('profile.not_found')));
    list.replaceChildren();
    return;
  }
  const me = sessionData.session ? sessionData.session.user.id : null;
  const isMine = me === profile.id;
  document.title = profile.nickname + (profile.username ? ' (@' + profile.username + ')' : '') + ' - Tidnote';
  heading.textContent = t('profile.posts_of', { name: profile.nickname });

  let relation = 'none'; // 'none' | 'blocking'(내가 차단) | 'blocked'(상대가 나를 차단)
  let followStatus = null; // null | 'pending' | 'accepted'
  let pendingCount = 0;
  let counts = { followers: 0, following: null };

  const jobs = [
    db.rpc('get_follow_counts', { uid: profile.id }).then(function (r) {
      if (r.data && r.data[0]) {
        counts = {
          followers: Number(r.data[0].followers),
          following: r.data[0].following === null ? null : Number(r.data[0].following),
        };
      }
    }),
  ];
  if (me && !isMine) {
    jobs.push(getBlockRelation(profile.id).then(function (r) { relation = r; }));
    jobs.push(db.from('follows').select('status').eq('follower_id', me).eq('following_id', profile.id).maybeSingle()
      .then(function (r) { followStatus = r.data ? r.data.status : null; }));
  }
  if (isMine) {
    jobs.push(db.from('follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', me).eq('status', 'pending')
      .then(function (r) { pendingCount = r.count || 0; }));
  }
  let posts = [];
  let postsError = null;
  const POST_COLS = 'id, title, content, created_at, image_path, images, category, categories, tags, comments(count)';
  function loadPosts(cols) {
    return db.from('posts').select(cols).eq('author_id', profile.id).order('created_at', { ascending: false });
  }
  // 95일차: 내 블로그 카테고리. 표·열이 아직 없으면(SQL 실행 전) 예전처럼 공용 카테고리 칩만
  let blogCats = [];
  let blogCatsReady = false;
  async function loadBlogCats() {
    const { data, error } = await db.from('blog_categories').select('id, name, sort_order').eq('user_id', profile.id).order('sort_order').order('id');
    blogCatsReady = !error;
    blogCats = error ? [] : (data || []);
  }
  jobs.push(loadPosts(POST_COLS + ', blog_category_id').then(async function (r) {
    if (r.error && /blog_category/.test(r.error.message || '')) r = await loadPosts(POST_COLS);
    posts = r.data || [];
    postsError = r.error;
  }));
  jobs.push(loadBlogCats());
  await Promise.all(jobs);
  const startCat = new URLSearchParams(window.location.search).get('bcat');

  let suspended = false;
  if (posts.length === 0) {
    try {
      const { data } = await db.rpc('is_suspended', { p_user: profile.id });
      suspended = data === true;
    } catch (e) {}
  }

  // ---------- 프로필 카드 ----------
  function stat(value, labelKey, href) {
    const a = el(href ? 'a' : 'span', 'pcard-stat');
    if (href) a.href = href;
    a.append(el('strong', null, String(value)), el('span', null, t(labelKey)));
    return a;
  }

  function statsBox(cls) {
    const box = el('div', cls);
    box.append(stat(posts.length, 'blog.posts_label', null));
    box.append(stat(counts.followers, 'blog.followers_label', isMine ? 'connections.html?tab=followers' : null));
    if (counts.following !== null) box.append(stat(counts.following, 'blog.following_label', isMine ? 'connections.html?tab=following' : null));
    return box;
  }

  function visibilityBadge() {
    const p = el('p', 'pcard-badge-row');
    const badge = el('span', 'pcard-badge', t(profile.is_private ? 'blog.private_badge' : 'blog.public_badge') + ' · ');
    const a = el('a', null, t('blog.change'));
    a.href = 'settings.html?tab=privacy&item=visibility';
    badge.append(a);
    p.append(badge);
    return p;
  }

  async function copyLink() {
    const url = new URL('author.html?id=' + encodeURIComponent(profile.id), window.location.href).href;
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch (e) {
      ok = false;
    }
    if (typeof showToast === 'function') showToast(t(ok ? 'blog.copied' : 'blog.copy_failed'));
    else if (!ok) window.prompt(t('blog.copy_failed'), url);
  }

  function followButton() {
    const label = followStatus === 'accepted' ? 'follow.following'
      : followStatus === 'pending' ? 'follow.requested'
      : profile.is_private ? 'follow.request' : 'follow.follow';
    const b = el('button', 'side-btn' + (followStatus ? ' secondary' : ''), t(label));
    b.type = 'button';
    b.setAttribute('aria-pressed', followStatus ? 'true' : 'false');
    b.addEventListener('click', async function () {
      b.disabled = true;
      if (!followStatus) {
        const { data, error } = await db.from('follows').insert({ following_id: profile.id }).select('status').single();
        if (error && error.code !== '23505') {
          alert(t(error.message && error.message.includes('Too many') ? 'follow.too_many' : 'follow.failed_follow'));
          b.disabled = false;
          return;
        }
        followStatus = data ? data.status : 'pending';
        if (data && data.status === 'accepted') counts.followers += 1;
      } else {
        const question = followStatus === 'accepted' ? t('conn.confirm_unfollow', { name: profile.nickname }) : t('conn.confirm_cancel', { name: profile.nickname });
        if (!confirm(question)) {
          b.disabled = false;
          return;
        }
        const { error } = await db.from('follows').delete().eq('follower_id', me).eq('following_id', profile.id);
        if (error) {
          alert(t('conn.error'));
          b.disabled = false;
          return;
        }
        if (followStatus === 'accepted') {
          counts.followers = Math.max(0, counts.followers - 1);
          if (profile.is_private) {
            window.location.reload();
            return;
          }
        }
        followStatus = null;
      }
      renderCard();
    });
    return b;
  }

  function otherMenu() {
    if (typeof createDotsMenu !== 'function') return null;
    return createDotsMenu(function (item) {
      item(t('blog.copy_link'), copyLink);
      item(t('report.btn'), function () { openReportDialog('profile', profile.id); });
      item(t(relation === 'blocking' ? 'block.unblock' : 'block.block'), async function () {
        const isUnblock = relation === 'blocking';
        if (!confirm(t(isUnblock ? 'block.confirm_unblock' : 'block.confirm_block', { name: profile.nickname }))) return;
        const ok = isUnblock ? await unblockUser(profile.id) : await blockUser(profile.id);
        if (!ok) {
          alert(t('block.error'));
          return;
        }
        window.location.reload();
      }, relation !== 'blocking');
    }, 'pcard-menu', t('blog.more'));
  }

  function renderCard() {
    const card = el('section', 'pcard');
    card.setAttribute('aria-label', t('blog.card_label'));
    card.append(el('div', 'pcard-cover'));
    const body = el('div', 'pcard-body');
    const top = el('div', 'pcard-top');
    top.append(createAvatar(profile.nickname, profile.avatar_path, false, true));
    top.append(statsBox('pcard-stats-inline'));
    body.append(top);

    body.append(el('h2', 'pcard-name', profile.nickname));
    const handleLine = usernameLine(profile.username, 'pcard-username');
    if (handleLine) body.append(handleLine);
    if (profile.bio) body.append(el('p', 'pcard-bio', profile.bio));
    else if (isMine) body.append(el('p', 'pcard-bio pcard-bio-empty', t('profile.no_bio')));
    if (profile.created_at) {
      const since = new Date(profile.created_at).toLocaleDateString(dateLocale(), { year: 'numeric', month: 'long' });
      body.append(el('p', 'pcard-since', t('blog.since', { date: since })));
    }
    if (isMine) body.append(visibilityBadge());
    else if (profile.is_private) {
      const row = el('p', 'pcard-badge-row');
      row.append(el('span', 'pcard-badge', t('blog.private_badge')));
      body.append(row);
    }

    body.append(statsBox('pcard-stats'));

    const actions = el('div', 'pcard-actions');
    if (isMine) {
      const edit = el('button', 'side-btn', t('profile.edit'));
      edit.type = 'button';
      edit.addEventListener('click', renderEdit);
      const copy = el('button', 'side-btn secondary', t('blog.copy_link'));
      copy.type = 'button';
      copy.addEventListener('click', copyLink);
      actions.append(edit, copy);
    } else if (me && relation === 'blocked') {
      actions.append(el('p', 'state-message', t('block.unavailable')));
    } else if (me) {
      if (relation !== 'blocking') actions.append(followButton());
      const menu = otherMenu();
      if (menu) actions.append(menu);
    }
    if (actions.childNodes.length) body.append(actions);

    if (isMine && pendingCount > 0) {
      const req = el('a', 'pcard-requests', t('blog.requests', { n: pendingCount }));
      req.href = 'connections.html?tab=requests';
      body.append(req);
    }
    card.append(body);

    const parts = [card];
    if (isMine) parts.push(...renderStreak());
    side.replaceChildren(...parts);
  }

  // ---------- 프로필 수정 (예전 profile-header.js 와 같은 동작) ----------
  const MAX_INPUT_SIZE = 15 * 1024 * 1024;
  const TYPES = { 'image/jpeg': true, 'image/png': true, 'image/webp': true };

  function renderEdit() {
    let newFile = null;
    let removePhoto = false;
    const initial = (profile.nickname || '?').charAt(0).toUpperCase();
    const card = el('section', 'pcard pcard-editing');
    const form = el('div', 'profile-edit pcard-body');
    form.append(el('h2', 'pcard-name', t('profile.edit')));

    const photoLabel = el('label', null, t('profile.photo_label'));
    photoLabel.setAttribute('for', 'avatar-input');
    const preview = createAvatar(profile.nickname, profile.avatar_path, false);
    const fileInput = el('input');
    fileInput.type = 'file';
    fileInput.id = 'avatar-input';
    fileInput.accept = 'image/jpeg,image/png,image/webp';
    // 98일차: 휴대폰에서는 카메라(앞쪽)·앨범 중 고르게 한다
    if (typeof enhancePhotoInput === 'function') enhancePhotoInput(fileInput, { facing: 'user', title: t('photo.sheet_title_avatar') });
    const msg = el('p', 'state-message');
    msg.setAttribute('role', 'status');
    fileInput.addEventListener('change', function () {
      msg.textContent = '';
      const f = (fileInput.photoFiles || fileInput.files)[0];
      fileInput.photoFiles = null;
      if (!f) return;
      if (!TYPES[f.type]) {
        msg.textContent = t('profile.photo_type');
        fileInput.value = '';
        return;
      }
      if (f.size > MAX_INPUT_SIZE) {
        msg.textContent = t('profile.photo_size');
        fileInput.value = '';
        return;
      }
      newFile = f;
      removePhoto = false;
      preview.textContent = '';
      const img = el('img');
      img.src = URL.createObjectURL(f);
      img.alt = '';
      preview.append(img);
    });
    const removeBtn = el('button', 'side-btn secondary', t('profile.photo_remove'));
    removeBtn.type = 'button';
    removeBtn.hidden = !profile.avatar_path;
    removeBtn.addEventListener('click', function () {
      removePhoto = true;
      newFile = null;
      fileInput.value = '';
      preview.textContent = initial;
    });

    const bioLabel = el('label', null, t('profile.bio_label'));
    bioLabel.setAttribute('for', 'bio-input');
    const input = el('textarea');
    input.id = 'bio-input';
    input.maxLength = 100;
    input.rows = 3;
    input.value = profile.bio || '';
    const counter = el('p', 'state-message');
    function updateCounter() { counter.textContent = t('profile.counter', { n: input.value.length }); }
    updateCounter();
    input.addEventListener('input', updateCounter);
    const help = el('p', 'state-message', t('profile.bio_help'));

    const save = el('button', 'side-btn', t('profile.save'));
    save.type = 'button';
    save.addEventListener('click', async function () {
      save.disabled = true;
      msg.textContent = t('profile.saving');
      const fields = { bio: input.value.trim() };
      const oldPath = profile.avatar_path;
      let uploadedPath = null;
      if (newFile) {
        let blob = null;
        try {
          blob = await resizeSquare(newFile, 512, 0.85);
        } catch (e) {
          blob = null;
        }
        if (!blob) {
          msg.textContent = t('profile.photo_failed');
          save.disabled = false;
          return;
        }
        uploadedPath = me + '/' + Date.now() + '.jpg';
        const { error: upErr } = await db.storage.from('avatars').upload(uploadedPath, blob, { contentType: 'image/jpeg' });
        if (upErr) {
          msg.textContent = t('profile.photo_failed');
          save.disabled = false;
          return;
        }
        fields.avatar_path = uploadedPath;
      } else if (removePhoto) {
        fields.avatar_path = null;
      }
      const { data: updated, error: updateErr } = await db.from('profiles').update(fields).eq('id', profile.id).select('bio, avatar_path').maybeSingle();
      if (updateErr || !updated) {
        if (uploadedPath) await db.storage.from('avatars').remove([uploadedPath]);
        msg.textContent = t('profile.save_failed');
        save.disabled = false;
        return;
      }
      if (oldPath && oldPath !== updated.avatar_path) await db.storage.from('avatars').remove([oldPath]);
      profile.bio = updated.bio;
      profile.avatar_path = updated.avatar_path;
      renderCard();
    });
    const cancel = el('button', 'side-btn secondary', t('profile.cancel'));
    cancel.type = 'button';
    cancel.addEventListener('click', renderCard);
    const row = el('div', 'pcard-actions');
    row.append(save, cancel);

    const photoRow = el('div', 'profile-edit-photo');
    photoRow.append(preview, removeBtn);
    form.append(photoLabel, photoRow, fileInput, bioLabel, input, counter, help, msg, row);
    card.append(form);
    side.replaceChildren(card);
    input.focus();
  }

  // ---------- 글쓰기 기록(본인만) ----------
  const WEEKS = 16;
  function kstDay(d) {
    return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  }
  function renderStreak() {
    const perDay = {};
    posts.forEach(function (p) {
      const k = kstDay(new Date(p.created_at));
      perDay[k] = (perDay[k] || 0) + 1;
    });
    const today = new Date();
    const todayKey = kstDay(today);
    const todayDow = new Date(todayKey + 'T00:00:00Z').getUTCDay(); // 0=일
    const start = new Date(Date.parse(todayKey + 'T00:00:00Z') - ((WEEKS - 1) * 7 + todayDow) * 86400000);
    let written = 0;
    const grid = el('div', 'streak-grid');
    grid.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < WEEKS * 7; i++) {
      const d = new Date(start.getTime() + i * 86400000);
      const key = d.toISOString().slice(0, 10);
      const cell = el('i');
      if (key > todayKey) cell.className = 'future';
      else {
        const n = perDay[key] || 0;
        if (n > 0) {
          written++;
          cell.className = n >= 3 ? 'l4' : n === 2 ? 'l3' : 'l2';
        }
      }
      grid.append(cell);
    }
    // 연속: 오늘(없으면 어제)부터 거꾸로
    let run = 0;
    let cursor = Date.parse(todayKey + 'T00:00:00Z');
    if (!perDay[todayKey]) cursor -= 86400000;
    while (perDay[new Date(cursor).toISOString().slice(0, 10)]) {
      run++;
      cursor -= 86400000;
    }

    const summaryText = written === 0 ? t('streak.none') : t('streak.summary', { days: written }) + (run > 1 ? t('streak.run', { n: run }) : '');
    const card = el('section', 'pcard streak-card');
    const title = el('h3', null, t('streak.title'));
    title.id = 'streak-title';
    card.setAttribute('aria-labelledby', 'streak-title');
    const legend = el('div', 'streak-legend');
    legend.setAttribute('aria-hidden', 'true');
    legend.append(t('streak.less') + ' ');
    ['l0', 'l2', 'l3', 'l4'].forEach(function (c) { legend.append(el('i', 'streak-dot ' + c)); });
    legend.append(' ' + t('streak.more'));
    card.append(title, el('p', 'streak-summary', summaryText), grid, legend);

    // 폰·태블릿: 한 줄로 접어 둔다
    const fold = el('button', 'streak-fold');
    fold.type = 'button';
    fold.setAttribute('aria-expanded', 'false');
    fold.setAttribute('aria-controls', 'streak-card');
    card.id = 'streak-card';
    const left = el('span', null, '✍️ ' + (written === 0 ? t('streak.title') : t('streak.fold', { days: written })));
    const right = el('span', 'streak-fold-toggle', t('streak.show') + ' ›');
    fold.append(left, right);
    fold.addEventListener('click', function () {
      const open = !card.classList.contains('open');
      card.classList.toggle('open', open);
      fold.setAttribute('aria-expanded', open ? 'true' : 'false');
      right.textContent = open ? t('streak.hide') + ' ‹' : t('streak.show') + ' ›';
    });
    return [fold, card];
  }

  // ---------- 글 목록: 칩 + 목록/사진 ----------
  let activeCat = startCat ? 'bc:' + startCat : 'all';
  let view = 'list';
  function filtered() {
    if (activeCat === 'all') return posts;
    if (activeCat === 'none') return posts.filter(function (p) { return !p.blog_category_id; });
    if (activeCat.indexOf('bc:') === 0) {
      const id = Number(activeCat.slice(3));
      return posts.filter(function (p) { return p.blog_category_id === id; });
    }
    return posts.filter(function (p) { return postCategories(p).indexOf(activeCat) !== -1; });
  }
  // 칩 목록: [{ key, label, count }]
  // 95일차: 내가 만든 카테고리가 있으면 그것(+ 미분류), 없으면 공용 카테고리. 남의 블로그에서는 글이 있는 카테고리만
  function buildChips() {
    if (blogCats.length > 0) {
      const countBy = {};
      let none = 0;
      posts.forEach(function (p) {
        if (p.blog_category_id) countBy[p.blog_category_id] = (countBy[p.blog_category_id] || 0) + 1;
        else none++;
      });
      const out = [{ key: 'all', label: t('blog.all'), count: posts.length }];
      blogCats.forEach(function (c) {
        if (isMine || countBy[c.id]) out.push({ key: 'bc:' + c.id, label: c.name, count: countBy[c.id] || 0 });
      });
      if (none > 0) out.push({ key: 'none', label: t('blogcat.none'), count: none });
      return out;
    }
    return buildGlobalChips();
  }
  function buildGlobalChips() {
    const countBy = {};
    posts.forEach(function (p) {
      postCategories(p).forEach(function (c) { countBy[c] = (countBy[c] || 0) + 1; });
    });
    const out = [{ key: 'all', label: t('blog.all'), count: posts.length }];
    CATEGORIES.forEach(function (c) {
      if (countBy[c]) out.push({ key: c, label: categoryLabel(c), count: countBy[c] });
    });
    return out;
  }
  function renderTools() {
    tools.replaceChildren();
    if (posts.length === 0 && !(isMine && blogCatsReady)) {
      tools.hidden = true;
      return;
    }
    tools.hidden = false;
    const chipKeys = buildChips().map(function (c) { return c.key; });
    if (chipKeys.indexOf(activeCat) === -1) activeCat = 'all';
    const chips = el('div', 'blog-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', t('blog.chips_label'));
    buildChips().forEach(function (c) {
      const b = el('button', 'chip' + (c.key === activeCat ? ' chip-on' : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', c.key === activeCat ? 'true' : 'false');
      b.append(c.label, el('b', null, String(c.count)));
      b.addEventListener('click', function () {
        activeCat = c.key;
        renderTools();
        renderPosts();
      });
      chips.append(b);
    });
    // 95일차: 내 블로그에서만 [카테고리 관리]
    if (isMine && blogCatsReady) {
      const manage = el('button', 'chip blogcat-manage-btn', '⚙ ' + t('blogcat.manage'));
      manage.type = 'button';
      manage.addEventListener('click', openManager);
      chips.append(manage);
    }
    tools.append(chips);

    const hasPhotos = posts.some(function (p) { return cardPhotoPaths(p).length > 0; });
    if (hasPhotos) {
      const toggle = el('div', 'view-toggle');
      toggle.setAttribute('role', 'group');
      toggle.setAttribute('aria-label', t('blog.view_label'));
      [['list', 'blog.view_list'], ['grid', 'blog.view_grid']].forEach(function (v) {
        const b = el('button', v[0] === view ? 'on' : '', t(v[1]));
        b.type = 'button';
        b.setAttribute('aria-pressed', v[0] === view ? 'true' : 'false');
        b.addEventListener('click', function () {
          view = v[0];
          renderTools();
          renderPosts();
        });
        toggle.append(b);
      });
      tools.append(toggle);
    } else {
      view = 'list';
    }
  }

  function renderEmpty() {
    if (suspended) return note(t('suspend.profile_notice'));
    if (relation === 'blocking') return note(t('block.hidden_posts'));
    if (relation === 'blocked') return note(t('block.unavailable'));
    if (profile.is_private && !isMine && followStatus !== 'accepted') {
      const box = el('div', 'private-notice');
      box.append(el('strong', null, t('follow.locked_title')),
        el('p', null, t(followStatus === 'pending' ? 'follow.locked_pending' : me ? 'follow.locked_follow' : 'follow.locked_login')));
      list.replaceChildren(box);
      return;
    }
    if (!isMine) return note(t('blog.empty_other'));
    const n = (Math.floor((Date.now() + 9 * 3600 * 1000) / 86400000) % 30) + 1; // home-side.js 의 오늘의 글감과 같은 계산
    const box = el('div', 'empty-blog');
    box.append(el('h3', null, t('blog.empty_title')), el('p', null, t('blog.empty_desc')));
    const prompt = el('p', 'empty-blog-prompt');
    prompt.append(el('strong', null, t('side.prompt_title') + ' '), t('prompt.' + n));
    const go = el('a', 'side-btn', t('side.prompt_write'));
    go.href = 'write.html?prompt=' + n;
    const free = el('a', 'side-btn secondary', t('blog.empty_free'));
    free.href = 'write.html';
    const row = el('div', 'empty-blog-actions');
    row.append(go, free);
    box.append(prompt, row);
    list.replaceChildren(box);
  }

  function renderPosts() {
    if (postsError) return note(t('blog.load_failed'));
    if (posts.length === 0) return renderEmpty();
    const items = filtered();
    if (items.length === 0) return note(t('blog.cat_empty'));
    if (view === 'grid') {
      const withPhotos = items.filter(function (p) { return cardPhotoPaths(p).length > 0; });
      const grid = el('div', 'photo-grid');
      withPhotos.forEach(function (p) {
        const paths = cardPhotoPaths(p);
        const a = el('a', 'photo-grid-item');
        a.href = 'post.html?id=' + p.id;
        const img = el('img');
        img.dataset.imagePath = paths[0];
        img.alt = p.title;
        img.loading = 'lazy';
        img.decoding = 'async';
        a.append(img);
        if (paths.length > 1) {
          const more = el('span', 'photo-grid-more', '+' + (paths.length - 1));
          more.setAttribute('aria-hidden', 'true');
          a.append(more);
        }
        const tt = el('span', 'photo-grid-title', p.title);
        tt.setAttribute('aria-hidden', 'true');
        a.append(tt);
        grid.append(a);
      });
      const without = items.length - withPhotos.length;
      list.replaceChildren(grid);
      if (without > 0) list.append(el('p', 'blog-grid-note', t('blog.grid_note', { n: without })));
      fillPostImages(list);
      return;
    }
    list.replaceChildren();
    items.forEach(function (p) { list.append(renderPostCard(p, false)); });
    fillPostImages(list);
    if (typeof fillLikes === 'function') fillLikes(list);
  }

  // ---------- 95일차: 카테고리 관리 창 (추가·이름 바꾸기·순서·삭제) ----------
  function catError(error) {
    const msg = error && error.message ? error.message : '';
    return t(error && error.code === '23505' ? 'blogcat.err_dup' : /limit/i.test(msg) ? 'blogcat.err_limit' : /required/i.test(msg) ? 'blogcat.err_empty' : 'blogcat.err_failed');
  }
  function openManager() {
    const previous = document.activeElement;
    const overlay = el('div', 'modal-overlay');
    overlay.id = 'blogcat-modal';
    const dialog = el('div', 'modal blogcat-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'blogcat-title');
    const close = el('button', 'modal-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', t('common.close'));
    const title = el('h2', null, t('blogcat.manage'));
    title.id = 'blogcat-title';
    const desc = el('p', 'modal-sub', t('blogcat.manage_desc'));
    const status = el('p', 'form-message');
    status.setAttribute('role', 'status');
    const listBox = el('ul', 'blogcat-list');
    const count = el('p', 'blogcat-count');

    function done() {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      renderTools();
      renderPosts();
      if (previous && previous.focus) previous.focus();
    }
    function onKey(e) { if (e.key === 'Escape') done(); }

    async function refresh(text) {
      await loadBlogCats();
      paint();
      status.textContent = text || '';
    }
    async function move(i, dir) {
      const order = blogCats.slice();
      const j = i + dir;
      if (j < 0 || j >= order.length) return;
      const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
      const jobs = [];
      order.forEach(function (c, k) {
        if (c.sort_order !== k + 1) jobs.push(db.from('blog_categories').update({ sort_order: k + 1 }).eq('id', c.id));
      });
      const results = await Promise.all(jobs);
      const bad = results.filter(function (r) { return r.error; })[0];
      await refresh(bad ? catError(bad.error) : t('blogcat.saved'));
      const btn = listBox.querySelectorAll('.blogcat-row')[j];
      if (btn) (btn.querySelector(dir < 0 ? '.blogcat-up' : '.blogcat-down') || btn.querySelector('input')).focus();
    }
    // 96일차: 기본 카테고리 9개를 내 카테고리로 가져오기 → 그다음부터 지우기·순서 바꾸기 자유. 지금까지 쓴 글은 대표 카테고리에 맞춰 넣는다
    async function importDefaults(btn) {
      btn.disabled = true;
      status.textContent = t('blogcat.importing');
      const rows = CATEGORIES.map(function (slug, k) { return { name: categoryLabel(slug).slice(0, 20), sort_order: k + 1 }; });
      const { data, error } = await db.from('blog_categories').insert(rows).select('id, name, sort_order');
      if (error || !data) {
        btn.disabled = false;
        status.textContent = catError(error);
        return;
      }
      const idBySlug = {};
      CATEGORIES.forEach(function (slug, k) {
        const c = data.filter(function (d) { return d.sort_order === k + 1; })[0];
        if (c) idBySlug[slug] = c.id;
      });
      const jobs = CATEGORIES.filter(function (slug) { return idBySlug[slug]; }).map(function (slug) {
        return db.from('posts').update({ blog_category_id: idBySlug[slug] })
          .eq('author_id', profile.id).eq('category', slug).is('blog_category_id', null).select('id');
      });
      const results = await Promise.all(jobs);
      const failed = results.some(function (r) { return r.error; });
      posts.forEach(function (p) {
        if (!p.blog_category_id && idBySlug[p.category]) p.blog_category_id = idBySlug[p.category];
      });
      await refresh(t(failed ? 'blogcat.imported_partly' : 'blogcat.imported'));
    }

    function paint() {
      listBox.replaceChildren();
      if (blogCats.length === 0) {
        listBox.append(el('li', 'state-message', t('blogcat.empty')));
        const li = el('li', 'blogcat-import');
        li.append(el('p', null, t('blogcat.import_desc')));
        const imp = el('button', 'side-btn', t('blogcat.import'));
        imp.type = 'button';
        imp.addEventListener('click', function () { importDefaults(imp); });
        li.append(imp);
        listBox.append(li);
      }
      blogCats.forEach(function (c, i) {
        const li = el('li', 'blogcat-row');
        const input = el('input');
        input.type = 'text';
        input.maxLength = 20;
        input.value = c.name;
        input.setAttribute('aria-label', t('blogcat.rename_label', { name: c.name }));
        input.addEventListener('change', async function () {
          const name = input.value.trim();
          if (!name || name === c.name) { input.value = c.name; return; }
          const { error } = await db.from('blog_categories').update({ name: name }).eq('id', c.id);
          if (error) { input.value = c.name; status.textContent = catError(error); return; }
          await refresh(t('blogcat.saved'));
        });
        const n = posts.filter(function (p) { return p.blog_category_id === c.id; }).length;
        const meta = el('span', 'blogcat-n', t('blogcat.post_count', { n: n }));
        const up = el('button', 'blogcat-up side-btn secondary', '↑');
        up.type = 'button';
        up.disabled = i === 0;
        up.setAttribute('aria-label', t('blogcat.up', { name: c.name }));
        up.addEventListener('click', function () { move(i, -1); });
        const down = el('button', 'blogcat-down side-btn secondary', '↓');
        down.type = 'button';
        down.disabled = i === blogCats.length - 1;
        down.setAttribute('aria-label', t('blogcat.down', { name: c.name }));
        down.addEventListener('click', function () { move(i, 1); });
        const del = el('button', 'blogcat-del side-btn secondary', t('blogcat.delete'));
        del.type = 'button';
        del.setAttribute('aria-label', t('blogcat.delete') + ': ' + c.name);
        del.addEventListener('click', async function () {
          if (!confirm(t('blogcat.confirm_delete', { name: c.name }))) return;
          const { error } = await db.from('blog_categories').delete().eq('id', c.id);
          if (error) { status.textContent = catError(error); return; }
          posts.forEach(function (p) { if (p.blog_category_id === c.id) p.blog_category_id = null; });
          if (activeCat === 'bc:' + c.id) activeCat = 'all';
          await refresh(t('blogcat.deleted', { name: c.name }));
          addInput.focus();
        });
        li.append(input, meta, up, down, del);
        listBox.append(li);
      });
      count.textContent = t('blogcat.count', { n: blogCats.length });
      addRow.hidden = blogCats.length >= 30;
    }

    const addRow = el('form', 'blogcat-add');
    const addLabel = el('label', null, t('blogcat.add_label'));
    addLabel.htmlFor = 'blogcat-new';
    const addInput = el('input');
    addInput.id = 'blogcat-new';
    addInput.type = 'text';
    addInput.maxLength = 20;
    addInput.placeholder = t('blogcat.add_ph');
    const addBtn = el('button', 'side-btn', t('blogcat.add'));
    addBtn.type = 'submit';
    const addLine = el('div', 'blogcat-add-line');
    addLine.append(addInput, addBtn);
    addRow.append(addLabel, addLine);
    addRow.addEventListener('submit', async function (e) {
      e.preventDefault();
      const name = addInput.value.trim();
      if (!name) { addInput.focus(); return; }
      addBtn.disabled = true;
      const { error } = await db.from('blog_categories').insert({ name: name, sort_order: blogCats.length + 1 });
      addBtn.disabled = false;
      if (error) { status.textContent = catError(error); addInput.focus(); return; }
      addInput.value = '';
      await refresh(t('blogcat.added', { name: name }));
      addInput.focus();
    });

    const finish = el('button', 'side-btn secondary blogcat-done', t('blogcat.done'));
    finish.type = 'button';
    finish.addEventListener('click', done);
    close.addEventListener('click', done);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) done(); });
    dialog.append(close, title, desc, listBox, count, addRow, status, finish);
    overlay.append(dialog);
    document.body.append(overlay);
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    paint();
    addInput.focus();
  }

  renderCard();
  renderTools();
  renderPosts();

  document.addEventListener('nickname-changed', function (e) {
    profile.nickname = e.detail;
    renderCard();
  });
})();
