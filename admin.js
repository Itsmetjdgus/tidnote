// 87일차: 관리자 화면. 모든 권한 확인과 처리는 DB 함수(schema.sql 87일차 admin_*)가 하고, 이 화면은 보여 주고 단추를 누르게만 한다.
// 관리자가 아니면 DB가 거절하므로 이 파일을 고쳐도 관리자 기능은 열리지 않는다.
// 탭: dash(현황) / reports(신고) / users(회원) / feedback(의견) / notice(공지) / log(활동 기록)
(async function () {
  const panel = document.getElementById('admin-panel');
  const tabsBox = document.getElementById('admin-tabs');
  document.title = t('title.admin');

  const params = new URLSearchParams(window.location.search);
  const TABS = ['dash', 'reports', 'users', 'feedback', 'notice', 'log'];
  let tab = TABS.indexOf(params.get('tab')) !== -1 ? params.get('tab') : 'dash';

  // ---------- 작은 도우미 ----------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function button(text, onClick, cls) {
    const b = el('button', cls || 'secondary', text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  function when(at) {
    if (!at) return '';
    return new Date(at).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  }
  function dayOnly(at) {
    return at ? new Date(at).toLocaleDateString(dateLocale()) : '';
  }
  function mb(bytes) {
    return (Number(bytes || 0) / 1048576).toFixed(1);
  }
  function note(text, cls) {
    const p = el('p', 'state-message' + (cls ? ' ' + cls : ''), text);
    return p;
  }
  // DB 함수 부르기: 실패하면 알림 창으로 알려 주고 null
  async function call(name, args) {
    const { data, error } = await db.rpc(name, args || {});
    if (error) {
      console.error(name, error);
      const msg = error.message || '';
      alert(/Not admin/.test(msg) ? t('admin.err_not_admin') : /Not reported/.test(msg) ? t('admin.err_not_reported') : /Cannot suspend admin/.test(msg) ? t('admin.err_suspend_admin') : t('admin.err_failed'));
      return null;
    }
    return data === null ? true : data;
  }
  // 지울 목록에 오른 사진 파일을 Storage에서 지우고 목록에서 뺀다(실패하면 다음에 현황을 열 때 다시 시도)
  async function removeTrash(items) {
    const byBucket = {};
    (items || []).forEach(function (it) {
      (byBucket[it.bucket] = byBucket[it.bucket] || []).push(it.path);
    });
    for (const bucket of Object.keys(byBucket)) {
      const paths = byBucket[bucket];
      const { error } = await db.storage.from(bucket).remove(paths);
      if (!error) await db.rpc('admin_trash_done', { p_bucket: bucket, p_paths: paths });
    }
  }

  // ---------- 들어올 수 있는지 확인 ----------
  const { data: sessionData } = await db.auth.getSession();
  if (!sessionData.session) {
    window.location.href = 'login.html';
    return;
  }
  const { data: flags, error: flagsError } = await db.rpc('my_account_flags');
  if (flagsError || !flags || !flags.admin) {
    panel.replaceChildren(note(flagsError ? t('admin.err_setup') : t('admin.no_access')));
    return;
  }
  if (!flags.admin_ready) {
    await showMfa();
    return;
  }

  // ---------- 2단계 인증(OTP) ----------
  async function showMfa() {
    panel.replaceChildren();
    const box = el('div', 'admin-mfa');
    box.append(el('h3', null, t('admin.mfa_title')), el('p', null, t('admin.mfa_desc')));
    panel.append(box);
    if (!db.auth.mfa) {
      box.append(note(t('admin.err_failed')));
      return;
    }
    const { data: factors, error } = await db.auth.mfa.listFactors();
    if (error) {
      box.append(note(t('admin.err_failed')));
      return;
    }
    const verified = (factors.totp || []).filter(function (f) { return f.status === 'verified'; });
    if (verified.length > 0) {
      box.append(codeForm(verified[0].id));
      return;
    }
    // 아직 등록하지 않았으면: QR 코드로 등록
    box.append(el('p', null, t('admin.mfa_enroll_desc')));
    const start = button(t('admin.mfa_enroll_start'), async function () {
      start.disabled = true;
      // 끝내지 못한(확인 안 된) 등록이 남아 있으면 지우고 새로 시작
      const stale = (factors.all || []).filter(function (f) { return f.status !== 'verified'; });
      for (const f of stale) await db.auth.mfa.unenroll({ factorId: f.id });
      const { data, error: enrollError } = await db.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Tidnote admin ' + Date.now() });
      if (enrollError || !data) {
        start.disabled = false;
        box.append(note(t('admin.err_failed')));
        return;
      }
      start.remove();
      const qr = el('img', 'admin-qr');
      qr.src = data.totp.qr_code;
      qr.alt = t('admin.mfa_qr_alt');
      const secret = el('p', 'admin-secret');
      secret.append(t('admin.mfa_secret') + ' ', el('code', null, data.totp.secret));
      box.append(el('p', null, t('admin.mfa_scan')), qr, secret, codeForm(data.id));
    }, 'primary');
    box.append(start);
  }

  function codeForm(factorId) {
    const form = el('form', 'admin-code-form');
    const label = el('label', null, t('admin.mfa_code'));
    label.htmlFor = 'admin-otp';
    const input = el('input');
    input.id = 'admin-otp';
    input.inputMode = 'numeric';
    input.autocomplete = 'one-time-code';
    input.maxLength = 6;
    input.pattern = '[0-9]{6}';
    input.required = true;
    const submit = el('button', null, t('admin.mfa_verify'));
    submit.type = 'submit';
    const msg = el('p', 'form-message');
    msg.setAttribute('role', 'status');
    form.append(label, input, submit, msg);
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      submit.disabled = true;
      msg.textContent = '';
      const { error } = await db.auth.mfa.challengeAndVerify({ factorId: factorId, code: input.value.trim() });
      if (error) {
        submit.disabled = false;
        msg.textContent = t('admin.mfa_wrong');
        input.focus();
        return;
      }
      window.location.reload();
    });
    setTimeout(function () { input.focus(); }, 0);
    return form;
  }

  // ---------- 탭 ----------
  tabsBox.hidden = false;
  TABS.forEach(function (name) {
    const a = el('a', null, t('admin.tab_' + name));
    a.href = 'admin.html?tab=' + name;
    if (name === tab) a.setAttribute('aria-current', 'page');
    tabsBox.append(a);
  });

  const LABEL_TYPE = { post: 'admin.type_post', comment: 'admin.type_comment', profile: 'admin.type_profile' };
  const STATE_LABEL = { ok: 'admin.state_ok', review: 'admin.state_review', removed: 'admin.state_removed', deleted: 'admin.state_deleted' };

  // ---------- 현황 ----------
  async function renderDash() {
    panel.replaceChildren(note(t('common.loading')));
    // 90일이 지난 보관 자료 정리(사진 파일 포함)
    const purge = await call('admin_purge_expired');
    if (purge && purge.trash && purge.trash.length) await removeTrash(purge.trash);
    const d = await call('admin_dashboard');
    if (!d) return;
    panel.replaceChildren();
    if (purge && (purge.posts > 0 || purge.comments > 0)) {
      panel.append(note(t('admin.purged', { posts: purge.posts, comments: purge.comments })));
    }
    const tiles = el('div', 'admin-tiles');
    function tile(label, value, sub, urgent, href) {
      const box = el(href ? 'a' : 'div', 'admin-tile' + (urgent ? ' urgent' : ''));
      if (href) box.href = href;
      box.append(el('span', 'admin-tile-value', String(value)), el('span', 'admin-tile-label', label));
      if (sub) box.append(el('span', 'admin-tile-sub', sub));
      tiles.append(box);
    }
    tile(t('admin.d_open_reports'), d.open_reports, d.open_self_harm > 0 ? t('admin.d_self_harm', { n: d.open_self_harm }) : '', d.open_self_harm > 0, 'admin.html?tab=reports');
    tile(t('admin.d_unread_feedback'), d.unread_feedback, '', false, 'admin.html?tab=feedback');
    tile(t('admin.d_members'), d.members, '', false, 'admin.html?tab=users');
    tile(t('admin.d_suspended'), d.suspended, '');
    tile(t('admin.d_hidden_posts'), d.removed_posts, '');
    tile(t('admin.d_translation'), Number(d.translation_today).toLocaleString(), t('admin.d_translation_sub', { month: Number(d.translation_30d).toLocaleString() }));
    tile(t('admin.d_storage'), mb(d.storage_posts) + ' MB', t('admin.d_storage_sub', { avatars: mb(d.storage_avatars) }));
    panel.append(el('h3', null, t('admin.d_today')), tiles);

    // 최근 7일
    panel.append(el('h3', null, t('admin.d_week')));
    const wrap = el('div', 'admin-table-wrap');
    // 폰에서 가로로 넘겨 볼 수 있게(키보드로도 넘길 수 있도록 초점을 받음)
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', t('admin.d_week'));
    const table = el('table', 'admin-table');
    const head = el('tr');
    ['admin.d_day', 'admin.d_signups', 'admin.d_posts', 'admin.d_comments', 'admin.d_likes', 'admin.d_active'].forEach(function (k) {
      const th = el('th', null, t(k));
      th.scope = 'col';
      head.append(th);
    });
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    (d.days || []).forEach(function (day) {
      const tr = el('tr');
      const th = el('th', null, day.day);
      th.scope = 'row';
      tr.append(th);
      [day.signups, day.posts, day.comments, day.likes, day.active].forEach(function (v) { tr.append(el('td', null, String(v))); });
      tbody.append(tr);
    });
    table.append(thead, tbody);
    wrap.append(table);
    panel.append(wrap, el('p', 'admin-hint', t('admin.d_active_hint')));
  }

  // ---------- 신고 ----------
  let reportStatus = params.get('status') === 'closed' ? 'closed' : 'open';
  let openKey = null;

  async function renderReports() {
    panel.replaceChildren(note(t('common.loading')));
    const rows = await call('admin_reports', { p_status: reportStatus, p_limit: 300 });
    if (!rows) return;
    panel.replaceChildren();

    const filter = el('div', 'admin-filter');
    [['open', 'admin.r_open'], ['closed', 'admin.r_closed']].forEach(function (f) {
      const b = button(t(f[1]), function () {
        reportStatus = f[0];
        openKey = null;
        renderReports();
      }, f[0] === reportStatus ? 'chip chip-on' : 'chip');
      b.setAttribute('aria-pressed', f[0] === reportStatus ? 'true' : 'false');
      filter.append(b);
    });
    panel.append(filter);

    if (rows.length === 0) {
      panel.append(note(t(reportStatus === 'open' ? 'admin.r_none_open' : 'admin.r_none_closed')));
      return;
    }
    // 같은 대상에 들어온 신고를 한 묶음으로
    const groups = [];
    const byKey = {};
    rows.forEach(function (r) {
      const key = r.target_type + ':' + (r.target_type === 'profile' ? r.target_user : r.target_id);
      if (!byKey[key]) {
        byKey[key] = { key: key, rows: [], first: r };
        groups.push(byKey[key]);
      }
      byKey[key].rows.push(r);
    });
    const list = el('ul', 'admin-list');
    groups.forEach(function (g) { list.append(renderGroup(g)); });
    panel.append(list);
  }

  function renderGroup(g) {
    const r = g.first;
    const urgent = g.rows.some(function (x) { return x.reason === 'self_harm'; });
    const li = el('li', 'admin-card' + (urgent && reportStatus === 'open' ? ' urgent' : ''));
    const top = el('div', 'admin-card-top');
    top.append(el('span', 'badge', t(LABEL_TYPE[r.target_type])));
    top.append(el('span', 'admin-state state-' + r.state, t(STATE_LABEL[r.state] || 'admin.state_ok')));
    top.append(el('strong', 'admin-preview', r.preview || t('admin.no_preview')));
    li.append(top);

    // 사유별 개수
    const counts = {};
    g.rows.forEach(function (x) { counts[x.reason] = (counts[x.reason] || 0) + 1; });
    const reasons = el('p', 'admin-reasons');
    Object.keys(counts).forEach(function (reason) {
      reasons.append(el('span', 'admin-reason' + (reason === 'self_harm' ? ' urgent' : ''), t('report.r_' + reason) + ' ' + counts[reason]));
    });
    reasons.append(el('span', 'admin-meta', t('admin.r_count', { n: g.rows.length }) + ' · ' + when(g.rows[g.rows.length - 1].created_at)));
    li.append(reasons);

    li.append(el('p', 'admin-meta', ownerLine(r)));

    const more = button(t(openKey === g.key ? 'admin.r_less' : 'admin.r_more'), function () {
      openKey = openKey === g.key ? null : g.key;
      renderReports();
    });
    more.setAttribute('aria-expanded', openKey === g.key ? 'true' : 'false');
    li.append(more);
    if (openKey === g.key) li.append(renderGroupDetail(g));
    return li;
  }

  function ownerLine(r) {
    const parts = [t('admin.owner', { name: r.owner_nickname || '?' })];
    parts.push(t('admin.owner_reports', { n: r.owner_reports }));
    parts.push(t('admin.owner_actions', { n: r.owner_actions }));
    if (r.owner_suspended) parts.push(t('admin.suspended_now'));
    return parts.join(' · ');
  }

  function renderGroupDetail(g) {
    const r = g.first;
    const box = el('div', 'admin-detail');

    // 신고한 사람들
    box.append(el('h4', null, t('admin.reporters')));
    const ul = el('ul', 'admin-reporters');
    g.rows.forEach(function (x) {
      const li = el('li');
      const who = el('a', null, x.reporter_nickname || '?');
      who.href = 'admin.html?tab=users&user=' + encodeURIComponent(x.reporter_id);
      li.append(who, ' · ' + t('report.r_' + x.reason) + ' · ' + when(x.created_at));
      li.append(el('span', 'admin-meta', ' (' + t('admin.reporter_stats', { joined: dayOnly(x.reporter_joined), n: x.reporter_reports, d: x.reporter_dismissed }) + ')'));
      if (x.details) li.append(el('p', 'admin-quote', x.details));
      if (x.status !== 'open') {
        li.append(el('p', 'admin-meta', t(x.status === 'resolved' ? 'admin.closed_actioned' : 'admin.closed_none') + ' · ' + when(x.handled_at) + (x.handled_note ? ' · ' + x.handled_note : '')));
      }
      ul.append(li);
    });
    box.append(ul);

    // 원문
    const content = el('div', 'admin-content');
    const show = button(t('admin.view_content'), async function () {
      show.disabled = true;
      await loadContent(r, content);
      show.remove();
    });
    box.append(el('h4', null, t('admin.content')), el('p', 'admin-hint', t('admin.view_hint')), show, content);

    // 처리 메모
    const memoId = 'admin-memo-' + g.key.replace(/[^a-z0-9]/gi, '');
    const memoLabel = el('label', null, t('admin.memo'));
    memoLabel.htmlFor = memoId;
    const memo = el('input', 'admin-memo');
    memo.id = memoId;
    memo.maxLength = 500;
    box.append(memoLabel, memo);

    // 대상 조치
    const actions = el('div', 'admin-actions');
    if (r.target_type === 'post' && r.state !== 'deleted') {
      if (r.state !== 'review') actions.append(button(t('admin.a_review'), function () { postState(r.target_id, 'review', memo.value); }));
      if (r.state !== 'removed') actions.append(button(t('admin.a_remove_post'), function () { postState(r.target_id, 'removed', memo.value); }, 'danger'));
      if (r.state !== 'ok') actions.append(button(t('admin.a_restore'), function () { postState(r.target_id, 'clear', memo.value); }));
    } else if (r.target_type === 'comment' && r.state !== 'deleted') {
      if (r.state !== 'removed') actions.append(button(t('admin.a_remove_comment'), function () { commentState(r.target_id, 'removed', memo.value); }, 'danger'));
      else actions.append(button(t('admin.a_restore'), function () { commentState(r.target_id, 'clear', memo.value); }));
    } else if (r.target_type === 'profile') {
      actions.append(button(t('admin.a_clear_nick'), function () { clearProfile(r.target_user, ['nickname']); }));
      actions.append(button(t('admin.a_clear_bio'), function () { clearProfile(r.target_user, ['bio']); }));
      actions.append(button(t('admin.a_clear_avatar'), function () { clearProfile(r.target_user, ['avatar']); }));
    }
    if (actions.childNodes.length) box.append(el('h4', null, t('admin.content_actions')), actions);

    // 사람 조치
    if (r.owner_id) {
      box.append(el('h4', null, t('admin.user_actions', { name: r.owner_nickname || '?' })), userActions(r.owner_id, r.owner_suspended, renderReports));
    }

    // 신고 닫기
    const openIds = g.rows.filter(function (x) { return x.status === 'open'; }).map(function (x) { return x.id; });
    if (openIds.length) {
      const close = el('div', 'admin-actions');
      close.append(button(t('admin.close_actioned'), async function () {
        if (await call('admin_close_reports', { p_ids: openIds, p_result: 'resolved', p_note: memo.value || null })) afterAction(t('admin.done_closed'));
      }, 'primary'));
      close.append(button(t('admin.close_none'), async function () {
        if (await call('admin_close_reports', { p_ids: openIds, p_result: 'dismissed', p_note: memo.value || null })) afterAction(t('admin.done_closed'));
      }));
      box.append(el('h4', null, t('admin.close_title')), el('p', 'admin-hint', t('admin.close_hint')), close);
    }
    return box;
  }

  async function loadContent(r, box) {
    const data = await call('admin_get_target', r.target_type === 'profile'
      ? { p_type: 'profile', p_user: r.target_user }
      : { p_type: r.target_type, p_id: r.target_id });
    if (!data || data === true) {
      box.append(note(t('admin.content_gone')));
      return;
    }
    if (r.target_type === 'post') {
      box.append(el('p', 'admin-meta', t('admin.by', { name: data.nickname }) + ' · ' + when(data.created_at) + (data.is_private ? ' · ' + t('admin.private_account') : '')));
      box.append(el('h5', 'admin-content-title', data.title));
      box.append(el('div', 'admin-text', data.content));
      const imgs = el('div', 'admin-images');
      for (const path of data.images || []) {
        const fig = el('figure', 'admin-figure');
        const img = el('img');
        img.alt = t('admin.photo_alt');
        const { data: signed } = await db.storage.from('post-images').createSignedUrl(path, 600);
        if (signed && signed.signedUrl) img.src = signed.signedUrl;
        fig.append(img, button(t('admin.a_remove_photo'), async function () {
          if (!confirm(t('admin.confirm_photo'))) return;
          const removed = await call('admin_remove_photo', { p_post: data.id, p_path: path });
          if (removed) {
            await removeTrash([{ bucket: 'post-images', path: path }]);
            afterAction(t('admin.done'));
          }
        }, 'danger'));
        imgs.append(fig);
      }
      box.append(imgs);
    } else if (r.target_type === 'comment') {
      box.append(el('p', 'admin-meta', t('admin.by', { name: data.nickname }) + ' · ' + when(data.created_at)));
      box.append(el('div', 'admin-text', data.content));
      if (data.post_title) box.append(el('p', 'admin-meta', t('admin.on_post', { title: data.post_title })));
    } else {
      if (data.avatar_path) {
        const img = el('img', 'admin-avatar');
        img.alt = t('admin.photo_alt');
        img.src = getAvatarUrl(data.avatar_path);
        box.append(img);
      }
      box.append(el('p', null, t('admin.nick', { name: data.nickname })));
      box.append(el('div', 'admin-text', data.bio || t('admin.no_bio')));
      box.append(el('p', 'admin-meta', t('admin.joined', { date: dayOnly(data.created_at) }) + (data.is_private ? ' · ' + t('admin.private_account') : '')));
    }
  }

  async function postState(id, state, memo) {
    const key = state === 'removed' ? 'admin.confirm_remove_post' : state === 'review' ? 'admin.confirm_review' : 'admin.confirm_restore';
    if (!confirm(t(key))) return;
    if (await call('admin_set_post_state', { p_post: id, p_state: state, p_note: memo || null })) afterAction(t('admin.done'));
  }
  async function commentState(id, state, memo) {
    if (!confirm(t(state === 'removed' ? 'admin.confirm_remove_comment' : 'admin.confirm_restore'))) return;
    if (await call('admin_set_comment_state', { p_comment: id, p_state: state, p_note: memo || null })) afterAction(t('admin.done'));
  }
  async function clearProfile(user, fields) {
    if (!confirm(t('admin.confirm_profile'))) return;
    const res = await call('admin_clear_profile', { p_user: user, p_fields: fields });
    if (!res) return;
    if (res.avatar) await removeTrash([{ bucket: 'avatars', path: res.avatar }]);
    afterAction(t('admin.done'));
  }

  // 사람에게 하는 조치(신고 화면·회원 화면 공통)
  function userActions(userId, suspended, refresh) {
    const box = el('div', 'admin-actions');
    box.append(button(t('admin.a_warn'), async function () {
      const msg = prompt(t('admin.warn_prompt'));
      if (!msg || !msg.trim()) return;
      if (await call('admin_warn', { p_user: userId, p_message: msg.trim().slice(0, 500) })) afterAction(t('admin.done_sent'), refresh);
    }));
    [[7, 'admin.a_suspend7'], [30, 'admin.a_suspend30'], [null, 'admin.a_suspend_forever']].forEach(function (s) {
      box.append(button(t(s[1]), async function () {
        const reason = prompt(t('admin.suspend_prompt'));
        if (!reason || !reason.trim()) return;
        if (await call('admin_suspend', { p_user: userId, p_days: s[0], p_reason: reason.trim().slice(0, 300) })) afterAction(t('admin.done'), refresh);
      }, 'danger'));
    });
    if (suspended) {
      box.append(button(t('admin.a_unsuspend'), async function () {
        if (!confirm(t('admin.confirm_unsuspend'))) return;
        if (await call('admin_unsuspend', { p_user: userId })) afterAction(t('admin.done'), refresh);
      }));
    }
    box.append(button(t('admin.a_support'), async function () {
      if (!confirm(t('admin.confirm_support'))) return;
      if (await call('admin_send_support', { p_user: userId })) afterAction(t('admin.done_sent'), refresh);
    }));
    const info = el('a', 'admin-link', t('admin.a_user_info'));
    info.href = 'admin.html?tab=users&user=' + encodeURIComponent(userId);
    box.append(info);
    return box;
  }

  // 처리 결과를 화면 위 상태 줄에 알리고(화면 읽기 프로그램도 읽음) 목록을 새로 그린다
  const statusLine = document.getElementById('admin-status');
  function flash(text) {
    if (!statusLine) return;
    statusLine.textContent = text;
    clearTimeout(flash.timer);
    flash.timer = setTimeout(function () { statusLine.textContent = ''; }, 6000);
  }
  function afterAction(text, refresh) {
    flash(text);
    (refresh || render)();
  }

  // ---------- 회원 ----------
  async function renderUsers() {
    const one = params.get('user');
    panel.replaceChildren();
    const form = el('form', 'admin-search');
    const label = el('label', null, t('admin.u_search'));
    label.htmlFor = 'admin-user-q';
    const input = el('input');
    input.id = 'admin-user-q';
    input.type = 'search';
    input.maxLength = 20;
    input.value = params.get('q') || '';
    const go = el('button', null, t('admin.u_search_btn'));
    go.type = 'submit';
    form.append(label, input, go);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      window.location.href = 'admin.html?tab=users&q=' + encodeURIComponent(input.value.trim());
    });
    panel.append(form);

    const listBox = el('div');
    panel.append(listBox);
    listBox.append(note(t('common.loading')));
    const rows = await call('admin_users', one ? { p_user: one } : { p_query: params.get('q') || null, p_limit: 50 });
    if (!rows) return;
    listBox.replaceChildren();
    if (rows.length === 0) {
      listBox.append(note(t('admin.u_none')));
      return;
    }
    if (!one) listBox.append(el('p', 'admin-hint', t('admin.u_hint')));
    const ul = el('ul', 'admin-list');
    rows.forEach(function (u) {
      const li = el('li', 'admin-card');
      const top = el('div', 'admin-card-top');
      const name = el('a', 'admin-preview', u.nickname);
      name.href = 'admin.html?tab=users&user=' + encodeURIComponent(u.id);
      top.append(name);
      if (u.is_admin) top.append(el('span', 'badge', t('admin.badge_admin')));
      if (u.suspended) top.append(el('span', 'admin-state state-removed', t('admin.suspended_now')));
      if (u.is_private) top.append(el('span', 'admin-state', t('admin.private_account')));
      li.append(top);
      li.append(el('p', 'admin-meta', t('admin.u_stats', {
        joined: dayOnly(u.created_at), posts: u.posts, comments: u.comments,
        received: u.reports_received, made: u.reports_made, actions: u.actions,
      })));
      if (u.suspended) {
        li.append(el('p', 'admin-meta', t('admin.u_suspend_info', { until: u.suspend_until ? when(u.suspend_until) : t('suspend.forever'), reason: u.suspend_reason || '-' })));
      }
      if (one) {
        const blog = el('a', 'admin-link', t('admin.u_blog'));
        blog.href = 'author.html?id=' + encodeURIComponent(u.id);
        li.append(blog);
        if (!u.is_admin) li.append(el('h4', null, t('admin.user_actions', { name: u.nickname })), userActions(u.id, u.suspended, renderUsers));
      }
      ul.append(li);
    });
    listBox.append(ul);

    if (one) {
      listBox.append(el('h3', null, t('admin.u_history')));
      const logs = await call('admin_logs', { p_user: one, p_limit: 100 });
      listBox.append(renderLogList(logs || []));
    }
  }

  // ---------- 의견 ----------
  let feedbackAll = params.get('all') === '1';
  async function renderFeedback() {
    panel.replaceChildren(note(t('common.loading')));
    const rows = await call('admin_feedback', { p_unread_only: !feedbackAll, p_limit: 200 });
    if (!rows) return;
    panel.replaceChildren();
    const filter = el('div', 'admin-filter');
    [[false, 'admin.f_unread'], [true, 'admin.f_all']].forEach(function (f) {
      const b = button(t(f[1]), function () {
        feedbackAll = f[0];
        renderFeedback();
      }, f[0] === feedbackAll ? 'chip chip-on' : 'chip');
      b.setAttribute('aria-pressed', f[0] === feedbackAll ? 'true' : 'false');
      filter.append(b);
    });
    const unreadIds = rows.filter(function (f) { return !f.read_at; }).map(function (f) { return f.id; });
    if (unreadIds.length) {
      filter.append(button(t('admin.f_mark_all'), async function () {
        if (await call('admin_mark_feedback', { p_ids: unreadIds, p_read: true })) renderFeedback();
      }));
    }
    panel.append(filter);
    if (rows.length === 0) {
      panel.append(note(t(feedbackAll ? 'admin.f_none' : 'admin.f_none_unread')));
      return;
    }
    const ul = el('ul', 'admin-list');
    rows.forEach(function (f) {
      const li = el('li', 'admin-card' + (f.read_at ? '' : ' unread'));
      const top = el('div', 'admin-card-top');
      top.append(el('span', 'badge', t('fb.k_' + f.kind)));
      const who = el('a', null, f.nickname || '?');
      who.href = 'admin.html?tab=users&user=' + encodeURIComponent(f.user_id);
      top.append(who, el('span', 'admin-meta', when(f.created_at)));
      li.append(top, el('div', 'admin-text', f.message));
      li.append(button(t(f.read_at ? 'admin.f_mark_unread' : 'admin.f_mark_read'), async function () {
        if (await call('admin_mark_feedback', { p_ids: [f.id], p_read: !f.read_at })) renderFeedback();
      }));
      ul.append(li);
    });
    panel.append(ul);
  }

  // ---------- 공지 ----------
  async function renderNotice() {
    panel.replaceChildren();

    // 1) 전체 공지(알림센터)
    const bc = el('form', 'admin-form');
    bc.append(el('h3', null, t('admin.n_broadcast')), el('p', 'admin-hint', t('admin.n_broadcast_hint')));
    const bcLabel = el('label', null, t('admin.n_message'));
    bcLabel.htmlFor = 'admin-bc';
    const bcText = el('textarea');
    bcText.id = 'admin-bc';
    bcText.rows = 3;
    bcText.maxLength = 500;
    bcText.required = true;
    const bcBtn = el('button', null, t('admin.n_send_all'));
    bcBtn.type = 'submit';
    bc.append(bcLabel, bcText, bcBtn);
    bc.addEventListener('submit', async function (e) {
      e.preventDefault();
      const msg = bcText.value.trim();
      if (!msg || !confirm(t('admin.confirm_broadcast'))) return;
      const n = await call('admin_broadcast', { p_message: msg });
      if (n !== null) {
        bcText.value = '';
        flash(t('admin.n_sent', { n: n === true ? 0 : n }));
      }
    });
    panel.append(bc);

    // 2) 메인 상단 공지 띠
    const { data: current } = await db.from('site_settings').select('key, value');
    const map = {};
    (current || []).forEach(function (row) { map[row.key] = row.value; });
    const bn = el('form', 'admin-form');
    bn.append(el('h3', null, t('admin.n_banner')), el('p', 'admin-hint', t('admin.n_banner_hint')));
    function field(id, labelKey, value) {
      const l = el('label', null, t(labelKey));
      l.htmlFor = id;
      const i = el('input');
      i.id = id;
      i.maxLength = 300;
      i.value = value || '';
      bn.append(l, i);
      return i;
    }
    const ko = field('admin-banner-ko', 'admin.n_banner_ko', map.notice_ko);
    const en = field('admin-banner-en', 'admin.n_banner_en', map.notice_en);
    const save = el('button', null, t('admin.n_save'));
    save.type = 'submit';
    const clear = button(t('admin.n_clear'), async function () {
      if (await call('admin_set_notice', { p_ko: '', p_en: '' })) afterAction(t('admin.done'));
    });
    const row = el('div', 'admin-actions');
    row.append(save, clear);
    bn.append(row);
    bn.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (await call('admin_set_notice', { p_ko: ko.value, p_en: en.value })) afterAction(t('admin.done'));
    });
    panel.append(bn);
  }

  // ---------- 활동 기록 ----------
  function logText(l) {
    const d = l.detail || {};
    let target = l.target_nickname || '';
    if (l.target_type && l.target_type !== 'user' && l.target_id) target += (target ? ' · ' : '') + t(LABEL_TYPE[l.target_type] || 'admin.type_post') + ' #' + l.target_id;
    let extra = '';
    if (l.action === 'suspend') extra = (d.days ? t('admin.days', { n: d.days }) : t('suspend.forever')) + ' · ' + (d.reason || '');
    else if (l.action === 'warn' || l.action === 'broadcast') extra = d.message || '';
    else if (l.action === 'report_close') extra = t(d.result === 'resolved' ? 'admin.closed_actioned' : 'admin.closed_none') + (d.note ? ' · ' + d.note : '');
    else if (d.note) extra = d.note;
    return [t('admin.log_' + l.action) || l.action, target, extra].filter(Boolean).join(' · ');
  }
  function renderLogList(logs) {
    const ul = el('ul', 'admin-log');
    if (logs.length === 0) ul.append(el('li', 'state-message', t('admin.l_none')));
    logs.forEach(function (l) {
      const li = el('li');
      li.append(el('span', 'admin-meta', when(l.created_at) + ' · ' + (l.admin_nickname || '?')), el('span', null, logText(l)));
      ul.append(li);
    });
    return ul;
  }
  async function renderLog() {
    panel.replaceChildren(el('p', 'admin-hint', t('admin.l_hint')));
    let before = null;
    const box = el('div');
    const more = button(t('feed.more'), load);
    panel.append(box, more);
    async function load() {
      more.hidden = true;
      const logs = await call('admin_logs', { p_limit: 100, p_before: before });
      if (!logs) return;
      box.append(renderLogList(logs));
      if (logs.length) before = logs[logs.length - 1].id;
      more.hidden = logs.length < 100;
    }
    await load();
  }

  function render() {
    if (tab === 'reports') return renderReports();
    if (tab === 'users') return renderUsers();
    if (tab === 'feedback') return renderFeedback();
    if (tab === 'notice') return renderNotice();
    if (tab === 'log') return renderLog();
    return renderDash();
  }
  await render();
})();
