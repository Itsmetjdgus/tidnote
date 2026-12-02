(async function () {
  const header = document.getElementById('author-header');
  const list = document.getElementById('author-posts');
  const authorId = new URLSearchParams(window.location.search).get('id');
    document.title = t('title.author');

  if (!authorId) {
    header.textContent = t('profile.not_found');
    return;
  }

  const { data: profile, error } = await db
    .from('profiles')
    .select('id, nickname')
    .eq('id', authorId)
    .maybeSingle();

  if (error || !profile) {
    header.textContent = t('profile.not_found');
    return;
  }

  document.title = profile.nickname + ' - Tidnote';

  header.innerHTML = '';
  const postsHeading = document.getElementById('posts-heading');
  postsHeading.textContent = t('profile.posts_of', { name: profile.nickname });

  const { data: posts, error: postsError } = await db
    .from('posts')
    .select('id, title, content, created_at, image_path, images, category, categories, tags, comments(count)')
    .eq('author_id', authorId)
    .order('created_at', { ascending: false });

  if (postsError) {
    list.textContent = t('blog.load_failed');
    return;
  }

  if (posts.length === 0) {
    // 87일차: 이용이 제한된(정지된) 계정이면 그렇다고 알려 준다
    try {
      const { data: restricted } = await db.rpc('is_suspended', { p_user: authorId });
      if (restricted === true) {
        list.textContent = t('suspend.profile_notice');
        return;
      }
    } catch (e) {}
    // 내가 차단한 계정이면 글이 없는 것이 아니라 숨겨진 것이므로 이유를 알려 준다
    const relation = await getBlockRelation(authorId);
    list.textContent = relation === 'blocking' ? t('block.hidden_posts') : t('blog.empty');
    return;
  }

    posts.forEach((post) => list.append(renderPostCard(post, false)));
  fillPostImages(list);
  if (typeof fillLikes === 'function') fillLikes(list);
})();