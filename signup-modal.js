// 회원가입 창(모달). nav.js의 openSignup()이 필요할 때 불러온다.
// "만 14세 이상, 약관 동의"는 여기서만 받는다(로그인에서는 받지 않는다).
// 약관 버전(TERMS_VERSION)은 nav.js 에 있다.

function showSignupModal() {
  if (document.getElementById('signup-modal')) return;

  const previousFocus = document.activeElement;
  const onLoginPage = window.location.pathname.endsWith('login.html');

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'signup-modal';

  const dialog = document.createElement('div');
  dialog.className = 'modal';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'signup-title');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'modal-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', t('common.close'));

  const logo = document.createElement('img');
  logo.className = 'modal-logo';
  logo.src = 'logo-96.png';
  logo.alt = '';

  const title = document.createElement('h2');
  title.id = 'signup-title';
  title.textContent = t('signup.title');

  const sub = document.createElement('p');
  sub.className = 'modal-sub';
  sub.textContent = t('signup.subtitle');

  const form = document.createElement('form');
  form.className = 'write-form';
  form.noValidate = true;

  function makeField(labelKey, type, id, autocomplete) {
    const label = document.createElement('label');
    label.textContent = t(labelKey);
    label.setAttribute('for', id);
    const input = document.createElement('input');
    input.type = type;
    input.id = id;
    input.autocomplete = autocomplete;
    return { label: label, input: input };
  }

  const email = makeField('signup.email', 'email', 'signup-email', 'email');
  const pw = makeField('signup.password', 'password', 'signup-password', 'new-password');
  const pw2 = makeField('signup.confirm', 'password', 'signup-password2', 'new-password');

  // 약관 동의 (링크는 새 탭에서 열려서 입력한 내용이 사라지지 않는다)
  function legalLink(href, text) {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = text;
    return a;
  }

  const agreeLabel = document.createElement('label');
  agreeLabel.className = 'check';
  const agreeBox = document.createElement('input');
  agreeBox.type = 'checkbox';
  const agreeText = document.createElement('span');
  agreeText.append(
    t('signup.agree_before'),
    legalLink('terms.html', t('signup.terms')),
    t('signup.agree_between'),
    legalLink('privacy.html', t('signup.privacy')),
    t('signup.agree_after')
  );
  agreeLabel.append(agreeBox, agreeText);

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = t('signup.submit');

  const msg = document.createElement('p');
  msg.className = 'form-message';
  msg.setAttribute('role', 'status');

  form.append(
    email.label, email.input,
    pw.label, pw.input,
    pw2.label, pw2.input,
    agreeLabel,
    submit, msg
  );

  // 이미 계정이 있는 경우
  const foot = document.createElement('p');
  foot.className = 'modal-foot';
  foot.append(t('signup.have_account') + ' ');
  if (onLoginPage) {
    const stay = document.createElement('button');
    stay.type = 'button';
    stay.className = 'link-button';
    stay.textContent = t('signup.login');
    stay.addEventListener('click', closeModal);
    foot.append(stay);
  } else {
    const loginLink = document.createElement('a');
    loginLink.href = 'login.html';
    loginLink.textContent = t('signup.login');
    loginLink.addEventListener('click', function (event) {
      event.preventDefault();
      closeModal(function () { openLogin(); });
    });
    foot.append(loginLink);
  }

  function closeModal(after) {
    document.removeEventListener('keydown', onKeydown);
    document.body.style.overflow = '';
    removeOverlay(overlay, function () {
      if (typeof after === 'function') after();
      else if (previousFocus && previousFocus.focus) previousFocus.focus();
    });
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      closeModal();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = dialog.querySelectorAll('a[href], button, input');
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  closeBtn.addEventListener('click', closeModal);

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    msg.className = 'form-message';
    msg.textContent = '';

    if (!agreeBox.checked) {
      msg.textContent = t('signup.need_agree');
      return;
    }
    if (pw.input.value.length < 8) {
      msg.textContent = t('signup.pw_short');
      return;
    }
    if (pw.input.value !== pw2.input.value) {
      msg.textContent = t('signup.pw_mismatch');
      return;
    }

    submit.disabled = true;
    msg.textContent = t('signup.working');

    const { data, error } = await db.auth.signUp({
      email: email.input.value.trim(),
      password: pw.input.value,
      options: { data: { terms_version: TERMS_VERSION } },
    });

    if (error) {
      const code = error.code || '';
      if (code === 'user_already_exists' || code === 'email_exists') {
        msg.textContent = t('signup.exists');
      } else if (code === 'weak_password') {
        msg.textContent = t('reset.weak');
      } else if (code === 'email_address_invalid' || code === 'validation_failed') {
        msg.textContent = t('signup.bad_email');
      } else if (error.status === 429 || code.indexOf('rate_limit') !== -1) {
        msg.textContent = t('signup.rate_limited');
      } else {
        msg.textContent = t('signup.failed');
      }
      submit.disabled = false;
      return;
    }

    if (data.session) {
      if (onLoginPage) {
        window.location.href = 'index.html';
      } else {
        window.location.reload();
      }
      return;
    }

    // 96일차: 링크를 누르러 메일함에 가는 대신, 메일 속 인증번호를 이 창에 바로 입력한다
    const address = email.input.value.trim();
    try {
      if (typeof createEmailCodeForm !== 'function') await loadScript('email-otp.js');
    } catch (e) {}
    if (typeof createEmailCodeForm === 'function') {
      form.hidden = true;
      sub.hidden = true;
      const otp = createEmailCodeForm(address, {
        note: t('otp.existing_hint'),
        onVerified: function () {
          if (onLoginPage) window.location.href = 'index.html';
          else window.location.reload();
        },
      });
      form.after(otp);
      return;
    }
    msg.className = 'form-message ok';
    msg.textContent = t('signup.check_email');
  });

  dialog.append(closeBtn, logo, title, sub, form, foot);
  overlay.append(dialog);
  document.body.append(overlay);
  document.body.style.overflow = 'hidden';
  document.addEventListener('keydown', onKeydown);
  email.input.focus();
}