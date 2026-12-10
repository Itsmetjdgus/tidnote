// 96일차: 이메일 인증번호 입력 칸(회원가입 직후, 인증 안 된 계정으로 로그인할 때 공통)
// 인증 메일에 들어 있는 숫자(Supabase 이메일 양식의 {{ .Token }})를 입력하면 인증과 로그인이 함께 끝난다.
// 메일 속 링크를 눌러 인증해도 된다(예전 방식도 그대로 동작).
// 사용: createEmailCodeForm(email, { onVerified: function () {...}, sendNow: false })
function createEmailCodeForm(email, opts) {
  opts = opts || {};
  const box = document.createElement('div');
  box.className = 'otp-box';

  const title = document.createElement('h3');
  title.className = 'otp-title';
  title.textContent = t('otp.title');
  const desc = document.createElement('p');
  desc.className = 'otp-desc';
  desc.textContent = t('otp.desc', { email: email });

  const form = document.createElement('form');
  form.className = 'write-form otp-form';
  form.noValidate = true;
  const id = 'otp-' + Math.random().toString(36).slice(2, 8);
  const label = document.createElement('label');
  label.setAttribute('for', id);
  label.textContent = t('otp.label');
  const input = document.createElement('input');
  input.id = id;
  input.type = 'text';
  input.inputMode = 'numeric';
  input.autocomplete = 'one-time-code';
  input.maxLength = 10;
  input.placeholder = t('otp.ph');
  input.className = 'otp-input';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = t('otp.verify');
  const msg = document.createElement('p');
  msg.className = 'form-message';
  msg.setAttribute('role', 'status');

  const resend = document.createElement('button');
  resend.type = 'button';
  resend.className = 'link-button otp-resend';
  let wait = 0;
  let timer = null;
  function paintResend() {
    resend.disabled = wait > 0;
    resend.textContent = wait > 0 ? t('otp.resend_wait', { n: wait }) : t('otp.resend');
  }
  function startWait(sec) {
    wait = sec;
    paintResend();
    clearInterval(timer);
    timer = setInterval(function () {
      wait -= 1;
      paintResend();
      if (wait <= 0) clearInterval(timer);
    }, 1000);
  }
  async function sendCode() {
    resend.disabled = true;
    const { error } = await db.auth.resend({ type: 'signup', email: email });
    if (error) {
      const limited = error.status === 429 || /rate_limit/.test(error.code || '');
      msg.className = 'form-message';
      msg.textContent = t(limited ? 'login.rate_limited' : 'login.resend_failed');
      startWait(limited ? 60 : 5);
      return;
    }
    msg.className = 'form-message ok';
    msg.textContent = t('otp.resent');
    startWait(60);
  }
  resend.addEventListener('click', sendCode);

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    const code = input.value.replace(/\D/g, '');
    if (!code) {
      msg.className = 'form-message';
      msg.textContent = t('otp.empty');
      input.focus();
      return;
    }
    submit.disabled = true;
    msg.className = 'form-message';
    msg.textContent = t('otp.verifying');
    // 'email' 이 지금 방식, 'signup' 은 예전 방식(둘 중 맞는 쪽으로 확인됨)
    let result = await db.auth.verifyOtp({ email: email, token: code, type: 'email' });
    if (result.error) result = await db.auth.verifyOtp({ email: email, token: code, type: 'signup' });
    if (result.error || !result.data || !result.data.session) {
      submit.disabled = false;
      msg.textContent = t(result.error && (result.error.status === 429) ? 'login.rate_limited' : 'otp.wrong');
      input.select();
      return;
    }
    msg.className = 'form-message ok';
    msg.textContent = t('otp.done');
    clearInterval(timer);
    if (typeof opts.onVerified === 'function') opts.onVerified();
  });

  form.append(label, input, submit, msg);
  box.append(title, desc);
  if (opts.note) {
    const note = document.createElement('p');
    note.className = 'otp-note';
    note.textContent = opts.note;
    box.append(note);
  }
  box.append(form, resend);
  if (opts.sendNow) sendCode();
  else startWait(opts.waitFirst === 0 ? 0 : 60);
  setTimeout(function () { input.focus(); }, 0);
  return box;
}
