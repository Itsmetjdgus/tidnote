// 98일차: 사진 고르기 (휴대폰)
// 휴대폰(손가락으로 누르는 화면)에서 사진 칸을 누르면 "카메라로 찍기 / 앨범에서 고르기"를 먼저 묻는다.
// 처음 한 번은 카메라·앨범을 어떻게 쓰는지 안내하고 동의를 받는다(이 기기 브라우저에 기억).
// PC에서는 예전처럼 바로 파일 고르기 창이 열린다.
//
// 참고: 웹사이트는 앨범 전체를 볼 수 없다. 휴대폰이 보여 주는 고르기 화면에서 사람이 고른 사진만 받는다.
// "카메라로 찍기"는 휴대폰 기본 카메라 앱을 연다(capture). 휴대폰이 카메라 권한을 따로 물을 수 있다.
// 사진은 올리기 전에 image.js 에서 다시 그려 저장하므로 위치 정보(GPS) 같은 촬영 정보가 지워진다.

const PHOTO_OK_KEY = { camera: 'tidnote_photo_ok_camera', album: 'tidnote_photo_ok_album' };

function photoIsTouch() {
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch (e) {
    return false;
  }
}

function photoSeen(kind) {
  try {
    return localStorage.getItem(PHOTO_OK_KEY[kind]) === '1';
  } catch (e) {
    return false;
  }
}

function photoRemember(kind) {
  try {
    localStorage.setItem(PHOTO_OK_KEY[kind], '1');
  } catch (e) { /* 저장이 막힌 브라우저: 다음에 다시 물어본다 */ }
}

// 휴대폰 카메라 앱을 열고, 찍은 사진을 원래 사진 칸에 넣어 원래 처리(change)를 그대로 쓴다.
function photoOpenCamera(input, facing) {
  document.querySelectorAll('input.photo-camera-temp').forEach(function (old) { old.remove(); });
  const tmp = document.createElement('input');
  tmp.type = 'file';
  tmp.accept = 'image/*';
  tmp.setAttribute('capture', facing || 'environment');
  tmp.className = 'photo-camera-temp';
  tmp.hidden = true;
  tmp.addEventListener('change', function () {
    if (tmp.files && tmp.files.length > 0) {
      try {
        input.files = tmp.files;
      } catch (e) {
        input.photoFiles = tmp.files; // 아주 오래된 브라우저: 받는 쪽에서 photoFiles 를 읽는다
      }
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    tmp.remove();
  });
  tmp.addEventListener('cancel', function () { tmp.remove(); });
  document.body.append(tmp);
  tmp.click();
}

function photoOpenAlbum(input) {
  input.photoBypass = true; // 아래 click 가로채기를 한 번 건너뛴다
  input.click();
}

function openPhotoSheet(input, opts) {
  const previous = document.activeElement;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay photo-sheet-overlay';
  const box = document.createElement('div');
  box.className = 'modal photo-sheet';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'photo-sheet-title');
  overlay.append(box);

  function close(back) {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    document.body.style.overflow = '';
    if (back !== false && previous && previous.focus) previous.focus();
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
    if (e.key === 'Tab') { // 창 안에서만 초점이 돌게
      const items = box.querySelectorAll('button, a[href]');
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });

  function button(cls, icon, text, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    if (icon && typeof navIcon === 'function') b.append(navIcon(icon, 22));
    const span = document.createElement('span');
    span.textContent = text;
    b.append(span);
    b.addEventListener('click', onClick);
    return b;
  }
  function heading(text) {
    const h = document.createElement('h2');
    h.id = 'photo-sheet-title';
    h.textContent = text;
    return h;
  }

  // 처음 쓰는 경우의 안내(동의) 화면. "계속"을 누른 바로 그 순간에 카메라·앨범을 연다(휴대폰은 누른 순간에만 열어 준다).
  function showConsent(kind) {
    box.textContent = '';
    box.append(heading(t(kind === 'camera' ? 'photo.cam_title' : 'photo.album_title')));
    const ul = document.createElement('ul');
    ul.className = 'photo-sheet-points';
    ['1', '2', '3'].forEach(function (n) {
      const li = document.createElement('li');
      li.textContent = t((kind === 'camera' ? 'photo.cam_' : 'photo.album_') + n);
      ul.append(li);
    });
    box.append(ul);
    const more = document.createElement('p');
    more.className = 'photo-sheet-note';
    const a = document.createElement('a');
    a.href = 'privacy.html';
    a.textContent = t('photo.privacy_link');
    more.append(a);
    box.append(more);
    const ok = button('photo-sheet-btn primary', null, t('photo.agree'), function () {
      photoRemember(kind);
      close(false);
      if (kind === 'camera') photoOpenCamera(input, opts.facing);
      else photoOpenAlbum(input);
    });
    const cancel = button('photo-sheet-btn cancel', null, t('photo.cancel'), function () { close(); });
    box.append(ok, cancel);
    ok.focus();
  }

  function choose(kind) {
    if (!photoSeen(kind)) { showConsent(kind); return; }
    close(false);
    if (kind === 'camera') photoOpenCamera(input, opts.facing);
    else photoOpenAlbum(input);
  }

  box.append(heading(opts.title || t('photo.sheet_title')));
  const cam = button('photo-sheet-btn', 'camera', t('photo.take'), function () { choose('camera'); });
  const album = button('photo-sheet-btn', 'image', t('photo.album'), function () { choose('album'); });
  const note = document.createElement('p');
  note.className = 'photo-sheet-note';
  note.textContent = t('photo.gps_note');
  const cancel = button('photo-sheet-btn cancel', null, t('photo.cancel'), function () { close(); });
  box.append(cam, album, note, cancel);

  document.body.append(overlay);
  document.body.style.overflow = 'hidden';
  document.addEventListener('keydown', onKey);
  cam.focus();
}

// 사진 칸(input type=file)에 붙인다. opts: { facing: 'environment' | 'user', title }
function enhancePhotoInput(input, opts) {
  if (!input || input.dataset.photoPicker) return;
  input.dataset.photoPicker = '1';
  opts = opts || {};
  input.addEventListener('click', function (e) {
    if (input.photoBypass) { input.photoBypass = false; return; }
    if (!photoIsTouch()) return;
    e.preventDefault();
    openPhotoSheet(input, opts);
  });
}
