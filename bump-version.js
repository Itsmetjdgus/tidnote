// 85일차: 배포할 때 css·js 주소 끝의 버전 번호(?v=N)를 한 번에 올린다. 사용법: node bump-version.js  (번호를 1 올림)
//         또는 node bump-version.js 90  (그 번호로)
// 번호가 바뀌면 브라우저가 예전에 저장해 둔 파일 대신 새 파일을 받는다(옛 번역 파일과 새 코드가 섞여 문구가 이름 그대로 보이는 문제 방지).
// 웹사이트에는 쓰이지 않는 개발용 파일입니다. HTML에서 불러오지 마세요.
const fs = require('fs');

const NAV = 'nav.js';
const navSrc = fs.readFileSync(NAV, 'utf8');
const m = navSrc.match(/const ASSET_VERSION = '(\d+)';/);
if (!m) {
  console.error('nav.js 에서 ASSET_VERSION 을 찾지 못했습니다.');
  process.exit(1);
}
const current = Number(m[1]);
const next = process.argv[2] ? Number(process.argv[2]) : current + 1;
if (!Number.isInteger(next) || next <= 0) {
  console.error('버전 번호는 양의 정수여야 합니다.');
  process.exit(1);
}

// 같은 폴더의 파일(주소에 :// 가 없는 것)만 바꾼다. supabase-js(CDN)는 건드리지 않는다
const LOCAL = /((?:src|href)=")((?:\/tidnote\/|\/)?[A-Za-z0-9_-]+\.(?:js|css))(?:\?v=\d+)?(")/g; // 105: tidnote.com 404 페이지의 /파일 도 포함
let pages = 0;
let refs = 0;
fs.readdirSync('.').filter(function (f) { return f.endsWith('.html'); }).forEach(function (file) {
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replace(LOCAL, function (all, a, path, b) {
    refs++;
    return a + path + '?v=' + next + b;
  });
  if (after !== before) {
    fs.writeFileSync(file, after);
    pages++;
  }
});
fs.writeFileSync(NAV, navSrc.replace(m[0], "const ASSET_VERSION = '" + next + "';"));
console.log('버전 ' + current + ' → ' + next + ' (페이지 ' + pages + '개, 주소 ' + refs + '개)');
