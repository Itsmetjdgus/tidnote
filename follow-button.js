// 88일차: 추천 목록의 팔로우 단추(사람 찾기 화면과 홈 사이드바가 같이 쓴다). people.js 에서 옮겨 옴
// 팔로우 단추: 누르면 팔로우(비공개 계정이면 요청), 다시 누르면 취소. 로그아웃이면 로그인 창
function createFollowButton(person, session) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'follow-btn';
  let state = 'none'; // none | following | requested
  function paint() {
    btn.textContent = t(state === 'none' ? (person.reason === 'follows_you' ? 'suggest.follow_back' : 'suggest.follow') : state === 'requested' ? 'conn.requested' : 'suggest.following');
    btn.classList.toggle('secondary', state !== 'none');
    btn.setAttribute('aria-pressed', state === 'none' ? 'false' : 'true');
    btn.setAttribute('aria-label', btn.textContent + ': ' + person.nickname);
  }
  paint();
  btn.addEventListener('click', async function () {
    if (!session) {
      if (typeof openLogin === 'function') openLogin();
      return;
    }
    btn.disabled = true;
    if (state === 'none') {
      const { data, error } = await db.from('follows').insert({ following_id: person.id }).select('status').maybeSingle();
      if (!error) state = data && data.status === 'pending' ? 'requested' : 'following';
      else alert(t('suggest.failed'));
    } else {
      const { error } = await db.from('follows').delete().eq('follower_id', session.user.id).eq('following_id', person.id);
      if (!error) state = 'none';
      else alert(t('suggest.failed'));
    }
    btn.disabled = false;
    paint();
  });
  return btn;
}
