-- Tidnote database schema (recovery reference)
-- Run top to bottom on a NEW Supabase project (SQL Editor).
-- Never put passwords, API keys, or personal data in this file.
-- When you change the database later, append the new SQL at the bottom with a date.

-- ===== 1. posts =====
create table posts (
  id bigint generated always as identity primary key,
  title text not null,
  content text not null,
  author_id uuid default auth.uid() references auth.users(id),
  created_at timestamptz default now()
);

alter table posts enable row level security;

create policy "anyone can read posts"
  on posts for select using (true);

create policy "users can insert own posts"
  on posts for insert to authenticated
  with check (auth.uid() = author_id);

create policy "users can update own posts"
  on posts for update to authenticated
  using (auth.uid() = author_id);

create policy "users can delete own posts"
  on posts for delete to authenticated
  using (auth.uid() = author_id);

-- ===== 2. profiles =====
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  nickname text not null check (char_length(nickname) between 2 and 20),
  created_at timestamptz default now()
);

alter table profiles enable row level security;

create policy "anyone can read profiles"
  on profiles for select using (true);

create policy "users can update own profile"
  on profiles for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, nickname)
  values (new.id, 'user_' || substr(new.id::text, 1, 8));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

alter table posts
  add constraint posts_author_profile_fkey
  foreign key (author_id) references profiles(id);

-- ===== 3. post images =====
alter table posts add column image_path text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'post-images', 'post-images', true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing;

create policy "anyone can view post images"
  on storage.objects for select
  using (bucket_id = 'post-images');

create policy "users can upload to own folder"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'post-images'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "users can delete own images"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'post-images'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ===== 4. comments =====
create table comments (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  author_id uuid not null default auth.uid() references profiles(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 1000),
  created_at timestamptz default now()
);

create index comments_post_id_idx on comments (post_id, created_at);

alter table comments enable row level security;

create policy "anyone can read comments"
  on comments for select using (true);

create policy "users can add own comments"
  on comments for insert to authenticated
  with check (auth.uid() = author_id);

create policy "author or post owner can delete comments"
  on comments for delete to authenticated
  using (
    auth.uid() = author_id
    or exists (
      select 1 from posts p
      where p.id = comments.post_id and p.author_id = auth.uid()
    )
  );

-- ===== 5. constraints, anti-forgery, rate limits =====
alter table posts
  add constraint posts_title_length check (char_length(title) between 1 and 100);

alter table posts
  add constraint posts_content_length check (char_length(content) between 1 and 20000);

alter table posts
  add constraint posts_image_path_owner
  check (image_path is null or image_path like author_id::text || '/%');

create or replace function public.protect_post_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
  else
    new.created_at := old.created_at;
    new.author_id := old.author_id;
  end if;
  return new;
end;
$$;

create trigger protect_post_columns_trigger
  before insert or update on public.posts
  for each row execute function public.protect_post_columns();

create or replace function public.set_comment_created_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.created_at := now();
  return new;
end;
$$;

create trigger set_comment_created_at_trigger
  before insert on public.comments
  for each row execute function public.set_comment_created_at();

create or replace function public.limit_post_rate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (
    select count(*) from public.posts
    where author_id = new.author_id
      and created_at > now() - interval '1 minute'
  ) >= 3 then
    raise exception 'Too many posts. Please wait a moment.';
  end if;
  return new;
end;
$$;

create trigger limit_post_rate_trigger
  before insert on public.posts
  for each row execute function public.limit_post_rate();

create or replace function public.limit_comment_rate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (
    select count(*) from public.comments
    where author_id = new.author_id
      and created_at > now() - interval '1 minute'
  ) >= 5 then
    raise exception 'Too many comments. Please wait a moment.';
  end if;
  return new;
end;
$$;

create trigger limit_comment_rate_trigger
  before insert on public.comments
  for each row execute function public.limit_comment_rate();

  -- 2026-10-30: block '@' in nicknames (avoid exposing email addresses)
alter table profiles
  add constraint profiles_nickname_no_at check (nickname !~ '@');

  -- 2026-11-01: reports and account deletion

create table reports (
  id bigint generated always as identity primary key,
  reporter_id uuid not null default auth.uid() references profiles(id) on delete cascade,
  target_type text not null check (target_type in ('post', 'comment')),
  target_id bigint not null,
  reason text not null check (reason in ('spam', 'harassment', 'privacy', 'illegal', 'other')),
  details text check (details is null or char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  created_at timestamptz not null default now(),
  unique (reporter_id, target_type, target_id)
);

alter table reports enable row level security;

create policy "users can create reports"
  on reports for insert to authenticated
  with check (auth.uid() = reporter_id and status = 'open');

create or replace function public.prepare_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.created_at := now();

  if (
    select count(*) from public.reports
    where reporter_id = new.reporter_id
      and created_at > now() - interval '10 minutes'
  ) >= 5 then
    raise exception 'Too many reports. Please wait a moment.';
  end if;

  return new;
end;
$$;

drop trigger if exists prepare_report_trigger on public.reports;

create trigger prepare_report_trigger
  before insert on public.reports
  for each row execute function public.prepare_report();

create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  delete from public.posts where author_id = auth.uid();
  delete from auth.users where id = auth.uid();
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- 2026-11-05: add 'self_harm' to report reasons

alter table reports drop constraint if exists reports_reason_check;

alter table reports
  add constraint reports_reason_check
  check (reason in ('spam', 'harassment', 'privacy', 'illegal', 'self_harm', 'other'));

-- 2026-11-08: F1 follow, private account, block

-- 1. profiles: account privacy
alter table profiles add column if not exists is_private boolean not null default false;

-- 2. unique nickname (case-insensitive)
create unique index if not exists profiles_nickname_lower_idx on profiles (lower(nickname));

-- 3. blocks
create table if not exists blocks (
  blocker_id uuid not null default auth.uid() references profiles(id) on delete cascade,
  blocked_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

alter table blocks enable row level security;

create policy "blocker can read own blocks"
  on blocks for select to authenticated
  using (auth.uid() = blocker_id);

create policy "users can create own blocks"
  on blocks for insert to authenticated
  with check (auth.uid() = blocker_id);

create policy "blocker can delete own blocks"
  on blocks for delete to authenticated
  using (auth.uid() = blocker_id);

-- 4. follows
create table if not exists follows (
  follower_id uuid not null default auth.uid() references profiles(id) on delete cascade,
  following_id uuid not null references profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  primary key (follower_id, following_id),
  check (follower_id <> following_id)
);

create index if not exists follows_following_idx on follows (following_id, status);

alter table follows enable row level security;

create policy "parties can read follows"
  on follows for select to authenticated
  using (auth.uid() = follower_id or auth.uid() = following_id);

create policy "users can create own follows"
  on follows for insert to authenticated
  with check (auth.uid() = follower_id);

create policy "followed user can update follows"
  on follows for update to authenticated
  using (auth.uid() = following_id)
  with check (auth.uid() = following_id);

create policy "parties can delete follows"
  on follows for delete to authenticated
  using (auth.uid() = follower_id or auth.uid() = following_id);

-- 5. follow triggers
create or replace function public.prepare_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_private boolean;
begin
  if exists (
    select 1 from public.blocks b
    where b.blocker_id = new.following_id and b.blocked_id = new.follower_id
  ) then
    raise exception 'Unable to follow this user.';
  end if;

  select is_private into target_private
  from public.profiles where id = new.following_id;

  new.status := case when coalesce(target_private, true) then 'pending' else 'accepted' end;
  new.created_at := now();

  if (
    select count(*) from public.follows
    where follower_id = new.follower_id
      and created_at > now() - interval '10 minutes'
  ) >= 30 then
    raise exception 'Too many follow actions. Please wait a moment.';
  end if;

  return new;
end;
$$;

drop trigger if exists prepare_follow_trigger on public.follows;

create trigger prepare_follow_trigger
  before insert on public.follows
  for each row execute function public.prepare_follow();

create or replace function public.protect_follow_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.follower_id := old.follower_id;
  new.following_id := old.following_id;
  new.created_at := old.created_at;
  return new;
end;
$$;

drop trigger if exists protect_follow_columns_trigger on public.follows;

create trigger protect_follow_columns_trigger
  before update on public.follows
  for each row execute function public.protect_follow_columns();

-- 6. privacy change and block triggers
create or replace function public.handle_privacy_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.is_private and not new.is_private then
    update public.follows
    set status = 'accepted'
    where following_id = new.id and status = 'pending';
  end if;
  return new;
end;
$$;

drop trigger if exists on_profile_privacy_change on public.profiles;

create trigger on_profile_privacy_change
  after update of is_private on public.profiles
  for each row execute function public.handle_privacy_change();

create or replace function public.handle_block_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.follows
  where (follower_id = new.blocker_id and following_id = new.blocked_id)
     or (follower_id = new.blocked_id and following_id = new.blocker_id);
  return new;
end;
$$;

drop trigger if exists on_block_created on public.blocks;

create trigger on_block_created
  after insert on public.blocks
  for each row execute function public.handle_block_created();

-- 7. who can view an author's content
create or replace function public.can_view_author(author uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    auth.uid() = author
    or (
      not exists (
        select 1 from public.blocks b
        where b.blocker_id = author and b.blocked_id = auth.uid()
      )
      and (
        exists (select 1 from public.profiles p where p.id = author and not p.is_private)
        or exists (
          select 1 from public.follows f
          where f.following_id = author
            and f.follower_id = auth.uid()
            and f.status = 'accepted'
        )
      )
    ),
    false
  );
$$;

-- 8. read rules now follow account privacy
drop policy if exists "anyone can read posts" on posts;

create policy "read posts of viewable authors"
  on posts for select
  using (public.can_view_author(author_id));

drop policy if exists "anyone can read comments" on comments;

create policy "read comments of viewable posts"
  on comments for select
  using (exists (select 1 from posts p where p.id = comments.post_id));

drop policy if exists "users can add own comments" on comments;

create policy "users can add own comments on viewable posts"
  on comments for insert to authenticated
  with check (
    auth.uid() = author_id
    and exists (select 1 from posts p where p.id = comments.post_id)
  );

  -- ============================================
-- 24일차: 프로필 소개글(bio)
-- ============================================
alter table profiles add column if not exists bio text not null default '';

alter table profiles drop constraint if exists profiles_bio_length;
alter table profiles add constraint profiles_bio_length check (char_length(bio) <= 100);

-- ============================================
-- 2026-11-13: 26일차 프로필 사진
-- ============================================

-- 1. profiles: 사진 경로 (본인 폴더 안의 파일만 허용)
alter table profiles add column if not exists avatar_path text;

alter table profiles drop constraint if exists profiles_avatar_path_owner;
alter table profiles
  add constraint profiles_avatar_path_owner
  check (avatar_path is null or avatar_path like id::text || '/%');

-- 2. 공개 저장소 avatars (파일당 512KB, 이미지 형식만)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 524288, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "anyone can view avatars" on storage.objects;
create policy "anyone can view avatars"
  on storage.objects for select
  using (bucket_id = 'avatars');

drop policy if exists "users can upload own avatar" on storage.objects;
create policy "users can upload own avatar"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "users can delete own avatar" on storage.objects;
create policy "users can delete own avatar"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ============================================
-- 2026-11-13: 26일차 사용자(프로필) 신고
-- ============================================
alter table reports
  add column if not exists target_user uuid references profiles(id) on delete cascade;

alter table reports alter column target_id drop not null;

alter table reports drop constraint if exists reports_target_type_check;
alter table reports
  add constraint reports_target_type_check
  check (target_type in ('post', 'comment', 'profile'));

alter table reports drop constraint if exists reports_target_check;
alter table reports
  add constraint reports_target_check
  check (
    (target_type in ('post', 'comment') and target_id is not null and target_user is null)
    or
    (target_type = 'profile' and target_user is not null and target_id is null
       and target_user <> reporter_id)
  );

create unique index if not exists reports_profile_unique
  on reports (reporter_id, target_user)
  where target_type = 'profile';

 -- 29일차: 차단 보강 (limit_blocks, hidden_user_ids, get_block_relation)

-- 1) 차단 목록 최대 200명
create or replace function public.limit_blocks()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select count(*) from public.blocks where blocker_id = new.blocker_id) >= 200 then
    raise exception 'Too many blocked accounts.';
  end if;
  return new;
end;
$$;

drop trigger if exists limit_blocks_trigger on public.blocks;
create trigger limit_blocks_trigger
  before insert on public.blocks
  for each row execute function public.limit_blocks();

-- 2) 나와 차단 관계(내가 차단 + 나를 차단)인 사용자 id 목록
create or replace function public.hidden_user_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select blocked_id from public.blocks where blocker_id = auth.uid()
  union
  select blocker_id from public.blocks where blocked_id = auth.uid();
$$;

-- 3) 특정 사람과의 차단 관계: 'blocking'(내가 차단) / 'blocked'(상대가 나를 차단) / 'none'
create or replace function public.get_block_relation(target uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when exists (select 1 from public.blocks where blocker_id = auth.uid() and blocked_id = target) then 'blocking'
    when exists (select 1 from public.blocks where blocker_id = target and blocked_id = auth.uid()) then 'blocked'
    else 'none'
  end;
$$;

-- 4) 로그인한 사용자만 호출 가능
revoke execute on function public.hidden_user_ids() from public, anon;
revoke execute on function public.get_block_relation(uuid) from public, anon;
grant execute on function public.hidden_user_ids() to authenticated;
grant execute on function public.get_block_relation(uuid) to authenticated;

-- 31일차: 글 사진 보호 (post-images 비공개 + can_view_author 규칙)

-- 1) 버킷을 비공개로
update storage.buckets set public = false where id = 'post-images';

-- 2) 예전의 "누구나 읽기" 규칙 제거
drop policy if exists "anyone can view post images" on storage.objects;
drop policy if exists "view post images of viewable authors" on storage.objects;

-- 3) 글을 볼 수 있는 사람만 사진도 볼 수 있다 (폴더 이름 = 작성자 id)
create policy "view post images of viewable authors"
  on storage.objects for select
  using (
    bucket_id = 'post-images'
    and public.can_view_author(((storage.foldername(name))[1])::uuid)
  );

-- 40일차 (2026-11-21): 글 카테고리
-- 1) 열 추가. 기존 글은 모두 'daily'(일상·생각)가 된다
alter table posts add column category text not null default 'daily';

-- 2) 허용하는 9가지 값만 저장 (프로그램 오류·조작 방지)
alter table posts
  add constraint posts_category_check
  check (category in ('daily', 'travel', 'food', 'language', 'it', 'hobby', 'study', 'culture', 'etc'));

-- 3) 카테고리별 최신순 목록을 빠르게
create index posts_category_created_idx on posts (category, created_at desc);

-- 4) API가 새 열을 바로 알도록 새로고침
notify pgrst, 'reload schema';

-- 41일차 (2026-11-21): 글 해시태그
-- 1) 열 추가. 기존 글은 태그 없음(빈 목록)
alter table posts add column tags text[] not null default '{}';

-- 2) 규칙: 최대 5개, 각 1~20자, 공백·#·쉼표 금지 (프로그램 오류·조작 방지)
create or replace function public.validate_post_tags()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  tag text;
begin
  if cardinality(new.tags) > 5 then
    raise exception 'Tag limit exceeded';
  end if;
  foreach tag in array new.tags loop
    if tag is null or char_length(tag) not between 1 and 20 or tag ~ '[\s#,]' then
      raise exception 'Invalid tag';
    end if;
  end loop;
  return new;
end;
$$;

create trigger validate_post_tags_trigger
  before insert or update on public.posts
  for each row execute function public.validate_post_tags();

-- 3) 태그로 찾기를 빠르게
create index posts_tags_idx on posts using gin (tags);

-- 4) API가 새 열을 바로 알도록 새로고침
notify pgrst, 'reload schema';

-- 43일차 (2026-11-21): 글 사진 여러 장
-- 1) 열 추가: 글에 올린 사진 경로 목록 (순서 = 글 속 [사진1], [사진2] 번호)
alter table posts add column images text[] not null default '{}';

-- 2) 기존 글: 대표 사진 1장을 사진 목록의 첫 장으로 옮김 (화면 모양은 그대로)
update posts set images = array[image_path] where image_path is not null;

-- 3) 규칙: 최대 10장, 내 폴더의 파일만, 대표 사진은 목록 안의 사진 (프로그램 오류·조작 방지)
create or replace function public.validate_post_images()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  p text;
begin
  if cardinality(new.images) > 10 then
    raise exception 'Image limit exceeded';
  end if;
  foreach p in array new.images loop
    if p is null or p !~ ('^' || new.author_id::text || '/[A-Za-z0-9._-]{1,100}$') then
      raise exception 'Invalid image';
    end if;
  end loop;
  if new.image_path is not null and not (new.image_path = any (new.images)) then
    raise exception 'Invalid cover image';
  end if;
  return new;
end;
$$;

create trigger validate_post_images_trigger
  before insert or update on public.posts
  for each row execute function public.validate_post_images();

-- 4) API가 새 열을 바로 알도록 새로고침
notify pgrst, 'reload schema';

-- 44일차 (2026-11-21): 좋아요
-- 1) 좋아요 표: 누가 어느 글에 눌렀는지. 읽기는 "내가 누른 것"만 가능 (남이 누가 눌렀는지는 API로도 알 수 없음)
-- (id 열을 따로 둔 이유: post_id+user_id 를 기본키로 쓰면 API가 이 표를 "글-사용자 연결 표"로 보고
--  글 목록의 profiles(...) 연결이 모호하다며 오류를 냅니다. 중복 방지는 unique 로 합니다)
create table post_likes (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (post_id, user_id)
);

create index post_likes_user_idx on post_likes (user_id, created_at desc);

alter table post_likes enable row level security;

create policy "users can read own likes"
  on post_likes for select
  using (user_id = auth.uid());

create policy "users can like viewable posts"
  on post_likes for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (select 1 from posts p where p.id = post_likes.post_id)
  );

create policy "users can unlike"
  on post_likes for delete to authenticated
  using (user_id = auth.uid());

-- 2) 좋아요 수 표: 글을 볼 수 있는 사람은 숫자를 볼 수 있다. 쓰기는 아래 트리거만 가능 (숫자 조작 방지)
create table post_like_counts (
  post_id bigint primary key references posts(id) on delete cascade,
  like_count integer not null default 0 check (like_count >= 0)
);

alter table post_like_counts enable row level security;

create policy "read counts of viewable posts"
  on post_like_counts for select
  using (exists (select 1 from posts p where p.id = post_like_counts.post_id));

revoke insert, update, delete on post_like_counts from anon, authenticated;

-- 3) 좋아요를 누르거나 취소하면 숫자를 자동으로 맞춤 (계정·글을 지울 때도 함께 맞춰짐)
create or replace function public.sync_like_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.post_like_counts (post_id, like_count)
    values (new.post_id, 1)
    on conflict (post_id) do update
      set like_count = public.post_like_counts.like_count + 1;
  else
    update public.post_like_counts
      set like_count = greatest(like_count - 1, 0)
      where post_id = old.post_id;
  end if;
  return null;
end;
$$;

create trigger sync_like_count_trigger
  after insert or delete on public.post_likes
  for each row execute function public.sync_like_count();

-- 4) 1분에 30번까지만 누를 수 있음 (연타·자동 프로그램 방지)
create or replace function public.limit_like_rate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (
    select count(*) from public.post_likes
    where user_id = new.user_id
      and created_at > now() - interval '1 minute'
  ) >= 30 then
    raise exception 'Too many likes. Please wait a moment.';
  end if;
  return new;
end;
$$;

create trigger limit_like_rate_trigger
  before insert on public.post_likes
  for each row execute function public.limit_like_rate();

-- 5) API가 새 표를 바로 알도록 새로고침
notify pgrst, 'reload schema';

-- 45일차 (2026-11-21): 약관 동의 기록·서버 검증
-- 1) 동의 기록 표: 누가 어느 버전에 언제 동의했는지. 읽기는 본인 것만, 쓰기는 아래 함수들만 가능
create table user_consents (
  user_id uuid not null references profiles(id) on delete cascade,
  terms_version text not null check (terms_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  agreed_at timestamptz not null default now(),
  primary key (user_id, terms_version)
);

alter table user_consents enable row level security;

create policy "users can read own consents"
  on user_consents for select
  using (user_id = auth.uid());

revoke insert, update, delete on user_consents from anon, authenticated;

-- 2) 지금 시행 중인 약관 버전(사이트 코드의 TERMS_VERSION 과 같아야 함. 약관을 바꿀 때 이 값도 같이 바꿈)
create or replace function public.current_terms_version()
returns text
language sql
immutable
set search_path = ''
as $$ select '2027-01-01'::text $$;

-- 3) 기존 계정은 가입 때 약관 동의창을 거쳤으므로 현재 버전에 동의한 것으로 채움
insert into user_consents (user_id, terms_version, agreed_at)
select id, public.current_terms_version(), coalesce(created_at, now())
from profiles
on conflict do nothing;

-- 4) 가입 함수: 약관 버전이 없거나 현재 버전과 다르면 가입을 거부하고, 맞으면 동의 기록을 남김
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  if coalesce(new.raw_user_meta_data ->> 'terms_version', '') <> public.current_terms_version() then
    raise exception 'Terms agreement required';
  end if;

  insert into public.profiles (id, nickname)
  values (new.id, 'user_' || substr(new.id::text, 1, 8));

  insert into public.user_consents (user_id, terms_version)
  values (new.id, public.current_terms_version());

  return new;
end;
$$;

-- 5) 재동의: 로그인한 본인이 현재 버전에 동의했다고 기록(같은 버전을 또 눌러도 안전)
create or replace function public.accept_terms(p_version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if p_version is distinct from public.current_terms_version() then
    raise exception 'Outdated terms version';
  end if;

  insert into public.user_consents (user_id, terms_version)
  values (auth.uid(), p_version)
  on conflict do nothing;
end;
$$;

revoke all on function public.accept_terms(text) from public, anon;
grant execute on function public.accept_terms(text) to authenticated;

-- 6) API가 새 표·함수를 바로 알도록 새로고침
notify pgrst, 'reload schema';

-- 46일차 (2026-11-21): 차단 = 서로 안 보임 (글·댓글·사진·좋아요 숫자까지 같은 규칙)
-- 1) 나와 상대 사이에 차단이 있는지(어느 쪽이 차단했든). 로그아웃 상태에서는 항상 false
create or replace function public.is_blocked_pair(other uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    exists (
      select 1 from public.blocks b
      where (b.blocker_id = auth.uid() and b.blocked_id = other)
         or (b.blocker_id = other and b.blocked_id = auth.uid())
    ),
    false
  );
$$;

revoke all on function public.is_blocked_pair(uuid) from public;
grant execute on function public.is_blocked_pair(uuid) to anon, authenticated;

-- 2) 글을 볼 수 있는 사람: 기존 규칙에서 "상대가 나를 차단함"만 막던 것을 "어느 쪽이든 차단이 있으면 막음"으로
create or replace function public.can_view_author(author uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    auth.uid() = author
    or (
      not public.is_blocked_pair(author)
      and (
        exists (select 1 from public.profiles p where p.id = author and not p.is_private)
        or exists (
          select 1 from public.follows f
          where f.following_id = author
            and f.follower_id = auth.uid()
            and f.status = 'accepted'
        )
      )
    ),
    false
  );
$$;

-- 3) 댓글: 글을 볼 수 있고, 쓴 사람과 나 사이에 차단이 없을 때만 보임
drop policy if exists "read comments of viewable posts" on comments;

create policy "read comments of viewable posts"
  on comments for select
  using (
    exists (select 1 from posts p where p.id = comments.post_id)
    and not public.is_blocked_pair(comments.author_id)
  );

-- 4) API가 바뀐 규칙을 바로 알도록 새로고침
notify pgrst, 'reload schema';

-- 47일차 (2026-11-21): 신고 처리 기록과 운영 도구용 표
-- 1) 신고에 "언제, 어떻게 처리했는지" 열 추가 (운영자만 SQL Editor 에서 기록. 사이트에서는 쓸 수 없음)
alter table reports add column if not exists handled_at timestamptz;
alter table reports add column if not exists handled_note text
  check (handled_note is null or char_length(handled_note) <= 500);

-- 2) 이미 처리됨(open 이 아님)인데 시각이 없는 옛 줄이 있으면 채움 (보통 0줄)
update reports set handled_at = now() where status <> 'open' and handled_at is null;

-- 3) 규칙: open 이면 처리 시각 없음, 처리됐으면 처리 시각 있음
alter table reports drop constraint if exists reports_handled_check;
alter table reports add constraint reports_handled_check
  check ((status = 'open' and handled_at is null) or (status <> 'open' and handled_at is not null));

-- 4) 신고 쓰기 규칙 교체: 사용자는 처리 기록 열을 채울 수 없음
drop policy if exists "users can create reports" on reports;
create policy "users can create reports"
  on reports for insert to authenticated
  with check (auth.uid() = reporter_id and status = 'open' and handled_at is null and handled_note is null);

-- 5) 열린 신고를 빨리 찾기 위한 색인
create index if not exists reports_status_idx on reports (status, created_at);

-- 6) 삭제한 글·댓글의 사본과 정지 기록 (복구용). 사이트(API)에서는 읽기·쓰기 모두 불가
create table if not exists moderation_log (
  id bigint generated always as identity primary key,
  action text not null check (action in ('remove_post', 'remove_comment', 'suspend_user', 'unsuspend_user')),
  target_user uuid references profiles(id) on delete cascade,
  target_type text,
  target_id bigint,
  snapshot jsonb,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now()
);

alter table moderation_log enable row level security;
revoke all on moderation_log from anon, authenticated;

create index if not exists moderation_log_created_idx on moderation_log (created_at);

-- 7) API가 새 열을 바로 알도록 새로고침
notify pgrst, 'reload schema';

-- 49일차 (2026-11-23): 의견 보내기(feedback). 로그인한 사용자가 쓸 수만 있고, 사이트에서는 읽을 수 없다(운영자만 대시보드에서 읽음)
create table if not exists feedback (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references profiles(id) on delete cascade,
  kind text not null check (kind in ('bug', 'idea', 'other')),
  message text not null check (char_length(message) between 5 and 1000),
  created_at timestamptz not null default now()
);

create index if not exists feedback_created_idx on feedback (created_at desc);

alter table feedback enable row level security;

-- 쓰기(insert)만 허용: 읽기·수정·삭제 권한 자체를 주지 않는다
revoke all on feedback from anon, authenticated;
grant insert on feedback to authenticated;

drop policy if exists "users can send feedback" on feedback;
create policy "users can send feedback"
  on feedback for insert to authenticated
  with check (auth.uid() = user_id);

-- 보낸 시각은 서버가 정하고, 앞뒤 공백을 지우고, 1시간에 5건·하루 20건까지만 받는다
create or replace function public.prepare_feedback()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.created_at := now();
  new.message := btrim(new.message);

  if (
    select count(*) from public.feedback
    where user_id = new.user_id
      and created_at > now() - interval '1 hour'
  ) >= 5 or (
    select count(*) from public.feedback
    where user_id = new.user_id
      and created_at > now() - interval '1 day'
  ) >= 20 then
    raise exception 'Too many feedback messages. Please wait a moment.';
  end if;

  return new;
end;
$$;

drop trigger if exists prepare_feedback_trigger on public.feedback;

create trigger prepare_feedback_trigger
  before insert on public.feedback
  for each row execute function public.prepare_feedback();

notify pgrst, 'reload schema';

-- 57~60일차 (2026-11-23): 카테고리 여러 개, 해시태그 개수 완화, 서버 임시저장, 게시물 숨기기
-- 실행 순서: 이 블록 전체를 SQL Editor 에서 한 번 실행 → 확인 SQL → 코드 병합(푸시)

-- 1) 카테고리 여러 개: categories 배열. 기존 category 열은 첫 번째 카테고리로 자동 유지(옛 코드와 호환)
alter table posts add column if not exists categories text[] not null default '{}';
update posts set categories = array[category] where cardinality(categories) = 0;
create index if not exists posts_categories_idx on posts using gin (categories);

create or replace function public.sync_post_categories()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  c text;
begin
  if cardinality(new.categories) = 0 then
    new.categories := array[coalesce(new.category, 'daily')];
  end if;
  if cardinality(new.categories) > 9 then
    raise exception 'Category limit exceeded';
  end if;
  if (select count(distinct x) from unnest(new.categories) x) <> cardinality(new.categories) then
    raise exception 'Duplicate category';
  end if;
  foreach c in array new.categories loop
    if c is null or c not in ('daily', 'travel', 'food', 'language', 'it', 'hobby', 'study', 'culture', 'etc') then
      raise exception 'Invalid category';
    end if;
  end loop;
  new.category := new.categories[1];
  return new;
end;
$$;

drop trigger if exists sync_post_categories_trigger on public.posts;
create trigger sync_post_categories_trigger
  before insert or update on public.posts
  for each row execute function public.sync_post_categories();

-- 2) 해시태그: 5개 제한을 50개로 완화(도배 방지용 상한만 남김). 한 태그 1~20자 규칙은 그대로
create or replace function public.validate_post_tags()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  tag text;
begin
  if cardinality(new.tags) > 50 then
    raise exception 'Tag limit exceeded';
  end if;
  foreach tag in array new.tags loop
    if tag is null or char_length(tag) not between 1 and 20 or tag ~ '[\s#,]' then
      raise exception 'Invalid tag';
    end if;
  end loop;
  return new;
end;
$$;

-- 3) 서버 임시저장: 본인만 읽고 쓰기. 한 사람 20개까지. 사진은 저장하지 않음. 계정 삭제 시 함께 삭제
create table if not exists post_drafts (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default '' check (char_length(title) <= 100),
  content text not null default '' check (char_length(content) <= 20000),
  categories text[] not null default '{}' check (cardinality(categories) <= 9),
  tags text[] not null default '{}' check (cardinality(tags) <= 50),
  post_id bigint references posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists post_drafts_user_idx on post_drafts (user_id, updated_at desc);

alter table post_drafts enable row level security;

drop policy if exists "users read own drafts" on post_drafts;
create policy "users read own drafts"
  on post_drafts for select to authenticated using (auth.uid() = user_id);
drop policy if exists "users add own drafts" on post_drafts;
create policy "users add own drafts"
  on post_drafts for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "users update own drafts" on post_drafts;
create policy "users update own drafts"
  on post_drafts for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "users delete own drafts" on post_drafts;
create policy "users delete own drafts"
  on post_drafts for delete to authenticated using (auth.uid() = user_id);

create or replace function public.prepare_draft()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id;
    new.created_at := old.created_at;
  else
    new.created_at := now();
    if (select count(*) from public.post_drafts where user_id = new.user_id) >= 20 then
      raise exception 'Draft limit exceeded';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists prepare_draft_trigger on public.post_drafts;
create trigger prepare_draft_trigger
  before insert or update on public.post_drafts
  for each row execute function public.prepare_draft();

-- 4) 게시물 숨기기("이 게시물 안 보기"): 본인 목록만 읽고 쓰기. 숨긴 사람만 안 보이고 글쓴이는 모름
create table if not exists hidden_posts (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  post_id bigint not null references posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

alter table hidden_posts enable row level security;

drop policy if exists "users read own hidden posts" on hidden_posts;
create policy "users read own hidden posts"
  on hidden_posts for select to authenticated using (auth.uid() = user_id);
drop policy if exists "users hide posts" on hidden_posts;
create policy "users hide posts"
  on hidden_posts for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "users unhide posts" on hidden_posts;
create policy "users unhide posts"
  on hidden_posts for delete to authenticated using (auth.uid() = user_id);

revoke all on post_drafts, hidden_posts from anon;

notify pgrst, 'reload schema';

-- 65일차 (2026-11-24): 댓글 허용 범위 (모두 / 팔로워만 / 끄기)
-- 실행 순서: 이 블록을 SQL Editor 에서 한 번 실행 → 확인 SQL → 코드 병합(푸시)
-- 이미 달린 댓글은 그대로 보이고, 새 댓글만 막는다. 글쓴이 본인은 범위와 상관없이 자기 글에 댓글을 쓸 수 있다.

-- 1) 설정 열: everyone(모두, 기본) / followers(내가 승인한 팔로워만) / off(아무도 못 씀)
alter table profiles add column if not exists comment_scope text not null default 'everyone';
alter table profiles drop constraint if exists profiles_comment_scope_check;
alter table profiles add constraint profiles_comment_scope_check
  check (comment_scope in ('everyone', 'followers', 'off'));

-- 2) 지금 로그인한 사람이 이 글에 댓글을 쓸 수 있는가
create or replace function public.can_comment_on(p_post bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select
      p.author_id = auth.uid()
      or (
        not public.is_blocked_pair(p.author_id)
        and (
          pr.comment_scope = 'everyone'
          or (
            pr.comment_scope = 'followers'
            and exists (
              select 1 from public.follows f
              where f.following_id = p.author_id
                and f.follower_id = auth.uid()
                and f.status = 'accepted'
            )
          )
        )
      )
    from public.posts p
    join public.profiles pr on pr.id = p.author_id
    where p.id = p_post
  ), false);
$$;

revoke all on function public.can_comment_on(bigint) from public, anon;
grant execute on function public.can_comment_on(bigint) to authenticated;

-- 3) 댓글 쓰기 규칙 교체: 글을 볼 수 있고 + 글쓴이의 댓글 허용 범위 안일 때만
drop policy if exists "users can add own comments on viewable posts" on comments;
create policy "users can add own comments on viewable posts"
  on comments for insert to authenticated
  with check (
    auth.uid() = author_id
    and exists (select 1 from posts p where p.id = comments.post_id)
    and public.can_comment_on(comments.post_id)
  );

notify pgrst, 'reload schema';

-- 68일차 (2026-11-24): 알림센터
-- 실행 순서: 이 블록을 SQL Editor 에서 한 번 실행 → 확인 SQL → 코드 병합(푸시)
-- 알림은 DB가 자동으로 만든다(댓글·좋아요·팔로우가 생길 때). 사용자는 읽기·읽음 표시·지우기만 할 수 있다.
-- 차단 관계면 알림을 만들지 않는다. 90일이 지난 알림은 새 알림이 생길 때 지운다.

-- 1) 알림 표
create table if not exists notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,   -- 받는 사람
  actor_id uuid not null references profiles(id) on delete cascade,  -- 한 사람
  type text not null check (type in ('comment', 'like', 'follow_request', 'follow', 'follow_accept')),
  post_id bigint references posts(id) on delete cascade,
  comment_id bigint references comments(id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  check (user_id <> actor_id)
);

create index if not exists notifications_user_idx on notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx on notifications (user_id) where read_at is null;

alter table notifications enable row level security;

drop policy if exists "users read own notifications" on notifications;
create policy "users read own notifications"
  on notifications for select to authenticated using (auth.uid() = user_id);
drop policy if exists "users delete own notifications" on notifications;
create policy "users delete own notifications"
  on notifications for delete to authenticated using (auth.uid() = user_id);

-- 쓰기·고치기는 DB 함수만(사용자가 가짜 알림을 만들 수 없게)
revoke insert, update on notifications from anon, authenticated;
revoke all on notifications from anon;

-- 2) 알림 하나 만들기(내부용). 자기 자신·차단 관계면 만들지 않는다
create or replace function public.add_notification(p_user uuid, p_actor uuid, p_type text, p_post bigint, p_comment bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is null or p_actor is null or p_user = p_actor then
    return;
  end if;
  if exists (
    select 1 from public.blocks b
    where (b.blocker_id = p_user and b.blocked_id = p_actor)
       or (b.blocker_id = p_actor and b.blocked_id = p_user)
  ) then
    return;
  end if;
  -- 같은 글에 같은 사람이 좋아요를 눌렀다 껐다 반복해도 알림은 하나만
  if p_type = 'like' and exists (
    select 1 from public.notifications n
    where n.user_id = p_user and n.actor_id = p_actor and n.type = 'like' and n.post_id = p_post
  ) then
    return;
  end if;
  insert into public.notifications (user_id, actor_id, type, post_id, comment_id)
  values (p_user, p_actor, p_type, p_post, p_comment);
  -- 오래된 알림 정리(90일)
  delete from public.notifications
  where user_id = p_user and created_at < now() - interval '90 days';
end;
$$;

revoke all on function public.add_notification(uuid, uuid, text, bigint, bigint) from public, anon, authenticated;

-- 3) 댓글이 달리면 → 글쓴이에게
create or replace function public.notify_on_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.add_notification(
    (select p.author_id from public.posts p where p.id = new.post_id),
    new.author_id, 'comment', new.post_id, new.id);
  return new;
end;
$$;
drop trigger if exists notify_on_comment_trigger on public.comments;
create trigger notify_on_comment_trigger
  after insert on public.comments
  for each row execute function public.notify_on_comment();

-- 4) 좋아요 → 글쓴이에게
create or replace function public.notify_on_like()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.add_notification(
    (select p.author_id from public.posts p where p.id = new.post_id),
    new.user_id, 'like', new.post_id, null);
  return new;
end;
$$;
drop trigger if exists notify_on_like_trigger on public.post_likes;
create trigger notify_on_like_trigger
  after insert on public.post_likes
  for each row execute function public.notify_on_like();

-- 5) 팔로우: 요청(비공개 계정) / 바로 팔로우(공개 계정) / 요청 수락 → 요청한 사람에게
create or replace function public.notify_on_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform public.add_notification(new.following_id, new.follower_id,
      case when new.status = 'pending' then 'follow_request' else 'follow' end, null, null);
  elsif tg_op = 'UPDATE' and old.status = 'pending' and new.status = 'accepted' then
    -- 요청 알림은 "팔로우 시작"으로 바꾸고, 요청한 사람에게 "수락됨" 알림
    update public.notifications set type = 'follow'
    where user_id = new.following_id and actor_id = new.follower_id and type = 'follow_request';
    perform public.add_notification(new.follower_id, new.following_id, 'follow_accept', null, null);
  end if;
  return new;
end;
$$;
drop trigger if exists notify_on_follow_trigger on public.follows;
create trigger notify_on_follow_trigger
  after insert or update of status on public.follows
  for each row execute function public.notify_on_follow();

-- 요청을 거절·취소하면 요청 알림도 지운다
create or replace function public.clear_follow_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.notifications
  where user_id = old.following_id and actor_id = old.follower_id and type = 'follow_request';
  return old;
end;
$$;
drop trigger if exists clear_follow_notification_trigger on public.follows;
create trigger clear_follow_notification_trigger
  after delete on public.follows
  for each row execute function public.clear_follow_notification();

-- 차단하면 두 사람 사이의 알림을 모두 지운다
create or replace function public.clear_block_notifications()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.notifications
  where (user_id = new.blocker_id and actor_id = new.blocked_id)
     or (user_id = new.blocked_id and actor_id = new.blocker_id);
  return new;
end;
$$;
drop trigger if exists clear_block_notifications_trigger on public.blocks;
create trigger clear_block_notifications_trigger
  after insert on public.blocks
  for each row execute function public.clear_block_notifications();

-- 6) 읽음 표시: 내 알림만(빈 목록이면 전부)
create or replace function public.mark_notifications_read(p_ids bigint[] default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.notifications
  set read_at = now()
  where user_id = auth.uid()
    and read_at is null
    and (p_ids is null or id = any (p_ids));
$$;
revoke all on function public.mark_notifications_read(bigint[]) from public, anon;
grant execute on function public.mark_notifications_read(bigint[]) to authenticated;

notify pgrst, 'reload schema';

-- 69일차 (2026-11-24): 댓글 숨기기("이 댓글 나한테 숨기기")
-- 실행 순서: 이 블록을 SQL Editor 에서 한 번 실행 → 확인 SQL → 코드 병합(푸시)
-- 숨긴 사람에게만 안 보이고, 댓글 쓴 사람·다른 사람은 모른다. 댓글이 지워지면 함께 지워진다.
create table if not exists hidden_comments (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  comment_id bigint not null references comments(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, comment_id)
);

alter table hidden_comments enable row level security;

drop policy if exists "users read own hidden comments" on hidden_comments;
create policy "users read own hidden comments"
  on hidden_comments for select to authenticated using (auth.uid() = user_id);
drop policy if exists "users hide comments" on hidden_comments;
create policy "users hide comments"
  on hidden_comments for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "users unhide comments" on hidden_comments;
create policy "users unhide comments"
  on hidden_comments for delete to authenticated using (auth.uid() = user_id);

revoke all on hidden_comments from anon;

notify pgrst, 'reload schema';

-- 72일차 (2026-11-25): 좋아요 수 공개 설정
-- 실행 순서: 이 블록을 SQL Editor 에서 한 번 실행 → 확인 SQL → 코드 병합(푸시)
-- 공개(기본): 누구나 좋아요 수와 누른 사람 목록을 볼 수 있다.
-- 비공개: 글쓴이 본인만 수와 목록을 본다. 다른 사람에게는 서버가 숫자를 주지 않는다(좋아요 누르기는 그대로 된다).

-- 1) 설정 열
alter table profiles add column if not exists likes_public boolean not null default true;

-- 2) 지금 로그인한 사람(로그아웃이면 null)이 이 글의 좋아요 수·목록을 볼 수 있는가
create or replace function public.can_see_likes(p_post bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select
      p.author_id = auth.uid()
      or (pr.likes_public and public.can_view_author(p.author_id))
    from public.posts p
    join public.profiles pr on pr.id = p.author_id
    where p.id = p_post
  ), false);
$$;

revoke all on function public.can_see_likes(bigint) from public;
grant execute on function public.can_see_likes(bigint) to anon, authenticated;

-- 3) 숫자 표: 볼 수 있을 때만 읽힘
drop policy if exists "read counts of viewable posts" on post_like_counts;
create policy "read counts of viewable posts"
  on post_like_counts for select
  using (public.can_see_likes(post_like_counts.post_id));

-- 4) 여러 글의 좋아요 정보 한 번에: 볼 수 있으면 숫자(없으면 0), 볼 수 없으면 null
create or replace function public.get_like_info(p_ids bigint[])
returns table (post_id bigint, like_count integer)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id,
         case when public.can_see_likes(p.id)
              then coalesce((select c.like_count from public.post_like_counts c where c.post_id = p.id), 0)
              else null end
  from public.posts p
  where p.id = any (p_ids[1:100])
    and public.can_view_author(p.author_id);
$$;

revoke all on function public.get_like_info(bigint[]) from public;
grant execute on function public.get_like_info(bigint[]) to anon, authenticated;

-- 5) 좋아요를 누른 사람 목록(최근 순, 최대 300명). 볼 수 없으면 빈 목록, 차단 관계인 사람은 빼고 보여 준다
create or replace function public.get_post_likers(p_post bigint)
returns table (user_id uuid, nickname text, avatar_path text, liked_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select pr.id, pr.nickname, pr.avatar_path, l.created_at
  from public.post_likes l
  join public.profiles pr on pr.id = l.user_id
  where l.post_id = p_post
    and public.can_see_likes(p_post)
    and not public.is_blocked_pair(l.user_id)
  order by l.created_at desc
  limit 300;
$$;

revoke all on function public.get_post_likers(bigint) from public;
grant execute on function public.get_post_likers(bigint) to anon, authenticated;

notify pgrst, 'reload schema';

-- 78일차 (2026-11-27): 글 언어 표시 + 언어별 피드
-- 실행 순서: 이 블록을 SQL Editor 에서 한 번 실행 → 확인 SQL → 코드 병합(푸시)
-- 글을 저장할 때 DB가 제목·본문의 글자를 세어 언어를 정한다: ko(한국어) / en(영어) / other(그 밖)
-- 사용자가 고를 필요가 없고, 조작할 수도 없다(저장할 때마다 다시 계산).

-- 1) 언어 판별: 링크 주소·사진 자리·서식 기호는 빼고, 한글 음절과 영문 글자 수를 비교한다
--    한글 1음절이 영문 약 3글자 분량이라고 보고, 한글×3 ≥ 영문 이면 한국어
create or replace function public.detect_post_lang(p_title text, p_content text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  body text;
  h integer;
  l integer;
begin
  body := coalesce(p_title, '') || ' ' || coalesce(p_content, '');
  body := regexp_replace(body, '\(https?://[^)\s]*\)', ' ', 'g');
  body := regexp_replace(body, 'https?://\S+', ' ', 'g');
  body := regexp_replace(body, '\[(사진|photo)\d{1,2}\]', ' ', 'gi');
  h := char_length(regexp_replace(body, '[^가-힣ㄱ-ㅎㅏ-ㅣ]', '', 'g'));
  l := char_length(regexp_replace(body, '[^A-Za-z]', '', 'g'));
  if h = 0 and l = 0 then
    return 'other';
  elsif h * 3 >= l then
    return 'ko';
  else
    return 'en';
  end if;
end;
$$;

-- 2) 열 추가 + 기존 글 채우기
alter table posts add column if not exists lang text not null default 'ko';
alter table posts drop constraint if exists posts_lang_check;
alter table posts add constraint posts_lang_check check (lang in ('ko', 'en', 'other'));
update posts set lang = public.detect_post_lang(title, content);
create index if not exists posts_lang_created_idx on posts (lang, created_at desc);

-- 3) 저장할 때마다 다시 계산
create or replace function public.set_post_lang()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.lang := public.detect_post_lang(new.title, new.content);
  return new;
end;
$$;

drop trigger if exists set_post_lang_trigger on public.posts;
create trigger set_post_lang_trigger
  before insert or update on public.posts
  for each row execute function public.set_post_lang();

notify pgrst, 'reload schema';

-- 79일차 (2026-11-28): 인스타그램식 "번역 보기"(DeepL) — 언어 판별 보강 + 번역 저장
-- 실행 순서: 이 블록 실행 → 확인 SQL → 서버 함수(translate) 배포 → 코드 병합(푸시)
-- 화면에 언어 표시는 하지 않는다. lang 은 "번역 보기 단추를 보여 줄지" 정하는 데만 쓴다.

-- 1) 언어 판별 보강: 한국어·영어에 더해 일본어(가나)·중국어(한자) 구분
create or replace function public.detect_post_lang(p_title text, p_content text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  body text;
  h integer; l integer; kana integer; han integer;
begin
  body := coalesce(p_title, '') || ' ' || coalesce(p_content, '');
  body := regexp_replace(body, '\(https?://[^)\s]*\)', ' ', 'g');
  body := regexp_replace(body, 'https?://\S+', ' ', 'g');
  body := regexp_replace(body, '\[(사진|photo)\d{1,2}\]', ' ', 'gi');
  h := char_length(regexp_replace(body, '[^가-힣ㄱ-ㅎㅏ-ㅣ]', '', 'g'));
  l := char_length(regexp_replace(body, '[^A-Za-z]', '', 'g'));
  kana := char_length(regexp_replace(body, '[^ぁ-ゟ゠-ヿ]', '', 'g'));
  han := char_length(regexp_replace(body, '[^一-鿿]', '', 'g'));
  if kana > 0 and kana * 3 >= h + l then
    return 'ja';
  elsif han > 0 and han * 2 >= h * 3 + l then
    return 'zh';
  elsif h = 0 and l = 0 then
    return 'other';
  elsif h * 3 >= l then
    return 'ko';
  else
    return 'en';
  end if;
end;
$$;

alter table posts drop constraint if exists posts_lang_check;
alter table posts add constraint posts_lang_check check (lang in ('ko', 'en', 'ja', 'zh', 'other'));
update posts set lang = public.detect_post_lang(title, content);

-- 2) 번역 저장(같은 글을 같은 언어로 두 번 번역하지 않게). 서버 함수만 읽고 쓴다(사용자 직접 접근 없음)
create table if not exists post_translations (
  post_id bigint not null references posts(id) on delete cascade,
  target text not null check (char_length(target) between 2 and 7),
  source_hash text not null,
  title text not null,
  content text not null,
  detected text,
  created_at timestamptz not null default now(),
  primary key (post_id, target)
);
alter table post_translations enable row level security;
revoke all on post_translations from anon, authenticated;

-- 3) 번역 사용 기록(한 사람이 하루에 너무 많이 쓰지 못하게, 무료 한도 보호). 30일 지난 기록은 서버 함수가 지운다
create table if not exists translation_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  chars integer not null check (chars >= 0),
  created_at timestamptz not null default now()
);
create index if not exists translation_log_user_idx on translation_log (user_id, created_at desc);
alter table translation_log enable row level security;
revoke all on translation_log from anon, authenticated;

notify pgrst, 'reload schema';

-- 82일차 (2026-11-29): 사람 찾기 "회원님을 위한 추천" (최대 30명, 머신러닝 없음)
-- 실행 순서: 이 블록 실행 → 확인 SQL → 코드 병합(푸시)
-- 추천 이유: follows_you(나를 팔로우, 맞팔 추천) > mutual(내가 팔로우하는 사람 2명 이상이 팔로우, 84일차) > similar(최근 30일 내 카테고리와 같은 글) > active(최근 30일 글 많이 씀) > new(2주 안에 가입) > member
-- 빼는 사람: 나, 이미 팔로우·요청한 사람, 차단 관계. 비공개 계정의 글 활동은 점수에 쓰지 않는다(can_view_author).
-- 친구의 친구(mutual): 누가 팔로우하는지 이름은 돌려주지 않고, 겹치는 사람이 2명 이상일 때만 쓴다(한 명을 짐작하지 못하게).
create or replace function public.get_suggested_people(p_limit integer default 30)
returns table (id uuid, nickname text, avatar_path text, bio text, is_private boolean, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select auth.uid() as uid
  ),
  excluded as (
    select (select uid from me) as id
    union select f.following_id from public.follows f where f.follower_id = (select uid from me)
    union select b.blocked_id from public.blocks b where b.blocker_id = (select uid from me)
    union select b.blocker_id from public.blocks b where b.blocked_id = (select uid from me)
  ),
  my_cats as (
    select coalesce(array_agg(distinct c), '{}') as cats
    from public.posts p, unnest(p.categories) c
    where p.author_id = (select uid from me)
  ),
  follows_you as (
    select f.follower_id as id, 1000 as score, 'follows_you' as reason
    from public.follows f
    where f.following_id = (select uid from me) and f.status = 'accepted'
  ),
  mutual as (
    select f2.following_id as id,
           800 + least(count(distinct f1.following_id), 20)::integer * 10 as score,
           'mutual' as reason
    from public.follows f1
    join public.follows f2 on f2.follower_id = f1.following_id and f2.status = 'accepted'
    where f1.follower_id = (select uid from me) and f1.status = 'accepted'
    group by f2.following_id
    having count(distinct f1.following_id) >= 2
  ),
  active as (
    select p.author_id as id,
           case when bool_or(p.categories && (select cats from my_cats)) then 500 else 300 end + least(count(*), 50)::integer * 5 as score,
           case when bool_or(p.categories && (select cats from my_cats)) then 'similar' else 'active' end as reason
    from public.posts p
    where p.created_at > now() - interval '30 days'
      and public.can_view_author(p.author_id)
    group by p.author_id
  ),
  newbies as (
    select pr.id, 100 as score, 'new' as reason
    from public.profiles pr
    where pr.created_at > now() - interval '14 days'
  ),
  everyone as (
    select pr.id, 0 as score, 'member' as reason from public.profiles pr
  ),
  cand as (
    select * from follows_you
    union all select * from mutual
    union all select * from active
    union all select * from newbies
    union all select * from everyone
  ),
  ranked as (
    select c.id, max(c.score) as score, (array_agg(c.reason order by c.score desc))[1] as reason
    from cand c
    where c.id is not null
      and not exists (select 1 from excluded e where e.id = c.id)
    group by c.id
  )
  select pr.id, pr.nickname, pr.avatar_path, pr.bio, pr.is_private, r.reason
  from ranked r
  join public.profiles pr on pr.id = r.id
  order by r.score desc, pr.created_at desc
  limit least(greatest(coalesce(p_limit, 30), 1), 50);
$$;

revoke all on function public.get_suggested_people(integer) from public;
grant execute on function public.get_suggested_people(integer) to anon, authenticated;

notify pgrst, 'reload schema';

-- 87일차 (2026-11-29): 관리자 기능(신고 알림·관리자 화면·즉시 조치·정지·공지·현황판·활동 기록·2단계 인증)
-- 실행 순서: 이 블록 전체 실행 → 확인 SQL → ops.sql 블록 21(내 계정을 관리자로 등록) → 코드 병합(푸시)
-- 원칙
--  · 관리자는 SQL로만 지정한다(화면·API로는 누구도 관리자를 만들 수 없음). 기본값: 2단계 인증(OTP)을 통과한 로그인에서만 관리자 기능이 열린다.
--  · 관리자는 "신고된 것(또는 이미 조치한 것)"만 원문을 볼 수 있다. 신고되지 않은 비공개 글은 화면으로 열람하지 않는다.
--  · 관리자가 보거나 조치한 일은 모두 admin_log 에 남는다(사이트에서 지우거나 고칠 수 없음, 90일 보관).
--  · 글·댓글 "삭제"는 바로 지우지 않고 모두에게 숨긴 뒤 90일 동안 보관한다(되돌리기 가능). 90일이 지나면 관리자 화면을 열 때 영구 삭제된다.
--  · 정지는 로그인은 되지만 글·댓글·좋아요·팔로우·프로필 수정을 못 하고, 그 사람의 글·댓글은 남에게 보이지 않는다(사유·기간이 본인에게 보임).

-- 1) 관리자 표와 확인 함수
create table if not exists admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  require_mfa boolean not null default true,
  created_at timestamptz not null default now()
);
alter table admins enable row level security;
revoke all on admins from anon, authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admins a
    where a.user_id = auth.uid()
      and (not a.require_mfa or coalesce(auth.jwt() ->> 'aal', '') = 'aal2')
  );
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

create or replace function public.assert_admin()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Not admin' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.assert_admin() from public, anon, authenticated;

-- 2) 관리자 활동 기록(본 것·한 것). 대상 계정이 삭제되면 그 사람에 관한 기록도 함께 삭제(개인정보처리방침)
create table if not exists admin_log (
  id bigint generated always as identity primary key,
  admin_id uuid references auth.users(id) on delete set null,
  action text not null,
  target_type text,
  target_id bigint,
  target_user uuid references profiles(id) on delete cascade,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index if not exists admin_log_created_idx on admin_log (created_at desc);
create index if not exists admin_log_target_user_idx on admin_log (target_user, created_at desc);
alter table admin_log enable row level security;
revoke all on admin_log from anon, authenticated;

create or replace function public.admin_write_log(p_action text, p_type text, p_id bigint, p_user uuid, p_detail jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.admin_log (admin_id, action, target_type, target_id, target_user, detail)
  values (auth.uid(), p_action, p_type, p_id,
          (select pr.id from public.profiles pr where pr.id = p_user), p_detail);
$$;
revoke all on function public.admin_write_log(text, text, bigint, uuid, jsonb) from public, anon, authenticated;

-- 3) 정지: 기간(영구는 null)과 사유. 예전 방식(ops.sql 7a의 banned_until)도 정지로 본다
create table if not exists suspensions (
  user_id uuid primary key references profiles(id) on delete cascade,
  until timestamptz,
  reason text not null check (char_length(reason) between 1 and 300),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table suspensions enable row level security;
revoke all on suspensions from anon, authenticated;

create or replace function public.is_suspended(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_user is not null and (
    exists (select 1 from public.suspensions s where s.user_id = p_user and (s.until is null or s.until > now()))
    or exists (select 1 from auth.users u where u.id = p_user and u.banned_until > now())
  ), false);
$$;
revoke all on function public.is_suspended(uuid) from public;
grant execute on function public.is_suspended(uuid) to anon, authenticated;

-- 로그인한 사람 자신의 상태(정지 안내 띠, 관리자 메뉴 표시용). 다른 사람의 정보는 돌려주지 않는다
create or replace function public.my_account_flags()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'admin', exists (select 1 from public.admins a where a.user_id = auth.uid()),
    'admin_ready', public.is_admin(),
    'suspended', public.is_suspended(auth.uid()),
    'until', (select s.until from public.suspensions s where s.user_id = auth.uid() and (s.until is null or s.until > now())),
    'reason', (select s.reason from public.suspensions s where s.user_id = auth.uid() and (s.until is null or s.until > now()))
  )
  where auth.uid() is not null;
$$;
revoke all on function public.my_account_flags() from public, anon;
grant execute on function public.my_account_flags() to authenticated;

-- 4) 글·댓글의 운영 상태: review(검토 중 숨김, 글쓴이에게만 보임) / removed(삭제됨, 아무에게도 안 보임, 90일 보관)
alter table posts add column if not exists mod_state text check (mod_state in ('review', 'removed'));
alter table posts add column if not exists mod_at timestamptz;
alter table comments add column if not exists mod_state text check (mod_state in ('removed'));
alter table comments add column if not exists mod_at timestamptz;

-- 사용자가 API로 운영 상태를 바꾸지 못하게(관리자 함수만 바꿀 수 있음)
create or replace function public.protect_mod_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('tidnote.admin_write', true), '') <> 'on' then
    if tg_op = 'INSERT' then
      new.mod_state := null;
      new.mod_at := null;
    else
      new.mod_state := old.mod_state;
      new.mod_at := old.mod_at;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists protect_post_mod_trigger on public.posts;
create trigger protect_post_mod_trigger
  before insert or update on public.posts
  for each row execute function public.protect_mod_columns();
drop trigger if exists protect_comment_mod_trigger on public.comments;
create trigger protect_comment_mod_trigger
  before insert or update on public.comments
  for each row execute function public.protect_mod_columns();

-- 숨긴 글·댓글, 정지된 사람의 댓글은 읽기에서 뺀다(기존 읽기 규칙에 "그리고" 조건으로 더해짐)
drop policy if exists "hide moderated posts" on posts;
create policy "hide moderated posts"
  on posts as restrictive for select
  using (mod_state is null or (mod_state = 'review' and author_id = auth.uid()));

drop policy if exists "hide moderated comments" on comments;
create policy "hide moderated comments"
  on comments as restrictive for select
  using (mod_state is null and (author_id = auth.uid() or not public.is_suspended(author_id)));

-- 정지된 사람의 글·사진은 남에게 보이지 않는다(글, 사진, 좋아요 수 등 can_view_author 를 쓰는 모든 곳)
create or replace function public.can_view_author(author uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    auth.uid() = author
    or (
      not public.is_blocked_pair(author)
      and not public.is_suspended(author)
      and (
        exists (select 1 from public.profiles p where p.id = author and not p.is_private)
        or exists (
          select 1 from public.follows f
          where f.following_id = author
            and f.follower_id = auth.uid()
            and f.status = 'accepted'
        )
      )
    ),
    false
  );
$$;

-- 정지된 사람은 쓰기·고치기를 못 한다(신고·의견 보내기·임시저장·계정 삭제·내보내기는 가능)
drop policy if exists "suspended users cannot post" on posts;
create policy "suspended users cannot post"
  on posts as restrictive for insert to authenticated
  with check (not public.is_suspended(auth.uid()));
drop policy if exists "suspended users cannot edit posts" on posts;
create policy "suspended users cannot edit posts"
  on posts as restrictive for update to authenticated
  using (not public.is_suspended(auth.uid()));
drop policy if exists "suspended users cannot comment" on comments;
create policy "suspended users cannot comment"
  on comments as restrictive for insert to authenticated
  with check (not public.is_suspended(auth.uid()));
drop policy if exists "suspended users cannot like" on post_likes;
create policy "suspended users cannot like"
  on post_likes as restrictive for insert to authenticated
  with check (not public.is_suspended(auth.uid()));
drop policy if exists "suspended users cannot follow" on follows;
create policy "suspended users cannot follow"
  on follows as restrictive for insert to authenticated
  with check (not public.is_suspended(auth.uid()));
drop policy if exists "suspended users cannot edit profile" on profiles;
create policy "suspended users cannot edit profile"
  on profiles as restrictive for update to authenticated
  using (not public.is_suspended(auth.uid()));

-- 5) 알림: 운영 알림 종류 추가. 운영 알림은 보낸 사람(actor) 없이 "Tidnote" 이름으로 보인다
alter table notifications alter column actor_id drop not null;
alter table notifications add column if not exists body text check (body is null or char_length(body) <= 500);
alter table notifications add column if not exists ref_id bigint;
alter table notifications drop constraint if exists notifications_type_check;
alter table notifications add constraint notifications_type_check
  check (type in ('comment', 'like', 'follow_request', 'follow', 'follow_accept',
                  'report', 'feedback', 'notice', 'warning', 'report_result', 'support', 'content_removed'));

create or replace function public.add_system_notification(p_user uuid, p_type text, p_body text, p_ref bigint)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notifications (user_id, actor_id, type, body, ref_id)
  select pr.id, null, p_type, p_body, p_ref from public.profiles pr where pr.id = p_user;
$$;
revoke all on function public.add_system_notification(uuid, text, text, bigint) from public, anon, authenticated;

create or replace function public.notify_admins(p_actor uuid, p_type text, p_ref bigint, p_body text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notifications (user_id, actor_id, type, ref_id, body)
  select a.user_id,
         case when a.user_id = p_actor then null
              else (select pr.id from public.profiles pr where pr.id = p_actor) end,
         p_type, p_ref, p_body
  from public.admins a
  join public.profiles me on me.id = a.user_id;
$$;
revoke all on function public.notify_admins(uuid, text, bigint, text) from public, anon, authenticated;

-- 신고·의견이 들어오면 관리자 알림
create or replace function public.notify_admins_on_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.notify_admins(new.reporter_id, 'report', new.id, new.reason);
  return new;
end;
$$;
drop trigger if exists notify_admins_on_report_trigger on public.reports;
create trigger notify_admins_on_report_trigger
  after insert on public.reports
  for each row execute function public.notify_admins_on_report();

alter table feedback add column if not exists read_at timestamptz;

create or replace function public.notify_admins_on_feedback()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.notify_admins(new.user_id, 'feedback', new.id, new.kind);
  return new;
end;
$$;
drop trigger if exists notify_admins_on_feedback_trigger on public.feedback;
create trigger notify_admins_on_feedback_trigger
  after insert on public.feedback
  for each row execute function public.notify_admins_on_feedback();

-- 6) 신고 처리자
alter table reports add column if not exists handled_by uuid references auth.users(id) on delete set null;

-- 7) 메인 상단 공지 띠(누구나 읽기, 관리자 함수만 쓰기)
create table if not exists site_settings (
  key text primary key check (key in ('notice_ko', 'notice_en')),
  value text not null check (char_length(value) between 1 and 300),
  updated_at timestamptz not null default now()
);
alter table site_settings enable row level security;
revoke all on site_settings from anon, authenticated;
grant select on site_settings to anon, authenticated;
drop policy if exists "anyone can read site settings" on site_settings;
create policy "anyone can read site settings"
  on site_settings for select using (true);

-- 8) 사진 파일: 관리자는 신고된(또는 조치한) 글의 사진만 볼 수 있고, 지울 목록(admin_photo_trash)에 오른 파일만 지울 수 있다
create table if not exists admin_photo_trash (
  bucket text not null check (bucket in ('post-images', 'avatars')),
  path text not null,
  created_at timestamptz not null default now(),
  primary key (bucket, path)
);
alter table admin_photo_trash enable row level security;
revoke all on admin_photo_trash from anon, authenticated;

create or replace function public.admin_can_see_photo(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin() and (
    exists (select 1 from public.admin_photo_trash t where t.bucket = 'post-images' and t.path = p_name)
    or exists (
      select 1 from public.posts p
      where p_name = any (p.images)
        and (p.mod_state is not null
             or exists (select 1 from public.reports r where r.target_type = 'post' and r.target_id = p.id))
    )
  );
$$;
revoke all on function public.admin_can_see_photo(text) from public, anon;
grant execute on function public.admin_can_see_photo(text) to authenticated;

create or replace function public.admin_can_delete_photo(p_bucket text, p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin()
    and exists (select 1 from public.admin_photo_trash t where t.bucket = p_bucket and t.path = p_name);
$$;
revoke all on function public.admin_can_delete_photo(text, text) from public, anon;
grant execute on function public.admin_can_delete_photo(text, text) to authenticated;

drop policy if exists "admin can view reported post images" on storage.objects;
create policy "admin can view reported post images"
  on storage.objects for select to authenticated
  using (bucket_id = 'post-images' and public.admin_can_see_photo(name));
drop policy if exists "admin can delete trashed images" on storage.objects;
create policy "admin can delete trashed images"
  on storage.objects for delete to authenticated
  using (public.admin_can_delete_photo(bucket_id, name));

-- 9) 관리자 함수들 (모두 맨 앞에서 관리자인지 확인)

-- 9-1) 현황판: 오늘 숫자, 최근 7일(한국 시간), 번역·저장공간. 열 때마다 90일 지난 보관 자료를 정리한다(9-14)
create or replace function public.admin_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  day0 timestamptz := date_trunc('day', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
  result jsonb;
begin
  perform public.assert_admin();
  select jsonb_build_object(
    'open_reports', (select count(*) from public.reports r where r.status = 'open'),
    'open_self_harm', (select count(*) from public.reports r where r.status = 'open' and r.reason = 'self_harm'),
    'unread_feedback', (select count(*) from public.feedback f where f.read_at is null),
    'members', (select count(*) from public.profiles),
    'suspended', (select count(*) from public.profiles pr where public.is_suspended(pr.id)),
    'removed_posts', (select count(*) from public.posts p where p.mod_state is not null),
    'translation_today', (select coalesce(sum(t.chars), 0) from public.translation_log t where t.created_at >= day0),
    'translation_30d', (select coalesce(sum(t.chars), 0) from public.translation_log t where t.created_at > now() - interval '30 days'),
    'storage_posts', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id = 'post-images'),
    'storage_avatars', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id = 'avatars'),
    'days', (
      select jsonb_agg(jsonb_build_object(
        'day', to_char(d.s at time zone 'Asia/Seoul', 'YYYY-MM-DD'),
        'signups', (select count(*) from public.profiles x where x.created_at >= d.s and x.created_at < d.s + interval '1 day'),
        'posts', (select count(*) from public.posts x where x.created_at >= d.s and x.created_at < d.s + interval '1 day'),
        'comments', (select count(*) from public.comments x where x.created_at >= d.s and x.created_at < d.s + interval '1 day'),
        'likes', (select count(*) from public.post_likes x where x.created_at >= d.s and x.created_at < d.s + interval '1 day'),
        'active', (select count(distinct a.uid) from (
            select x.author_id as uid from public.posts x where x.created_at >= d.s and x.created_at < d.s + interval '1 day'
            union all select x.author_id from public.comments x where x.created_at >= d.s and x.created_at < d.s + interval '1 day'
            union all select x.user_id from public.post_likes x where x.created_at >= d.s and x.created_at < d.s + interval '1 day'
          ) a)
      ) order by d.s desc)
      from generate_series(day0 - interval '6 days', day0, interval '1 day') as d(s)
    )
  ) into result;
  return result;
end;
$$;

-- 신고된 대상의 주인(글쓴이·댓글 쓴 사람·프로필 주인)이 받은 신고 수
create or replace function public.reports_against(p_user uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(*) from public.reports r
  where (r.target_type = 'profile' and r.target_user = p_user)
     or (r.target_type = 'post' and exists (select 1 from public.posts p where p.id = r.target_id and p.author_id = p_user))
     or (r.target_type = 'comment' and exists (select 1 from public.comments c where c.id = r.target_id and c.author_id = p_user));
$$;
revoke all on function public.reports_against(uuid) from public, anon, authenticated;

-- 9-2) 신고 목록: open(열린 것: 자해 우려 먼저, 오래된 순) / closed(닫은 것: 최근 처리 순)
create or replace function public.admin_reports(p_status text default 'open', p_limit integer default 200)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  perform public.assert_admin();
  select coalesce(jsonb_agg(to_jsonb(x) order by x.sort_key), '[]'::jsonb) into result
  from (
    select r.id, r.created_at, r.reason, r.details, r.status, r.handled_at, r.handled_note,
           r.target_type, r.target_id, r.target_user,
           r.reporter_id, rp.nickname as reporter_nickname, rp.created_at as reporter_joined,
           (select count(*) from public.reports r2 where r2.reporter_id = r.reporter_id) as reporter_reports,
           (select count(*) from public.reports r2 where r2.reporter_id = r.reporter_id and r2.status = 'dismissed') as reporter_dismissed,
           o.owner_id, op.nickname as owner_nickname,
           case when o.owner_id is null then 0 else public.reports_against(o.owner_id) end as owner_reports,
           (select count(*) from public.admin_log l where l.target_user = o.owner_id and l.action <> 'view') as owner_actions,
           public.is_suspended(o.owner_id) as owner_suspended,
           o.preview, o.state, o.post_id,
           row_number() over (order by
             case when p_status = 'open' then (r.reason = 'self_harm')::int else 0 end desc,
             case when p_status = 'open' then extract(epoch from r.created_at) else -extract(epoch from coalesce(r.handled_at, r.created_at)) end
           ) as sort_key
    from public.reports r
    left join public.profiles rp on rp.id = r.reporter_id
    left join lateral (
      select
        case r.target_type when 'post' then p.author_id when 'comment' then c.author_id else r.target_user end as owner_id,
        case r.target_type when 'post' then left(p.title, 80) when 'comment' then left(c.content, 80) else left(tp.nickname, 80) end as preview,
        case
          when r.target_type = 'post' and p.id is null then 'deleted'
          when r.target_type = 'comment' and c.id is null then 'deleted'
          when r.target_type = 'post' then coalesce(p.mod_state, 'ok')
          when r.target_type = 'comment' then coalesce(c.mod_state, 'ok')
          else 'ok'
        end as state,
        case r.target_type when 'post' then p.id when 'comment' then c.post_id end as post_id
      from (select 1) one
      left join public.posts p on r.target_type = 'post' and p.id = r.target_id
      left join public.comments c on r.target_type = 'comment' and c.id = r.target_id
      left join public.profiles tp on r.target_type = 'profile' and tp.id = r.target_user
    ) o on true
    left join public.profiles op on op.id = o.owner_id
    where (p_status = 'open' and r.status = 'open') or (p_status <> 'open' and r.status <> 'open')
    order by sort_key
    limit least(greatest(coalesce(p_limit, 200), 1), 500)
  ) x;
  return result;
end;
$$;

-- 9-3) 원문 보기: 신고됐거나(닫힌 신고 포함) 이미 조치한 대상만. 볼 때마다 기록
create or replace function public.admin_get_target(p_type text, p_id bigint default null, p_user uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
  owner uuid;
begin
  perform public.assert_admin();
  if p_type = 'post' then
    if not exists (select 1 from public.reports r where r.target_type = 'post' and r.target_id = p_id)
       and not exists (select 1 from public.posts p where p.id = p_id and p.mod_state is not null) then
      raise exception 'Not reported';
    end if;
    select jsonb_build_object('id', p.id, 'title', p.title, 'content', p.content, 'images', p.images,
             'created_at', p.created_at, 'mod_state', p.mod_state, 'mod_at', p.mod_at, 'tags', p.tags,
             'categories', p.categories, 'author_id', p.author_id, 'nickname', pr.nickname, 'is_private', pr.is_private),
           p.author_id
      into result, owner
      from public.posts p join public.profiles pr on pr.id = p.author_id where p.id = p_id;
  elsif p_type = 'comment' then
    if not exists (select 1 from public.reports r where r.target_type = 'comment' and r.target_id = p_id)
       and not exists (select 1 from public.comments c where c.id = p_id and c.mod_state is not null) then
      raise exception 'Not reported';
    end if;
    select jsonb_build_object('id', c.id, 'content', c.content, 'created_at', c.created_at, 'mod_state', c.mod_state,
             'mod_at', c.mod_at, 'post_id', c.post_id, 'post_title', p.title, 'author_id', c.author_id, 'nickname', pr.nickname),
           c.author_id
      into result, owner
      from public.comments c join public.profiles pr on pr.id = c.author_id
      left join public.posts p on p.id = c.post_id
     where c.id = p_id;
  elsif p_type = 'profile' then
    if not exists (select 1 from public.reports r where r.target_type = 'profile' and r.target_user = p_user)
       and not exists (select 1 from public.admin_log l where l.target_user = p_user and l.action = 'profile_clear') then
      raise exception 'Not reported';
    end if;
    select jsonb_build_object('id', pr.id, 'nickname', pr.nickname, 'bio', pr.bio, 'avatar_path', pr.avatar_path,
             'is_private', pr.is_private, 'created_at', pr.created_at),
           pr.id
      into result, owner
      from public.profiles pr where pr.id = p_user;
  else
    raise exception 'Bad type';
  end if;
  if result is not null then
    perform public.admin_write_log('view', p_type, p_id, owner, null);
  end if;
  return result;
end;
$$;

-- 9-4) 대상에 걸린 열린 신고를 닫고 신고한 사람에게 결과 알림(내부용)
create or replace function public.close_reports_internal(p_ids bigint[], p_status text, p_note text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  with closed as (
    update public.reports r
       set status = p_status, handled_at = now(), handled_note = left(p_note, 500), handled_by = auth.uid()
     where r.id = any (p_ids) and r.status = 'open'
    returning r.id, r.reporter_id
  ), sent as (
    insert into public.notifications (user_id, actor_id, type, body, ref_id)
    select distinct on (c.reporter_id) c.reporter_id, null, 'report_result',
           case when p_status = 'resolved' then 'actioned' else 'no_violation' end, c.id
      from closed c
      join public.profiles pr on pr.id = c.reporter_id
     where c.reporter_id is distinct from auth.uid()
    returning 1
  )
  select count(*) into n from closed;
  if n > 0 then
    perform public.admin_write_log('report_close', 'report', null, null,
      jsonb_build_object('ids', p_ids, 'result', p_status, 'note', left(p_note, 500)));
  end if;
  return n;
end;
$$;
revoke all on function public.close_reports_internal(bigint[], text, text) from public, anon, authenticated;

-- 9-5) 신고 닫기: resolved(조치함) / dismissed(문제 없음)
create or replace function public.admin_close_reports(p_ids bigint[], p_result text, p_note text default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  if p_result not in ('resolved', 'dismissed') then
    raise exception 'Bad result';
  end if;
  return public.close_reports_internal(p_ids, p_result, p_note);
end;
$$;

-- 9-6) 글 상태: review(검토 중 숨김) / removed(삭제: 숨기고 90일 보관, 열린 신고는 '조치함'으로 닫힘) / clear(되돌리기)
create or replace function public.admin_set_post_state(p_post bigint, p_state text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  ids bigint[];
begin
  perform public.assert_admin();
  if p_state not in ('review', 'removed', 'clear') then
    raise exception 'Bad state';
  end if;
  select p.author_id into owner from public.posts p where p.id = p_post;
  if owner is null then
    raise exception 'Not found';
  end if;
  perform set_config('tidnote.admin_write', 'on', true);
  update public.posts
     set mod_state = case when p_state = 'clear' then null else p_state end,
         mod_at = case when p_state = 'clear' then null else now() end
   where id = p_post;
  perform set_config('tidnote.admin_write', '', true);
  perform public.admin_write_log('post_' || p_state, 'post', p_post, owner, jsonb_build_object('note', left(p_note, 500)));
  if p_state = 'removed' then
    perform public.add_system_notification(owner, 'content_removed', 'post', p_post);
    select array_agg(r.id) into ids from public.reports r
     where r.target_type = 'post' and r.target_id = p_post and r.status = 'open';
    if ids is not null then
      perform public.close_reports_internal(ids, 'resolved', p_note);
    end if;
  end if;
end;
$$;

-- 9-7) 댓글 상태: removed(삭제: 숨기고 90일 보관) / clear(되돌리기)
create or replace function public.admin_set_comment_state(p_comment bigint, p_state text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  ids bigint[];
begin
  perform public.assert_admin();
  if p_state not in ('removed', 'clear') then
    raise exception 'Bad state';
  end if;
  select c.author_id into owner from public.comments c where c.id = p_comment;
  if owner is null then
    raise exception 'Not found';
  end if;
  perform set_config('tidnote.admin_write', 'on', true);
  update public.comments
     set mod_state = case when p_state = 'clear' then null else p_state end,
         mod_at = case when p_state = 'clear' then null else now() end
   where id = p_comment;
  perform set_config('tidnote.admin_write', '', true);
  perform public.admin_write_log('comment_' || p_state, 'comment', p_comment, owner, jsonb_build_object('note', left(p_note, 500)));
  if p_state = 'removed' then
    perform public.add_system_notification(owner, 'content_removed', 'comment', p_comment);
    select array_agg(r.id) into ids from public.reports r
     where r.target_type = 'comment' and r.target_id = p_comment and r.status = 'open';
    if ids is not null then
      perform public.close_reports_internal(ids, 'resolved', p_note);
    end if;
  end if;
end;
$$;

-- 9-8) 글에서 사진 한 장만 빼기: 글 속 [사진N] 번호를 다시 매기고, 파일은 지울 목록에 올린다(화면이 Storage에서 지움)
create or replace function public.admin_remove_photo(p_post bigint, p_path text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  p record;
  idx integer;
  n integer;
  body text;
  imgs text[];
begin
  perform public.assert_admin();
  select * into p from public.posts where id = p_post;
  if p.id is null then
    raise exception 'Not found';
  end if;
  if not exists (select 1 from public.reports r where r.target_type = 'post' and r.target_id = p_post) and p.mod_state is null then
    raise exception 'Not reported';
  end if;
  idx := array_position(p.images, p_path);
  if idx is null then
    raise exception 'Not found';
  end if;
  n := cardinality(p.images);
  body := regexp_replace(p.content, '\[(사진|photo)' || idx || '\]', '', 'gi');
  for i in idx + 1 .. n loop
    body := regexp_replace(body, '\[(사진|photo)' || i || '\]', '[\1' || (i - 1) || ']', 'gi');
  end loop;
  if btrim(body) = '' then
    body := '-';
  end if;
  imgs := array_remove(p.images, p_path);
  update public.posts
     set content = body,
         images = imgs,
         image_path = case when image_path = p_path then imgs[1] else image_path end
   where id = p_post;
  insert into public.admin_photo_trash (bucket, path) values ('post-images', p_path) on conflict do nothing;
  perform public.admin_write_log('photo_remove', 'post', p_post, p.author_id, jsonb_build_object('path', p_path));
  perform public.add_system_notification(p.author_id, 'content_removed', 'photo', p_post);
  return p_path;
end;
$$;

-- 9-9) 프로필 정리: nickname(기본 닉네임으로) / bio(소개 지우기) / avatar(사진 지우기, 파일은 지울 목록에)
create or replace function public.admin_clear_profile(p_user uuid, p_fields text[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  pr record;
  nick text;
  len integer := 8;
begin
  perform public.assert_admin();
  select * into pr from public.profiles where id = p_user;
  if pr.id is null then
    raise exception 'Not found';
  end if;
  if 'nickname' = any (p_fields) then
    loop
      nick := 'user_' || substr(replace(p_user::text, '-', ''), 1, len);
      exit when not exists (select 1 from public.profiles x where lower(x.nickname) = lower(nick) and x.id <> p_user);
      len := len + 2;
    end loop;
    update public.profiles set nickname = nick where id = p_user;
  end if;
  if 'bio' = any (p_fields) then
    update public.profiles set bio = '' where id = p_user;
  end if;
  if 'avatar' = any (p_fields) and pr.avatar_path is not null then
    insert into public.admin_photo_trash (bucket, path) values ('avatars', pr.avatar_path) on conflict do nothing;
    update public.profiles set avatar_path = null where id = p_user;
  end if;
  perform public.admin_write_log('profile_clear', 'profile', null, p_user,
    jsonb_build_object('fields', p_fields, 'old_nickname', pr.nickname));
  perform public.add_system_notification(p_user, 'content_removed', 'profile', null);
  return jsonb_build_object('avatar', case when 'avatar' = any (p_fields) then pr.avatar_path end);
end;
$$;

-- 9-10) 정지(p_days: 7, 30 등 / null 이면 영구), 정지 해제
create or replace function public.admin_suspend(p_user uuid, p_days integer, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  if p_user = auth.uid() or exists (select 1 from public.admins a where a.user_id = p_user) then
    raise exception 'Cannot suspend admin';
  end if;
  if p_days is not null and (p_days < 1 or p_days > 3650) then
    raise exception 'Bad days';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'Reason required';
  end if;
  insert into public.suspensions (user_id, until, reason, created_by)
  values (p_user, case when p_days is null then null else now() + make_interval(days => p_days) end, left(btrim(p_reason), 300), auth.uid())
  on conflict (user_id) do update
    set until = excluded.until, reason = excluded.reason, created_by = excluded.created_by, created_at = now();
  perform public.admin_write_log('suspend', 'user', null, p_user, jsonb_build_object('days', p_days, 'reason', left(p_reason, 300)));
end;
$$;

create or replace function public.admin_unsuspend(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  delete from public.suspensions where user_id = p_user;
  update auth.users set banned_until = null where id = p_user and banned_until is not null;
  perform public.admin_write_log('unsuspend', 'user', null, p_user, null);
end;
$$;

-- 9-11) 경고 보내기(알림센터에 운영 경고), 위기 상담 안내 보내기
create or replace function public.admin_warn(p_user uuid, p_message text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  if char_length(coalesce(btrim(p_message), '')) not between 1 and 500 then
    raise exception 'Bad message';
  end if;
  perform public.add_system_notification(p_user, 'warning', btrim(p_message), null);
  perform public.admin_write_log('warn', 'user', null, p_user, jsonb_build_object('message', btrim(p_message)));
end;
$$;

create or replace function public.admin_send_support(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  perform public.add_system_notification(p_user, 'support', null, null);
  perform public.admin_write_log('support', 'user', null, p_user, null);
end;
$$;

-- 9-12) 회원 찾기(닉네임 일부) 또는 한 사람(p_user). 이메일은 돌려주지 않는다
create or replace function public.admin_users(p_query text default null, p_user uuid default null, p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
  q text := nullif(btrim(coalesce(p_query, '')), '');
begin
  perform public.assert_admin();
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into result
  from (
    select pr.id, pr.nickname, pr.created_at, pr.is_private, pr.avatar_path,
           (select count(*) from public.posts p where p.author_id = pr.id) as posts,
           (select count(*) from public.comments c where c.author_id = pr.id) as comments,
           public.reports_against(pr.id) as reports_received,
           (select count(*) from public.reports r where r.reporter_id = pr.id) as reports_made,
           public.is_suspended(pr.id) as suspended,
           s.until as suspend_until, s.reason as suspend_reason,
           (select count(*) from public.admin_log l where l.target_user = pr.id and l.action <> 'view') as actions,
           exists (select 1 from public.admins a where a.user_id = pr.id) as is_admin
    from public.profiles pr
    left join public.suspensions s on s.user_id = pr.id and (s.until is null or s.until > now())
    where (p_user is null or pr.id = p_user)
      and (q is null or pr.nickname ilike '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
    order by pr.created_at desc
    limit least(greatest(coalesce(p_limit, 50), 1), 200)
    offset greatest(coalesce(p_offset, 0), 0)
  ) x;
  return result;
end;
$$;

-- 9-13) 의견함, 읽음 표시
create or replace function public.admin_feedback(p_unread_only boolean default true, p_limit integer default 100)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  perform public.assert_admin();
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into result
  from (
    select f.id, f.created_at, f.kind, f.message, f.read_at, f.user_id, pr.nickname
    from public.feedback f
    left join public.profiles pr on pr.id = f.user_id
    where not coalesce(p_unread_only, true) or f.read_at is null
    order by f.created_at desc
    limit least(greatest(coalesce(p_limit, 100), 1), 500)
  ) x;
  return result;
end;
$$;

create or replace function public.admin_mark_feedback(p_ids bigint[], p_read boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  update public.feedback set read_at = case when p_read then now() else null end where id = any (p_ids);
end;
$$;

-- 9-14) 전체 공지(모든 회원의 알림센터), 메인 상단 공지 띠(빈 값이면 내림)
create or replace function public.admin_broadcast(p_message text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  perform public.assert_admin();
  if char_length(coalesce(btrim(p_message), '')) not between 1 and 500 then
    raise exception 'Bad message';
  end if;
  insert into public.notifications (user_id, actor_id, type, body)
  select pr.id, null, 'notice', btrim(p_message) from public.profiles pr where pr.id <> auth.uid();
  get diagnostics n = row_count;
  perform public.admin_write_log('broadcast', null, null, null, jsonb_build_object('message', btrim(p_message), 'count', n));
  return n;
end;
$$;

create or replace function public.admin_set_notice(p_ko text, p_en text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  delete from public.site_settings where key in ('notice_ko', 'notice_en');
  if coalesce(btrim(p_ko), '') <> '' then
    insert into public.site_settings (key, value) values ('notice_ko', left(btrim(p_ko), 300));
  end if;
  if coalesce(btrim(p_en), '') <> '' then
    insert into public.site_settings (key, value) values ('notice_en', left(btrim(p_en), 300));
  end if;
  perform public.admin_write_log('site_notice', null, null, null, jsonb_build_object('ko', p_ko, 'en', p_en));
end;
$$;

-- 9-15) 활동 기록 보기(전체 또는 한 사람에 관한 것)
create or replace function public.admin_logs(p_user uuid default null, p_limit integer default 100, p_before bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  perform public.assert_admin();
  select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]'::jsonb) into result
  from (
    select l.id, l.created_at, l.action, l.target_type, l.target_id, l.target_user, l.detail,
           ap.nickname as admin_nickname, tp.nickname as target_nickname
    from public.admin_log l
    left join public.profiles ap on ap.id = l.admin_id
    left join public.profiles tp on tp.id = l.target_user
    where (p_user is null or l.target_user = p_user)
      and (p_before is null or l.id < p_before)
    order by l.id desc
    limit least(greatest(coalesce(p_limit, 100), 1), 300)
  ) x;
  return result;
end;
$$;

-- 9-16) 90일 지난 보관 자료 정리: 삭제(숨김)한 글·댓글을 영구 삭제하고, 그 사진은 지울 목록에. 오래된 기록도 삭제.
--       돌려주는 목록(trash)의 파일을 화면이 Storage에서 지운 뒤 admin_trash_done 으로 목록에서 뺀다
create or replace function public.admin_purge_expired()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cutoff timestamptz := now() - interval '90 days';
  np integer;
  nc integer;
  trash jsonb;
begin
  perform public.assert_admin();
  insert into public.admin_photo_trash (bucket, path)
  select 'post-images', img from public.posts p, unnest(p.images) img
   where p.mod_state = 'removed' and p.mod_at < cutoff
  on conflict do nothing;
  delete from public.posts where mod_state = 'removed' and mod_at < cutoff;
  get diagnostics np = row_count;
  delete from public.comments where mod_state = 'removed' and mod_at < cutoff;
  get diagnostics nc = row_count;
  delete from public.admin_log where created_at < cutoff;
  delete from public.moderation_log where created_at < cutoff;
  delete from public.suspensions where until is not null and until < cutoff;
  select coalesce(jsonb_agg(jsonb_build_object('bucket', t.bucket, 'path', t.path)), '[]'::jsonb) into trash
    from (select * from public.admin_photo_trash order by created_at limit 200) t;
  return jsonb_build_object('posts', np, 'comments', nc, 'trash', trash);
end;
$$;

create or replace function public.admin_trash_done(p_bucket text, p_paths text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  delete from public.admin_photo_trash where bucket = p_bucket and path = any (p_paths);
end;
$$;

-- 관리자 함수 권한: 로그인한 사람만 부를 수 있고(그래도 관리자가 아니면 함수 안에서 거절), 로그아웃 상태는 부를 수 없다
do $$
declare
  f text;
begin
  foreach f in array array[
    'admin_dashboard()', 'admin_reports(text, integer)', 'admin_get_target(text, bigint, uuid)',
    'admin_close_reports(bigint[], text, text)', 'admin_set_post_state(bigint, text, text)',
    'admin_set_comment_state(bigint, text, text)', 'admin_remove_photo(bigint, text)',
    'admin_clear_profile(uuid, text[])', 'admin_suspend(uuid, integer, text)', 'admin_unsuspend(uuid)',
    'admin_warn(uuid, text)', 'admin_send_support(uuid)', 'admin_users(text, uuid, integer, integer)',
    'admin_feedback(boolean, integer)', 'admin_mark_feedback(bigint[], boolean)', 'admin_broadcast(text)',
    'admin_set_notice(text, text)', 'admin_logs(uuid, integer, bigint)', 'admin_purge_expired()',
    'admin_trash_done(text, text[])'
  ] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end;
$$;

-- 10) 정지된 사람은 사람 추천·좋아요한 사람 목록에서도 뺀다
create or replace function public.get_suggested_people(p_limit integer default 30)
returns table (id uuid, nickname text, avatar_path text, bio text, is_private boolean, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select auth.uid() as uid
  ),
  excluded as (
    select (select uid from me) as id
    union select f.following_id from public.follows f where f.follower_id = (select uid from me)
    union select b.blocked_id from public.blocks b where b.blocker_id = (select uid from me)
    union select b.blocker_id from public.blocks b where b.blocked_id = (select uid from me)
    union select s.user_id from public.suspensions s where s.until is null or s.until > now()
    union select u.id from auth.users u where u.banned_until > now()
  ),
  my_cats as (
    select coalesce(array_agg(distinct c), '{}') as cats
    from public.posts p, unnest(p.categories) c
    where p.author_id = (select uid from me)
  ),
  follows_you as (
    select f.follower_id as id, 1000 as score, 'follows_you' as reason
    from public.follows f
    where f.following_id = (select uid from me) and f.status = 'accepted'
  ),
  mutual as (
    select f2.following_id as id,
           800 + least(count(distinct f1.following_id), 20)::integer * 10 as score,
           'mutual' as reason
    from public.follows f1
    join public.follows f2 on f2.follower_id = f1.following_id and f2.status = 'accepted'
    where f1.follower_id = (select uid from me) and f1.status = 'accepted'
    group by f2.following_id
    having count(distinct f1.following_id) >= 2
  ),
  active as (
    select p.author_id as id,
           case when bool_or(p.categories && (select cats from my_cats)) then 500 else 300 end + least(count(*), 50)::integer * 5 as score,
           case when bool_or(p.categories && (select cats from my_cats)) then 'similar' else 'active' end as reason
    from public.posts p
    where p.created_at > now() - interval '30 days'
      and public.can_view_author(p.author_id)
    group by p.author_id
  ),
  newbies as (
    select pr.id, 100 as score, 'new' as reason
    from public.profiles pr
    where pr.created_at > now() - interval '14 days'
  ),
  everyone as (
    select pr.id, 0 as score, 'member' as reason from public.profiles pr
  ),
  cand as (
    select * from follows_you
    union all select * from mutual
    union all select * from active
    union all select * from newbies
    union all select * from everyone
  ),
  ranked as (
    select c.id, max(c.score) as score, (array_agg(c.reason order by c.score desc))[1] as reason
    from cand c
    where c.id is not null
      and not exists (select 1 from excluded e where e.id = c.id)
    group by c.id
  )
  select pr.id, pr.nickname, pr.avatar_path, pr.bio, pr.is_private, r.reason
  from ranked r
  join public.profiles pr on pr.id = r.id
  order by r.score desc, pr.created_at desc
  limit least(greatest(coalesce(p_limit, 30), 1), 50);
$$;

create or replace function public.get_post_likers(p_post bigint)
returns table (user_id uuid, nickname text, avatar_path text, liked_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select pr.id, pr.nickname, pr.avatar_path, l.created_at
  from public.post_likes l
  join public.profiles pr on pr.id = l.user_id
  where l.post_id = p_post
    and public.can_see_likes(p_post)
    and not public.is_blocked_pair(l.user_id)
    and not public.is_suspended(l.user_id)
  order by l.created_at desc
  limit 300;
$$;

notify pgrst, 'reload schema';

-- 95일차 (2026-12-06): 내가 만드는 블로그 카테고리(네이버 블로그식)
-- 실행 순서: 이 블록 전체 실행 → 확인 SQL → 코드 병합(푸시)
-- 홈 피드는 지금처럼 공용 카테고리 9개(categories)로 찾고, 내 블로그 안에서는 내가 만든 카테고리로 정리한다.
-- 글 하나에 내 카테고리 하나(없으면 "미분류"), 하위 카테고리·비공개 카테고리 없음, 한 사람 최대 30개, 이름 1~20자.
-- 카테고리를 지우면 그 안의 글은 지워지지 않고 미분류가 된다. 계정을 지우면 카테고리도 함께 지워진다.

-- 1) 카테고리 표
create table if not exists blog_categories (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references profiles(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 20),
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists blog_categories_user_name_idx on blog_categories (user_id, lower(name));
create index if not exists blog_categories_user_sort_idx on blog_categories (user_id, sort_order, id);

alter table blog_categories enable row level security;

-- 읽기: 그 사람의 글을 볼 수 있는 사람만(비공개 계정·차단·정지 규칙이 글과 같다)
drop policy if exists "read blog categories of viewable authors" on blog_categories;
create policy "read blog categories of viewable authors"
  on blog_categories for select
  using (public.can_view_author(user_id));
drop policy if exists "users add own blog categories" on blog_categories;
create policy "users add own blog categories"
  on blog_categories for insert to authenticated
  with check (auth.uid() = user_id and not public.is_suspended(auth.uid()));
drop policy if exists "users edit own blog categories" on blog_categories;
create policy "users edit own blog categories"
  on blog_categories for update to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "users delete own blog categories" on blog_categories;
create policy "users delete own blog categories"
  on blog_categories for delete to authenticated
  using (auth.uid() = user_id);
revoke all on blog_categories from anon;
grant select on blog_categories to anon;

-- 이름 앞뒤 공백 정리, 30개 제한, 만든 사람·시각 바꾸지 못하게
create or replace function public.prepare_blog_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.name := btrim(regexp_replace(new.name, '\s+', ' ', 'g'));
  if char_length(new.name) = 0 then
    raise exception 'Category name required';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    if (select count(*) from public.blog_categories where user_id = new.user_id) >= 30 then
      raise exception 'Category limit exceeded';
    end if;
  else
    new.user_id := old.user_id;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;
drop trigger if exists prepare_blog_category_trigger on public.blog_categories;
create trigger prepare_blog_category_trigger
  before insert or update on public.blog_categories
  for each row execute function public.prepare_blog_category();

-- 2) 글·임시저장에 내 카테고리 칸(없으면 미분류). 카테고리를 지우면 비워진다
alter table posts add column if not exists blog_category_id bigint references blog_categories(id) on delete set null;
create index if not exists posts_blog_category_idx on posts (blog_category_id);
alter table post_drafts add column if not exists blog_category_id bigint references blog_categories(id) on delete set null;

-- 글쓴이 본인의 카테고리만 고를 수 있다(남의 카테고리 번호를 넣지 못하게)
create or replace function public.validate_post_blog_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.blog_category_id is not null
     and not exists (select 1 from public.blog_categories c where c.id = new.blog_category_id and c.user_id = new.author_id) then
    raise exception 'Invalid blog category';
  end if;
  return new;
end;
$$;
drop trigger if exists validate_post_blog_category_trigger on public.posts;
create trigger validate_post_blog_category_trigger
  before insert or update of blog_category_id on public.posts
  for each row execute function public.validate_post_blog_category();

create or replace function public.validate_draft_blog_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.blog_category_id is not null
     and not exists (select 1 from public.blog_categories c where c.id = new.blog_category_id and c.user_id = new.user_id) then
    raise exception 'Invalid blog category';
  end if;
  return new;
end;
$$;
drop trigger if exists validate_draft_blog_category_trigger on public.post_drafts;
create trigger validate_draft_blog_category_trigger
  before insert or update of blog_category_id on public.post_drafts
  for each row execute function public.validate_draft_blog_category();

revoke all on function public.prepare_blog_category() from public, anon, authenticated;
revoke all on function public.validate_post_blog_category() from public, anon, authenticated;
revoke all on function public.validate_draft_blog_category() from public, anon, authenticated;

notify pgrst, 'reload schema';

-- 99일차 (2026-12-10): 아이디(username)와 닉네임(이름) 나누기 (인스타그램처럼)
-- 실행 순서: 이 블록 실행 → 확인 SQL → 코드 병합(푸시). 되돌릴 때: 코드 되돌리기 → 롤백 SQL
-- 아이디: 영어 소문자·숫자·마침표(.)·밑줄(_) 3~20자, 겹치면 안 됨, 마침표로 시작·끝나거나 두 번 연속 불가
-- 닉네임: 이제 다른 사람과 겹쳐도 됨(아이디로 구분)
-- 아이디를 바꾸면 7일 동안 다시 바꿀 수 없음(사칭·혼란 방지). 처음 한 번(자동 아이디 → 내 아이디)도 이 규칙을 따름

alter table profiles add column if not exists username text;
alter table profiles add column if not exists username_changed_at timestamptz;

-- 1) 쓸 수 없는 아이디(운영자처럼 보이는 이름 등). 관리자 계정은 예외
create or replace function public.reserved_usernames()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['tidnote', 'admin', 'administrator', 'root', 'system', 'support', 'help', 'official',
               'operator', 'staff', 'moderator', 'mod', 'manager', 'security', 'null', 'undefined',
               'me', 'settings', 'login', 'signup', 'api', 'www', 'mail', 'about', 'terms', 'privacy',
               'policy', 'report', 'notice', 'everyone']::text[]
$$;

-- 2) 기존 회원 채우기: 닉네임이 아이디 규칙에 맞으면 소문자로 그대로, 아니면 user_ + id 앞 10자리
do $$
declare
  r record;
  cand text;
begin
  for r in select id, nickname from public.profiles where username is null order by created_at, id loop
    cand := lower(btrim(r.nickname));
    if cand !~ '^[a-z0-9._]{3,20}$' or cand ~ '(^\.|\.$|\.\.)'
       or cand = any (public.reserved_usernames())
       or exists (select 1 from public.profiles p where p.username = cand) then
      cand := 'user_' || substr(replace(r.id::text, '-', ''), 1, 10);
    end if;
    update public.profiles set username = cand where id = r.id;
  end loop;
end $$;

alter table profiles alter column username set not null;
create unique index if not exists profiles_username_idx on profiles (username);
alter table profiles drop constraint if exists profiles_username_format;
alter table profiles add constraint profiles_username_format
  check (username ~ '^[a-z0-9._]{3,20}$' and username !~ '(^\.|\.$|\.\.)');

-- 3) 닉네임은 이제 겹쳐도 됨
drop index if exists profiles_nickname_lower_idx;

-- 4) 아이디 저장 전 정리·검사: 소문자로, 쓸 수 없는 아이디 거절, 7일 제한, 바꾼 시각은 서버가 기록(직접 못 고침)
create or replace function public.prepare_profile_username()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.username := lower(btrim(new.username));
  if tg_op = 'UPDATE' then
    if new.username is not distinct from old.username then
      new.username_changed_at := old.username_changed_at;
      return new;
    end if;
    if old.username_changed_at is not null and old.username_changed_at > now() - interval '7 days'
       and not exists (select 1 from public.admins a where a.user_id = auth.uid()) then
      raise exception 'username_too_soon' using errcode = 'P0001';
    end if;
    new.username_changed_at := now();
  else
    new.username_changed_at := null;
  end if;
  if new.username = any (public.reserved_usernames())
     and not exists (select 1 from public.admins a where a.user_id = new.id) then
    raise exception 'username_reserved' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists prepare_profile_username on profiles;
create trigger prepare_profile_username
  before insert or update on profiles
  for each row execute function public.prepare_profile_username();

revoke all on function public.prepare_profile_username() from public, anon, authenticated;

-- 5) 가입 함수: 자동 아이디도 함께 만든다(약관 확인은 그대로)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  if coalesce(new.raw_user_meta_data ->> 'terms_version', '') <> public.current_terms_version() then
    raise exception 'Terms agreement required';
  end if;

  insert into public.profiles (id, nickname, username)
  values (new.id, 'user_' || substr(new.id::text, 1, 8), 'user_' || substr(replace(new.id::text, '-', ''), 1, 10));

  insert into public.user_consents (user_id, terms_version)
  values (new.id, public.current_terms_version());

  return new;
end;
$$;

notify pgrst, 'reload schema';

-- 101일차 (2026-12-10): 가입 후 프로필 설정(온보딩) + 관심 주제
-- 실행 순서: 이 블록 전체 실행 → 확인 SQL → 코드 병합(푸시)
-- 관심 주제는 본인만 읽고 쓴다(다른 사람에게 보이지 않음). 쓰는 곳: 사람 추천(내 관심 주제로 글을 쓰는 사람을 먼저),
-- 홈의 "관심 주제" 칩. 조회·체류 같은 행동 기록은 여전히 모으지 않는다.

-- 1) 관심 주제 표: 공용 카테고리 9개 중 최대 5개, 온보딩을 마친(또는 건너뛴) 시각
create table if not exists user_preferences (
  user_id uuid primary key default auth.uid() references profiles(id) on delete cascade,
  interests text[] not null default '{}',
  onboarded_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint user_preferences_interests_valid check (
    interests <@ array['daily','travel','food','language','it','hobby','study','culture','etc']::text[]
    and cardinality(interests) <= 5
  )
);

alter table user_preferences enable row level security;

drop policy if exists "users read own preferences" on user_preferences;
create policy "users read own preferences"
  on user_preferences for select to authenticated
  using (auth.uid() = user_id);
drop policy if exists "users add own preferences" on user_preferences;
create policy "users add own preferences"
  on user_preferences for insert to authenticated
  with check (auth.uid() = user_id);
drop policy if exists "users edit own preferences" on user_preferences;
create policy "users edit own preferences"
  on user_preferences for update to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "users delete own preferences" on user_preferences;
create policy "users delete own preferences"
  on user_preferences for delete to authenticated
  using (auth.uid() = user_id);
revoke all on user_preferences from anon;

-- 2) 저장 전 정리: 중복 제거·정렬, 수정 시각, 온보딩 시각은 한 번 찍히면 지워지지 않게
create or replace function public.prepare_user_preferences()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.interests := coalesce(array(select distinct x from unnest(new.interests) x where x is not null order by 1), '{}');
  new.updated_at := now();
  if tg_op = 'UPDATE' and old.onboarded_at is not null then
    new.onboarded_at := old.onboarded_at;
  end if;
  return new;
end;
$$;

drop trigger if exists prepare_user_preferences on user_preferences;
create trigger prepare_user_preferences
  before insert or update on user_preferences
  for each row execute function public.prepare_user_preferences();

revoke all on function public.prepare_user_preferences() from public, anon, authenticated;

-- 3) 사람 추천: "비슷한 주제" 판단에 내가 쓴 글의 카테고리 + 내 관심 주제를 함께 쓴다(나머지는 95일차와 같음)
create or replace function public.get_suggested_people(p_limit integer default 30)
returns table (id uuid, nickname text, avatar_path text, bio text, is_private boolean, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select auth.uid() as uid
  ),
  excluded as (
    select (select uid from me) as id
    union select f.following_id from public.follows f where f.follower_id = (select uid from me)
    union select b.blocked_id from public.blocks b where b.blocker_id = (select uid from me)
    union select b.blocker_id from public.blocks b where b.blocked_id = (select uid from me)
    union select s.user_id from public.suspensions s where s.until is null or s.until > now()
    union select u.id from auth.users u where u.banned_until > now()
  ),
  my_cats as (
    select coalesce(array_agg(distinct x.c), '{}') as cats
    from (
      select unnest(p.categories) as c from public.posts p where p.author_id = (select uid from me)
      union
      select unnest(up.interests) from public.user_preferences up where up.user_id = (select uid from me)
    ) x
  ),
  follows_you as (
    select f.follower_id as id, 1000 as score, 'follows_you' as reason
    from public.follows f
    where f.following_id = (select uid from me) and f.status = 'accepted'
  ),
  mutual as (
    select f2.following_id as id,
           800 + least(count(distinct f1.following_id), 20)::integer * 10 as score,
           'mutual' as reason
    from public.follows f1
    join public.follows f2 on f2.follower_id = f1.following_id and f2.status = 'accepted'
    where f1.follower_id = (select uid from me) and f1.status = 'accepted'
    group by f2.following_id
    having count(distinct f1.following_id) >= 2
  ),
  active as (
    select p.author_id as id,
           case when bool_or(p.categories && (select cats from my_cats)) then 500 else 300 end + least(count(*), 50)::integer * 5 as score,
           case when bool_or(p.categories && (select cats from my_cats)) then 'similar' else 'active' end as reason
    from public.posts p
    where p.created_at > now() - interval '30 days'
      and public.can_view_author(p.author_id)
    group by p.author_id
  ),
  newbies as (
    select pr.id, 100 as score, 'new' as reason
    from public.profiles pr
    where pr.created_at > now() - interval '14 days'
  ),
  everyone as (
    select pr.id, 0 as score, 'member' as reason from public.profiles pr
  ),
  cand as (
    select * from follows_you
    union all select * from mutual
    union all select * from active
    union all select * from newbies
    union all select * from everyone
  ),
  ranked as (
    select c.id, max(c.score) as score, (array_agg(c.reason order by c.score desc))[1] as reason
    from cand c
    where c.id is not null
      and not exists (select 1 from excluded e where e.id = c.id)
    group by c.id
  )
  select pr.id, pr.nickname, pr.avatar_path, pr.bio, pr.is_private, r.reason
  from ranked r
  join public.profiles pr on pr.id = r.id
  order by r.score desc, pr.created_at desc
  limit least(greatest(coalesce(p_limit, 30), 1), 50);
$$;

notify pgrst, 'reload schema';
