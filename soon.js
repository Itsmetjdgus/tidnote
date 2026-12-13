// 104일차: 베타 오픈 전 안내 페이지(soon.html)
// - 언어: 이 페이지에서 직접 고른 적이 있으면 그 언어, 없으면 사용 지역(기기 시간대)이 한국(Asia/Seoul)이면 한국어, 그 밖은 영어
// - 남은 날짜(D-n), 오픈 시각이 지나면 홈으로
// - 팀 미리보기: soon.html#preview=코드 (코드는 저장소에 없고, 여기에는 SHA-256 값만 있다) / soon.html#preview-off 로 끄기
(function () {
  const OPEN_AT = Date.UTC(2026, 11, 31, 15, 0, 0); // 2027-01-01 00:00 KST (gate.js 와 같은 값)
  const PREVIEW_HASH = '4b9a842d0bdc49edf632199c3d1be1bc2a047eae162fe5dc08f2b252317d4175';
  const PREVIEW_KEY = 'tidnote_preview';

  if (Date.now() >= OPEN_AT) {
    window.location.replace('index.html');
    return;
  }

  function soonLang() {
    try {
      const saved = localStorage.getItem('tidnote_lang');
      if (saved === 'ko' || saved === 'en') return saved;
    } catch (e) {}
    let zone = '';
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    if (zone) return zone === 'Asia/Seoul' ? 'ko' : 'en';
    return (navigator.language || 'en').toLowerCase().indexOf('ko') === 0 ? 'ko' : 'en';
  }
  let lang = soonLang();
  function tr(key, vars) {
    let text = (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
    if (vars) Object.keys(vars).forEach(function (k) { text = text.split('{' + k + '}').join(String(vars[k])); });
    return text;
  }

  function countdown() {
    const left = OPEN_AT - Date.now();
    const days = Math.ceil(left / 86400000);
    const big = document.getElementById('soon-dday');
    const small = document.getElementById('soon-left');
    if (days > 1) {
      big.textContent = 'D-' + days;
      small.textContent = tr('soon.days', { n: days });
    } else {
      const hours = Math.max(1, Math.ceil(left / 3600000));
      big.textContent = 'D-1';
      small.textContent = tr('soon.hours', { n: hours });
    }
  }

  function apply() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach(function (el) { el.textContent = tr(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-aria-label]').forEach(function (el) { el.setAttribute('aria-label', tr(el.dataset.i18nAriaLabel)); });
    document.querySelectorAll('[data-i18n-alt]').forEach(function (el) { el.alt = tr(el.dataset.i18nAlt); });
    document.title = tr('title.soon');
    // 예시 카드의 동그라미 글자는 이름 첫 글자(언어에 따라 바뀜)
    document.querySelectorAll('.soon-who').forEach(function (w) {
      const av = w.querySelector('.soon-av');
      const name = w.querySelector('[data-i18n]');
      if (av && name) av.textContent = name.textContent.charAt(0);
    });
    const select = document.getElementById('soon-lang');
    if (select) select.value = lang;
    countdown();
  }

  async function sha256(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  async function checkPreview() {
    const hash = window.location.hash;
    if (hash === '#preview-off') {
      try { localStorage.removeItem(PREVIEW_KEY); } catch (e) {}
      history.replaceState(null, '', 'soon.html');
    } else if (hash.indexOf('#preview=') === 0 && window.crypto && crypto.subtle) {
      const code = decodeURIComponent(hash.slice(9));
      history.replaceState(null, '', 'soon.html');
      if (await sha256(code) === PREVIEW_HASH) {
        try { localStorage.setItem(PREVIEW_KEY, '1'); } catch (e) {}
        window.location.replace('index.html');
        return;
      }
    }
    let on = false;
    try { on = localStorage.getItem(PREVIEW_KEY) === '1'; } catch (e) {}
    document.getElementById('soon-preview').hidden = !on;
  }

  document.getElementById('soon-lang').addEventListener('change', function (e) {
    lang = e.target.value === 'ko' ? 'ko' : 'en';
    try { localStorage.setItem('tidnote_lang', lang); } catch (err) {}
    apply();
  });

  apply();
  // i18n.js 가 문서를 다 읽은 뒤(DOMContentLoaded) 기기 언어로 한 번 더 바꾸므로, 그 뒤에 이 페이지 언어로 다시 적용한다
  document.addEventListener('DOMContentLoaded', apply);
  checkPreview();
  window.addEventListener('hashchange', checkPreview);
  setInterval(countdown, 60000);
})();
