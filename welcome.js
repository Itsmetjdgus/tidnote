// 101일차: 가입 직후 프로필 설정(온보딩) 3단계
//   1단계 프로필: 사진·닉네임·아이디(@)·한 줄 소개
//   2단계 관심 주제: 공용 카테고리 9개 중 최대 5개(본인만 보임, 사람 추천과 홈 "관심 주제" 칩에 쓴다)
//   3단계 추천: 관심 주제를 반영한 사람 추천 + 팔로우
// "나중에 하기"를 눌러도 온보딩을 본 것으로 기록해 홈의 안내 띠가 다시 뜨지 않게 한다.
// welcome.html?step=interests → 설정에서 관심 주제만 고치는 화면(2단계만, 저장 후 설정으로 돌아가기)
(async function () {
  const root = document.getElementById('welcome');
  if (!root) return;
  const { data: sessionData } = await db.auth.getSession();
  const session = sessionData.session;
  if (!session) {
    window.location.href = 'login.html';
    return;
  }
  const me = session.user.id;
  const onlyInterests = new URLSearchParams(window.location.search).get('step') === 'interests';
  const MAX_INTERESTS = 5;
  const MAX_INPUT_SIZE = 15 * 1024 * 1024;
  const TYPES = { 'image/jpeg': true, 'image/png': true, 'image/webp': true };
  const USERNAME_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function button(text, cls) {
    const b = el('button', cls || 'side-btn', text);
    b.type = 'button';
    return b;
  }

  root.textContent = t('common.loading');
  const [{ data: profile, error }, prefsResult] = await Promise.all([
    selectProfilesWithUsername('id, nickname, avatar_path, bio', function (q) {
      return q.eq('id', me).maybeSingle();
    }, ', username, username_changed_at'),
    db.from('user_preferences').select('interests, onboarded_at').eq('user_id', me).maybeSingle(),
  ]);
  if (error || !profile) {
    root.textContent = t('welcome.load_failed');
    return;
  }
  // SQL 실행 전(표 없음)이면 관심 주제 단계를 건너뛴다
  const prefsReady = !prefsResult.error;
  if (onlyInterests && !prefsReady) {
    root.textContent = t('welcome.load_failed');
    return;
  }
  let interests = prefsReady && prefsResult.data && Array.isArray(prefsResult.data.interests) ? prefsResult.data.interests.slice() : [];
  root.textContent = '';

  const steps = onlyInterests ? ['interests'] : (prefsReady ? ['profile', 'interests', 'people'] : ['profile', 'people']);
  const progress = el('p', 'welcome-progress');
  const panels = {};
  root.append(progress);

  // 온보딩을 마쳤거나 건너뛰었다고 기록(관심 주제는 건드리지 않는다). 실패해도 진행은 막지 않는다
  async function markOnboarded() {
    if (!prefsReady) return;
    try {
      await db.from('user_preferences').upsert({ user_id: me, onboarded_at: new Date().toISOString() }, { onConflict: 'user_id' });
    } catch (e) {}
  }
  async function skipAll() {
    await markOnboarded();
    window.location.href = 'index.html';
  }

  function show(name, noFocus) {
    const i = steps.indexOf(name);
    Object.keys(panels).forEach(function (k) { panels[k].hidden = k !== name; });
    progress.hidden = onlyInterests;
    progress.textContent = t('welcome.progress', { n: i + 1, total: steps.length });
    const h = panels[name].querySelector('h2');
    if (h && !noFocus) h.focus(); // 단계를 넘길 때만 제목으로 초점(처음 열 때는 그대로)
    if (name === 'people') loadPeople();
  }
  function nextOf(name) {
    return steps[steps.indexOf(name) + 1];
  }

  function makePanel(name, titleKey, descKey) {
    const sec = el('section', 'post welcome-step');
    sec.hidden = true;
    const id = 'welcome-' + name + '-title';
    const h = el('h2', 'welcome-title', t(titleKey));
    h.id = id;
    h.tabIndex = -1;
    sec.setAttribute('aria-labelledby', id);
    sec.append(h, el('p', 'welcome-desc', t(descKey)));
    panels[name] = sec;
    root.append(sec);
    return sec;
  }

  // ---------- 1단계: 프로필 ----------
  if (steps.indexOf('profile') !== -1) {
    const sec = makePanel('profile', 'welcome.s1_title', 'welcome.s1_desc');
    let newFile = null;
    let removePhoto = false;

    // 사진
    const photoRow = el('div', 'welcome-photo');
    let preview = createAvatar(profile.nickname, profile.avatar_path, false);
    const fileInput = el('input');
    fileInput.type = 'file';
    fileInput.id = 'welcome-avatar';
    fileInput.accept = 'image/jpeg,image/png,image/webp';
    fileInput.hidden = true;
    if (typeof enhancePhotoInput === 'function') enhancePhotoInput(fileInput, { facing: 'user', title: t('photo.sheet_title_avatar') });
    const pick = button(t('welcome.photo_pick'), 'side-btn secondary');
    pick.addEventListener('click', function () { fileInput.click(); });
    const removeBtn = button(t('profile.photo_remove'), 'side-btn secondary');
    removeBtn.hidden = !profile.avatar_path;
    const photoMsg = el('p', 'form-message');
    photoMsg.setAttribute('role', 'status');
    function setPreview(node) {
      preview.replaceWith(node);
      preview = node;
    }
    fileInput.addEventListener('change', function () {
      photoMsg.textContent = '';
      const f = (fileInput.photoFiles || fileInput.files)[0];
      fileInput.photoFiles = null;
      if (!f) return;
      if (!TYPES[f.type]) {
        photoMsg.textContent = t('profile.photo_type');
        fileInput.value = '';
        return;
      }
      if (f.size > MAX_INPUT_SIZE) {
        photoMsg.textContent = t('profile.photo_size');
        fileInput.value = '';
        return;
      }
      newFile = f;
      removePhoto = false;
      const box = createAvatar(profile.nickname, null, false);
      box.textContent = '';
      const img = el('img');
      img.src = URL.createObjectURL(f);
      img.alt = '';
      box.append(img);
      setPreview(box);
      removeBtn.hidden = false;
    });
    removeBtn.addEventListener('click', function () {
      newFile = null;
      removePhoto = true;
      fileInput.value = '';
      setPreview(createAvatar(nickInput.value || profile.nickname, null, false));
      removeBtn.hidden = true;
    });
    const photoBtns = el('div', 'welcome-photo-btns');
    photoBtns.append(pick, removeBtn);
    photoRow.append(preview, photoBtns);
    const photoLabel = el('p', 'welcome-label', t('profile.photo_label'));

    // 닉네임(이름)
    const nickLabel = el('label', 'welcome-label', t('welcome.nick_label'));
    nickLabel.setAttribute('for', 'welcome-nick');
    const nickInput = el('input');
    nickInput.type = 'text';
    nickInput.id = 'welcome-nick';
    nickInput.maxLength = 20;
    nickInput.autocomplete = 'nickname';
    // 자동으로 만든 "user_xxxx" 는 비워 두고 직접 정하게 한다
    nickInput.value = /^user_[0-9a-f]{8}$/.test(profile.nickname || '') ? '' : (profile.nickname || '');
    nickInput.placeholder = t('welcome.nick_placeholder');
    const nickHint = el('p', 'field-hint', t('welcome.nick_hint'));
    nickHint.id = 'welcome-nick-hint';
    nickInput.setAttribute('aria-describedby', nickHint.id);

    // 아이디
    const userWrap = el('div', 'welcome-group');
    const userLabel = el('label', 'welcome-label', t('settings.username_title'));
    userLabel.setAttribute('for', 'welcome-username');
    const userField = el('div', 'username-field');
    const at = el('span', 'username-at', '@');
    at.setAttribute('aria-hidden', 'true');
    const userInput = el('input');
    userInput.type = 'text';
    userInput.id = 'welcome-username';
    userInput.maxLength = 20;
    userInput.autocomplete = 'off';
    userInput.setAttribute('autocapitalize', 'none');
    userInput.spellcheck = false;
    userField.append(at, userInput);
    const userHint = el('p', 'field-hint', t('settings.username_rules'));
    userHint.id = 'welcome-username-hint';
    const userStatus = el('p', 'field-hint welcome-username-status');
    userStatus.id = 'welcome-username-status';
    userStatus.setAttribute('aria-live', 'polite');
    userInput.setAttribute('aria-describedby', userHint.id + ' ' + userStatus.id);
    userWrap.append(userLabel, userField, userHint, userStatus);
    const hasUsername = !!profile.username;
    if (!hasUsername) userWrap.hidden = true; // 99일차 SQL 실행 전
    const autoUsername = /^user_[0-9a-f]{10}$/.test(profile.username || '');
    userInput.value = autoUsername ? '' : (profile.username || '');
    userInput.placeholder = t('welcome.username_placeholder');
    const waitUntil = profile.username_changed_at ? new Date(new Date(profile.username_changed_at).getTime() + USERNAME_WAIT_MS) : null;
    const locked = waitUntil && waitUntil > new Date();
    if (locked) {
      userInput.value = profile.username;
      userInput.readOnly = true;
      userStatus.textContent = t('settings.username_too_soon', {
        date: waitUntil.toLocaleString(typeof dateLocale === 'function' ? dateLocale() : undefined, { dateStyle: 'medium', timeStyle: 'short' }),
      });
    }

    function usernameProblem(v) {
      if (!USERNAME_RE.test(v)) return 'settings.username_format';
      if (/^\.|\.$|\.\./.test(v)) return 'settings.username_dots';
      if (USERNAME_RESERVED.indexOf(v) !== -1) return 'settings.username_reserved';
      return null;
    }
    let checkTimer = null;
    let checkSeq = 0;
    async function checkUsername() {
      const v = userInput.value;
      const seq = ++checkSeq;
      userStatus.className = 'field-hint welcome-username-status';
      if (!v || v === profile.username) {
        userStatus.textContent = '';
        return;
      }
      const problem = usernameProblem(v);
      if (problem) {
        userStatus.textContent = t(problem);
        return;
      }
      const { data: other } = await db.from('profiles').select('id').eq('username', v).neq('id', me).maybeSingle();
      if (seq !== checkSeq) return;
      if (other) {
        userStatus.textContent = t('settings.username_taken');
      } else {
        userStatus.className = 'field-hint welcome-username-status ok';
        userStatus.textContent = t('welcome.username_ok');
      }
    }
    userInput.addEventListener('input', function () {
      const cleaned = userInput.value.toLowerCase().replace(/\s+/g, '').replace(/^@+/, '');
      if (cleaned !== userInput.value) userInput.value = cleaned;
      clearTimeout(checkTimer);
      checkTimer = setTimeout(checkUsername, 400);
    });

    // 한 줄 소개
    const bioLabel = el('label', 'welcome-label', t('profile.bio_label'));
    bioLabel.setAttribute('for', 'welcome-bio');
    const bio = el('textarea');
    bio.id = 'welcome-bio';
    bio.maxLength = 100;
    bio.rows = 2;
    bio.value = profile.bio || '';
    bio.placeholder = t('welcome.bio_placeholder');
    const counter = el('p', 'field-hint');
    function updateCounter() { counter.textContent = t('profile.counter', { n: bio.value.length }); }
    updateCounter();
    bio.addEventListener('input', updateCounter);
    const bioHelp = el('p', 'field-hint', t('profile.bio_help'));

    const msg = el('p', 'form-message');
    msg.setAttribute('role', 'status');
    const next = button(t('welcome.next'));
    const skip = button(t('welcome.later'), 'side-btn secondary');
    skip.addEventListener('click', skipAll);
    const actions = el('div', 'welcome-actions');
    actions.append(next, skip);

    const form = el('div', 'welcome-form');
    form.append(photoLabel, photoRow, fileInput, photoMsg, nickLabel, nickInput, nickHint, userWrap, bioLabel, bio, counter, bioHelp, msg, actions);
    sec.append(form);

    next.addEventListener('click', async function () {
      msg.className = 'form-message';
      const nickname = nickInput.value.trim();
      if (nickname.length < 2 || nickname.length > 20) {
        msg.textContent = t('settings.nickname_length');
        nickInput.focus();
        return;
      }
      if (nickname.indexOf('@') !== -1) {
        msg.textContent = t('settings.nickname_at');
        nickInput.focus();
        return;
      }
      const fields = { nickname: nickname, bio: bio.value.trim() };
      const wanted = userInput.value.trim();
      if (hasUsername && !locked && wanted && wanted !== profile.username) {
        const problem = usernameProblem(wanted);
        if (problem) {
          msg.textContent = t(problem);
          userInput.focus();
          return;
        }
        fields.username = wanted;
      }

      next.disabled = true;
      msg.textContent = t('profile.saving');
      if (fields.username) {
        const { data: other } = await db.from('profiles').select('id').eq('username', fields.username).neq('id', me).maybeSingle();
        if (other) {
          next.disabled = false;
          msg.textContent = t('settings.username_taken');
          userInput.focus();
          return;
        }
      }
      const oldPath = profile.avatar_path;
      let uploadedPath = null;
      if (newFile) {
        let blob = null;
        try {
          blob = await resizeSquare(newFile, 512, 0.85);
        } catch (e) {
          blob = null;
        }
        if (blob) {
          uploadedPath = me + '/' + Date.now() + '.jpg';
          const { error: upErr } = await db.storage.from('avatars').upload(uploadedPath, blob, { contentType: 'image/jpeg' });
          if (upErr) blob = null;
        }
        if (!blob) {
          msg.textContent = t('profile.photo_failed');
          next.disabled = false;
          return;
        }
        fields.avatar_path = uploadedPath;
      } else if (removePhoto) {
        fields.avatar_path = null;
      }

      const { data: updated, error: updateError } = await db.from('profiles').update(fields).eq('id', me).select('id').maybeSingle();
      next.disabled = false;
      if (updateError || !updated) {
        if (uploadedPath) await db.storage.from('avatars').remove([uploadedPath]);
        const text = updateError ? String(updateError.message || '') : '';
        if (updateError && updateError.code === '23505') msg.textContent = t('settings.username_taken');
        else if (text.indexOf('username_too_soon') !== -1) msg.textContent = t('settings.username_too_soon_any');
        else if (text.indexOf('username_reserved') !== -1) msg.textContent = t('settings.username_reserved');
        else msg.textContent = t('profile.save_failed');
        return;
      }
      if (oldPath && 'avatar_path' in fields && oldPath !== fields.avatar_path) await db.storage.from('avatars').remove([oldPath]);
      profile.nickname = nickname;
      profile.bio = fields.bio;
      if ('avatar_path' in fields) profile.avatar_path = fields.avatar_path;
      if (fields.username) profile.username = fields.username;
      newFile = null;
      removePhoto = false;
      msg.textContent = '';
      const to = nextOf('profile');
      if (to === 'people') await markOnboarded();
      show(to);
    });
  }

  // ---------- 2단계: 관심 주제 ----------
  if (steps.indexOf('interests') !== -1) {
    const sec = makePanel('interests', onlyInterests ? 'welcome.s2_title_settings' : 'welcome.s2_title', 'welcome.s2_desc');
    const group = el('div', 'welcome-chips');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', 'welcome-interests-title');
    const count = el('p', 'field-hint welcome-count');
    count.setAttribute('aria-live', 'polite');
    const msg = el('p', 'form-message');
    msg.setAttribute('role', 'status');
    const chips = {};
    function paint() {
      CATEGORIES.forEach(function (c) {
        const on = interests.indexOf(c) !== -1;
        chips[c].classList.toggle('chip-on', on);
        chips[c].setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      count.textContent = t('welcome.count', { n: interests.length, max: MAX_INTERESTS });
    }
    CATEGORIES.forEach(function (c) {
      const b = button(categoryLabel(c), 'chip');
      chips[c] = b;
      b.addEventListener('click', function () {
        msg.textContent = '';
        const i = interests.indexOf(c);
        if (i !== -1) interests.splice(i, 1);
        else if (interests.length >= MAX_INTERESTS) msg.textContent = t('welcome.max', { max: MAX_INTERESTS });
        else interests.push(c);
        paint();
      });
      group.append(b);
    });
    paint();

    const save = button(t(onlyInterests ? 'welcome.save' : 'welcome.next'));
    const actions = el('div', 'welcome-actions');
    actions.append(save);
    if (!onlyInterests) {
      const prev = button(t('welcome.prev'), 'side-btn secondary');
      prev.addEventListener('click', function () { show('profile'); });
      const skip = button(t('welcome.later'), 'side-btn secondary');
      skip.addEventListener('click', skipAll);
      actions.append(prev, skip);
    }
    sec.append(group, count, el('p', 'field-hint', t('welcome.s2_private')), msg, actions);

    save.addEventListener('click', async function () {
      save.disabled = true;
      msg.className = 'form-message';
      msg.textContent = t('profile.saving');
      const row = { user_id: me, interests: interests.slice() };
      if (!onlyInterests) row.onboarded_at = new Date().toISOString();
      const { error: saveError } = await db.from('user_preferences').upsert(row, { onConflict: 'user_id' });
      save.disabled = false;
      if (saveError) {
        msg.textContent = t('welcome.save_failed');
        return;
      }
      if (onlyInterests) {
        msg.className = 'form-message ok';
        msg.textContent = t('settings.saved');
        return;
      }
      msg.textContent = '';
      show('people');
    });
  }

  // ---------- 3단계: 추천 ----------
  let peopleLoaded = false;
  async function loadPeople() {
    if (peopleLoaded) return;
    peopleLoaded = true;
    const list = panels.people.querySelector('.welcome-people');
    list.textContent = '';
    const { data, error: pError } = await db.rpc('get_suggested_people', { p_limit: 6 });
    if (pError || !data || data.length === 0) {
      list.append(el('li', 'state-message', t('welcome.no_people')));
      return;
    }
    data.forEach(function (person) {
      const li = el('li', 'welcome-person');
      const card = el('a', 'side-person-card');
      card.href = 'author.html?id=' + encodeURIComponent(person.id);
      card.target = '_blank';
      card.rel = 'noopener';
      const info = el('span', 'side-person-info');
      const reason = ['follows_you', 'mutual', 'similar', 'active', 'new'].indexOf(person.reason) !== -1 ? person.reason : 'member';
      info.append(el('span', 'side-person-name', person.nickname), el('span', 'side-person-reason', t('suggest.r_' + reason)));
      if (person.bio) info.append(el('span', 'welcome-person-bio', person.bio));
      card.append(createAvatar(person.nickname, person.avatar_path, true), info);
      li.append(card, createFollowButton(person, session));
      list.append(li);
    });
  }
  if (steps.indexOf('people') !== -1) {
    const sec = makePanel('people', 'welcome.s3_title', 'welcome.s3_desc');
    const list = el('ul', 'welcome-people');
    const done = el('a', 'side-btn', t('welcome.done'));
    done.href = 'index.html';
    const write = el('a', 'side-btn secondary', t('welcome.first_post'));
    write.href = 'write.html';
    const mine = el('a', 'side-btn secondary', t('welcome.my_blog'));
    mine.href = 'author.html?id=' + encodeURIComponent(me);
    const actions = el('div', 'welcome-actions');
    actions.append(done, write, mine);
    sec.append(list, actions);
  }

  show(steps[0], true);
})();
