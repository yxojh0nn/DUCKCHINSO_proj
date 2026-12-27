// 마이그레이션 검증: Supabase auth·storage 를 흉내 낸 Postgres(PGlite)에 스키마를 올리고 권한·탈퇴 범위를 확인한다
// 실행: pnpm test:db
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const db = new PGlite()
const stub = `
create role anon; create role authenticated; create role service_role; create role supabase_auth_admin;
create schema auth; create schema storage;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean default false, raw_user_meta_data jsonb default '{}', encrypted_password text, email_confirmed_at timestamptz);
create schema extensions; create function extensions.crypt(p text, s text) returns text language sql as $$ select 'h:' || p $$; -- bcrypt 흉내
create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid);
create table auth.identities (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users on delete cascade, provider text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated; -- Supabase 기본 권한 (거르는 건 RLS)
create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
create publication supabase_realtime;
grant usage on schema public, storage, auth to authenticated, anon;
`
await db.exec(stub)
// 표 권한은 실제 Supabase 처럼 자동으로 주지 않고 마이그레이션(20261104000004_grants)이 준 것만 쓴다
for (const f of ['20261103000001_init.sql', '20261103000002_rls_and_rpc.sql', '20261104000004_grants.sql', '20261105000006_admin_review.sql', '20261105000007_admin_moderation.sql', '20261105000008_retention.sql', '20261105000009_report_fixes.sql', '20261106000010_word_filter.sql', '20261106000011_login_ids.sql', '20261106000012_login_needs_confirm.sql', '20261106000013_email_codes.sql', '20261110000014_warning_escalation.sql', '20261110000015_ticket_tips_admin_users.sql', '20261110000016_guest_cleanup.sql', '20261110000017_admin_post_user.sql', '20261111000018_replies_reviews_notify.sql', '20261111000019_guest_policy.sql', '20261111000020_concert_intro_images.sql', '20261111000021_security_guest_scope.sql', '20261111000022_own_edit.sql', '20261111000023_guest_profile_scope.sql', '20261111000024_admin_users_split.sql', '20261111000025_restricted_basics.sql', '20261111000026_guest_profile_lock.sql', '20261111000027_audit_and_integrity.sql', '20261111000028_admin_rpc.sql', '20261111000029_revoke_admin_grants.sql', '20261111000030_inquiry_delete_and_hardening.sql', '20261111000031_nickname_validate.sql', '20261111000032_revoke_sessions.sql', '20261112000033_notices.sql', '20261112000034_notice_period.sql', '20261112000035_notice_schedule.sql', '20261112000036_admin_badge.sql', '20261112000037_chat_media_gifs.sql', '20261113000038_klipy_gifs.sql', '20261113000039_fk_indexes.sql', '20261113000040_ticket_link_clicks.sql', '20261115000041_cancel_friend_request.sql', '20261117000042_my_inquiries.sql', '20261117000043_memberships.sql', '20261118000044_pg_subscriptions.sql', '20261119000045_user_region.sql', '20261119000046_region_public_daily_photos.sql', '20261119000047_pg_late_paid.sql', '20261119000048_nickname_key.sql', '20261120000049_insert_columns.sql', '20261120000050_silent_decline.sql', '20261120000051_check_password.sql', '20261121000052_social_handoff.sql', '20261121000053_atomic_attempts.sql', '20261121000054_review_after_start.sql', '20261121000055_chat_moderation_lock.sql', '20261121000056_contributions_points.sql', '20261121000057_multi_genre_nickname_optional.sql', '20261207000058_post_image_cleanup.sql', '20261208000059_store_subscriptions.sql', '20261227000060_concert_attendance.sql'])
  await db.exec(readFileSync(`${repo}supabase/migrations/${f}`, 'utf8'))

const ids = {}
for (const [k, anon] of [['a', false], ['b', false], ['c', true]]) {
  const r = await db.query(`insert into auth.users (email, is_anonymous) values ($1, $2) returning id`, [anon ? null : `${k}@x.com`, anon])
  ids[k] = r.rows[0].id
}
const prof = await db.query(`select id, nickname, is_guest from public.profiles order by created_at`)
assert.equal(prof.rows.length, 3)
assert.ok(prof.rows.find((p) => p.id === ids.c).nickname.startsWith('익명의 팬'))

// act as user
const as = async (k, sql, params = []) => {
  await db.exec(`reset role; select set_config('request.uid', '${ids[k]}', false); set role authenticated;`)
  try { return await db.query(sql, params) } finally { await db.exec('reset role') }
}

// prefs + community setup
const art = await db.query(`insert into public.artists (name) values ('YOASOBI'), ('Ado') returning id`)
for (const k of ['a', 'b', 'c']) {
  await as(k, `insert into public.user_artists (user_id, artist_id) values ($1, $2)`, [ids[k], art.rows[0].id])
  await as(k, `update public.profiles set profile_setup_done = true where id = $1`, [ids[k]])
  await as(k, `select public.agree_community('v1')`) // 동의 시각은 서버 함수로만 (I2)
}
// cannot escalate status
await assert.rejects(as('a', `update public.profiles set status = 'banned' where id = $1`, [ids.b]))
await assert.rejects(as('a', `update public.profiles set is_guest = true where id = $1`, [ids.a]))
// a cannot update b's bio (RLS filters → 0 rows)
const upd = await as('a', `update public.profiles set bio = 'hack' where id = $1`, [ids.b])
assert.equal(upd.affectedRows, 0)

const rec = await as('a', `select * from public.recommend_friends(10)`)
assert.deepEqual(rec.rows.map((r) => r.id), [ids.b]) // 비회원(c)은 추천에 나오지 않는다

// 보안 점검 1단계: 비회원은 사용자 검색·추천·친구·문의·추천(좋아요)·댓글 불가
assert.equal((await as('c', `select * from public.recommend_friends(10)`)).rows.length, 0)
assert.equal((await as('c', `select * from public.search_users('')`)).rows.length, 0)
assert.deepEqual((await as('a', `select id from public.search_users('')`)).rows.map((r) => r.id), [ids.b])
await assert.rejects(as('c', `select public.send_friend_request($1)`, [ids.a]), /members_only/)
await assert.rejects(as('a', `select public.send_friend_request($1)`, [ids.c]), /unavailable/)
await assert.rejects(as('c', `select public.block_user($1)`, [ids.a]), /members_only/)
await assert.rejects(as('c', `select public.ensure_support_room()`), /members_only/)
await assert.rejects(as('c', `insert into public.inquiries (user_id, category, body) values ($1, 'etc', 'x')`, [ids.c]))
assert.equal((await as('c', `select public.is_admin() as v`)).rows[0].v, false)
// 남의 프로필: 공개 칸만. 마지막 접속 시각은 못 읽고, 내 것은 my_profile() 로 전부
await assert.rejects(as('c', `select last_seen_at from public.profiles`), /permission denied/)
await assert.rejects(as('c', `select * from public.profiles`), /permission denied/)
assert.deepEqual((await as('c', `select id from public.profiles`)).rows.map((r) => r.id), [ids.c]) // 비회원: 아직 글·댓글 쓴 사람이 없으면 자기만
assert.equal((await as('a', `select id, nickname from public.profiles`)).rows.length, 3) // 회원: 전원
const mine = (await as('a', `select * from public.my_profile()`)).rows
assert.equal(mine.length, 1); assert.equal(mine[0].id, ids.a); assert.ok('last_seen_at' in mine[0])
// 취향 표는 본인 것만 직접 읽힌다
assert.deepEqual((await as('a', `select user_id from public.user_artists`)).rows.map((r) => r.user_id), [ids.a])
// 스토리지: 비회원은 사진을 못 올리고, 회원은 본인 경로를 읽을 수 있어 지울 수 있다
await assert.rejects(as('c', `insert into storage.objects (bucket_id, name) values ('public-media', $1)`, [`${ids.c}/x.png`]))
await as('a', `insert into storage.objects (bucket_id, name) values ('public-media', $1)`, [`${ids.a}/x.png`])
assert.equal((await as('a', `delete from storage.objects where name = $1`, [`${ids.a}/x.png`])).affectedRows, 1)
// 닉네임 허용 문자
await assert.rejects(as('a', `update public.profiles set nickname = '"><img>' where id = $1`, [ids.a]), /profiles_nickname_chars/)
await as('a', `update public.profiles set nickname = 'あいう 팬_1' where id = $1`, [ids.a])
await assert.rejects(as('a', `update public.profiles set nickname = '덕친😀' where id = $1`, [ids.a]), /profiles_nickname_chars/) // 이모지 불가
// 마이그 31: 규칙이 기존 행까지 적용됨(검증 완료). 가입 때 자동 닉네임(익명의 팬0000·덕친0000)은 규칙에 맞는다
assert.equal((await db.query(`select convalidated from pg_constraint where conname = 'profiles_nickname_chars'`)).rows[0].convalidated, true)
assert.equal((await db.query(`select count(*)::int n from public.profiles where nickname !~ '^[가-힣ㄱ-ㅎㅏ-ㅣぁ-ゖァ-ヺー一-龯A-Za-z0-9 _.\\-]+$'`)).rows[0].n, 0)

// friend flow
// 보낸 요청 취소: 보낸 사람만, 취소 뒤 다시 보낼 수 있다 (행은 cancelled 로 남아 하루 한도에 계속 센다)
const first = (await as('a', `select public.send_friend_request($1) as id`, [ids.b])).rows[0].id
await assert.rejects(as('b', `select public.cancel_friend_request($1)`, [ids.a]), /not_found/)
await as('a', `select public.cancel_friend_request($1)`, [ids.b])
assert.equal((await db.query(`select status from public.friend_requests where id = $1`, [first])).rows[0].status, 'cancelled')
await assert.rejects(as('a', `select public.cancel_friend_request($1)`, [ids.b]), /not_found/)
const req = await as('a', `select public.send_friend_request($1) as id`, [ids.b])
await assert.rejects(as('a', `select public.send_friend_request($1)`, [ids.b]), /duplicate/)
await assert.rejects(as('c', `select public.respond_friend_request($1, true)`, [req.rows[0].id]), /members_only/)
const room = (await as('b', `select public.respond_friend_request($1, true) as r`, [req.rows[0].id])).rows[0].r
assert.ok(room)
// 남의 프로필 카드: 취향·지난 관심 공연은 누구나, 다가오는 관심 공연은 친구만 (비회원 c 는 개수만)
const [cUp, cPast] = (await db.query(`insert into public.concerts (title, venue_name, venue_query, status) values
  ('다가올 공연', 'v', 'v', 'published'), ('지난 공연', 'v', 'v', 'published') returning id`)).rows.map((r) => r.id)
await db.query(`insert into public.concert_schedules (concert_id, starts_at) values ($1, now() + interval '10 days'), ($2, now() - interval '10 days')`, [cUp, cPast])
await as('a', `insert into public.favorites (user_id, concert_id) values ($1, $2), ($1, $3)`, [ids.a, cUp, cPast])
const cardBy = async (k) => (await as(k, `select * from public.profile_card($1)`, [ids.a])).rows[0]
assert.deepEqual((await cardBy('b')).favorite_ids.sort(), [cUp, cPast].sort())
const guestView = await cardBy('c')
assert.deepEqual(guestView.favorite_ids, [cPast]); assert.equal(guestView.upcoming_count, 1)
assert.equal(guestView.artist_ids.length, 1); assert.ok(!('last_seen_at' in guestView))
assert.equal((await cardBy('a')).favorite_ids.length, 2)
await as('a', `insert into public.messages (room_id, sender_id, body) values ($1, $2, 'hi')`, [room, ids.a])
await assert.rejects(as('c', `insert into public.messages (room_id, sender_id, body) values ($1, $2, 'x')`, [room, ids.c]))
assert.equal((await as('c', `select * from public.messages where room_id = $1`, [room])).rows.length, 0)
const rooms = await as('b', `select * from public.list_my_rooms()`)
assert.equal(rooms.rows[0].unread, 1)
await as('b', `select public.mark_room_read($1)`, [room])
assert.equal((await as('b', `select * from public.list_my_rooms()`)).rows[0].unread, 0)

// block cuts sending
await as('b', `select public.block_user($1)`, [ids.a])
await assert.rejects(as('a', `insert into public.messages (room_id, sender_id, body) values ($1, $2, 'hi2')`, [room, ids.a]))
assert.equal((await as('a', `select * from public.list_my_rooms()`)).rows[0].can_send, false)
await assert.rejects(as('a', `select public.send_friend_request($1)`, [ids.b]), /unavailable/)

// posts + likes
await assert.rejects(as('c', `insert into public.posts (author_id, title, body) values ($1, 't', 'b')`, [ids.c])) // 비회원은 글쓰기 불가
const post = await db.query(`insert into public.posts (author_id, title, body, tags) values ($1, 't', 'b', '{후기}') returning id`, [ids.c])
const pid = post.rows[0].id
assert.equal((await as('a', `select public.toggle_post_like($1) as v`, [pid])).rows[0].v, true)
assert.equal((await as('a', `select public.toggle_post_like($1) as v`, [pid])).rows[0].v, false)
await as('a', `insert into public.comments (post_id, author_id, body) values ($1, $2, 'c')`, [pid, ids.a])
// 비회원은 글·댓글 작성자만 보인다 (b 는 아무것도 안 써서 안 보임). 글 목록의 작성자 이름은 그대로 나온다
assert.deepEqual((await as('c', `select id from public.profiles`)).rows.map((r) => r.id).sort(), [ids.a, ids.c].sort())
assert.equal((await as('c', `select a.nickname from public.posts p join public.profiles a on a.id = p.author_id where p.id = $1`, [pid])).rows.length, 1)
assert.equal((await as('c', `select * from public.profile_card($1)`, [ids.b])).rows.length, 1) // 링크로 여는 상세 프로필은 된다
// b blocked a → b doesn't see a's comment
assert.equal((await as('b', `select * from public.comments`)).rows.length, 0)

// report snapshot
await as('b', `insert into public.reports (reporter, post_id, reason) values ($1, $2, 'spam')`, [ids.b, pid])

// support room
const sr = (await as('a', `select public.ensure_support_room() as r`)).rows[0].r
await as('a', `insert into public.messages (room_id, sender_id, body) values ($1, $2, 'help')`, [sr, ids.a])

// 운영자 화면: 일반 사용자는 검수 대기 공연·수집 목록을 보거나 바꿀 수 없고, 운영자(b)는 가능하다
const con = (await db.query(`insert into public.concerts (title, venue_name, venue_query, status, promoter) values ('검수 공연', 'v', 'v', 'review', '테스트기획') returning id`)).rows[0].id
await db.query(`insert into public.kopis_inbox (kopis_id, title) values ('PF1', 'Regallily Asia Tour')`)
assert.equal((await as('c', `select * from public.concerts where id = $1`, [con])).rows.length, 0)
// 3단계(마이그 29): 운영 표는 표 권한 자체가 없다 → RLS 이전에 permission denied
await assert.rejects(as('c', `select * from public.kopis_inbox`), /permission denied/)
await assert.rejects(as('c', `update public.concerts set status = 'published' where id = $1`, [con]), /permission denied/)
await assert.rejects(as('c', `insert into public.jpop_promoters (name) values ('가짜기획')`), /permission denied/)
await assert.rejects(as('c', `insert into public.artists (name, source) values ('가짜', 'admin')`), /permission denied/)
await assert.rejects(as('c', `select * from public.admin_search_inbox('Regal')`), /forbidden/)
await assert.rejects(as('c', `select public.admin_publish_concert($1, '{}', null)`, [con]), /forbidden/)
await db.query(`insert into public.admins (user_id) values ($1)`, [ids.b])
// 운영자도 표에 직접은 못 쓰고, 운영자 함수로만
await assert.rejects(as('b', `update public.concerts set status = 'published' where id = $1`, [con]), /permission denied/)
await assert.rejects(as('b', `select * from public.kopis_inbox`), /permission denied/)
assert.equal((await as('b', `select * from public.admin_search_inbox('regal')`)).rows.length, 1)
await as('b', `select public.admin_publish_concert($1, $2, null)`, [con, [art.rows[0].id]])
assert.equal((await db.query(`select status from public.concerts where id = $1`, [con])).rows[0].status, 'published')
assert.equal((await db.query(`select count(*)::int n from public.concert_artists where concert_id = $1`, [con])).rows[0].n, 1)
assert.equal((await db.query(`select count(*)::int n from public.jpop_promoters where name = '테스트기획'`)).rows[0].n, 1) // 게시한 공연의 기획사가 쌓인다
assert.equal((await as('b', `select public.admin_save_artist($1, 'Ado', null, null, '{레갈릴리}') as id`, [art.rows[1].id])).rows[0].id, art.rows[1].id)
assert.deepEqual((await db.query(`select aliases from public.artists where id = $1`, [art.rows[1].id])).rows[0].aliases, ['레갈릴리'])
assert.equal((await as('c', `select * from public.concerts where id = $1`, [con])).rows.length, 1) // 게시 후에는 모두에게 보인다

// 신고·제재: 운영자 함수는 일반 사용자가 부르면 거절된다
await assert.rejects(as('c', `select * from public.admin_reports()`), /forbidden/)
await assert.rejects(as('c', `select * from public.admin_inquiries()`), /forbidden/)
await assert.rejects(as('a', `select public.admin_sanction($1, 'ban', 'x')`, [ids.c]), /forbidden/)
const reps = (await as('b', `select * from public.admin_reports()`)).rows
assert.equal(reps.length, 1)
assert.equal(reps[0].kind, 'post')
assert.equal(reps[0].target_id, ids.c) // 글 신고의 대상은 글쓴이
await as('b', `select public.admin_resolve_report($1, 'resolved', true)`, [reps[0].id])
assert.equal((await db.query(`select status from public.posts where id = $1`, [pid])).rows[0].status, 'hidden')
assert.equal((await db.query(`select status from public.reports where id = $1`, [reps[0].id])).rows[0].status, 'resolved')
// 7일 이용 제한 → 글을 못 쓰고, 운영팀 대화방으로 알림을 받는다
await as('b', `select public.admin_sanction($1, 'suspend', '욕설', 7)`, [ids.c])
assert.equal((await db.query(`select status from public.profiles where id = $1`, [ids.c])).rows[0].status, 'suspended')
await assert.rejects(as('c', `insert into public.posts (author_id, title, body) values ($1, 't', 'b')`, [ids.c]))
assert.ok((await db.query(`select 1 from public.messages m join public.chat_members cm on cm.room_id = m.room_id where cm.user_id = $1 and m.body like '%7일%'`, [ids.c])).rows.length)
await assert.rejects(as('b', `select public.admin_sanction($1, 'warning', 'x')`, [ids.b]), /forbidden/) // 운영자는 제재 대상이 아니다
await assert.rejects(as('b', `select public.admin_sanction($1, 'suspend', 'x', 0)`, [ids.c]), /bad_request/)
// 기간이 끝나면 정기 작업이 제한을 푼다
await db.query(`update public.sanctions set ends_at = now() - interval '1 minute' where user_id = $1`, [ids.c])
await db.query(`select public.run_maintenance()`)
assert.equal((await db.query(`select status from public.profiles where id = $1`, [ids.c])).rows[0].status, 'active')
assert.equal((await as('b', `select * from public.admin_inquiries()`)).rows.length, 0)
// 보관 기간: 처리한 지 1년 지난 신고·제재는 지우고, 영구 제한 기록은 남긴다
await db.query(`insert into public.sanctions (user_id, level, reason, starts_at) values ($1, 'ban', '테스트', now() - interval '2 years')`, [ids.c])
await db.query(`update public.sanctions set ends_at = now() - interval '2 years' where level = 'suspend'`)
await db.query(`update public.reports set resolved_at = now() - interval '2 years' where id = $1`, [reps[0].id])
await db.query(`select public.run_maintenance()`)
assert.deepEqual((await db.query(`select level from public.sanctions where user_id = $1`, [ids.c])).rows.map((r) => r.level), ['ban'])
assert.equal((await db.query(`select count(*)::int n from public.reports`)).rows[0].n, 0)
await db.query(`delete from public.sanctions where user_id = $1`, [ids.c])
// 경고 누적: 1회 7일 제한 → 2회 14일 제한 → 3회 계정 정지
const statusOf = async () => (await db.query(`select status from public.profiles where id = $1`, [ids.c])).rows[0].status
const daysLeft = async () => (await db.query(`select round(extract(epoch from max(ends_at) - now()) / 86400)::int d from public.sanctions where user_id = $1 and level = 'suspend' and ends_at > now()`, [ids.c])).rows[0].d
await as('b', `select public.admin_sanction($1, 'warning', '욕설')`, [ids.c])
assert.equal(await statusOf(), 'suspended'); assert.equal(await daysLeft(), 7)
await db.query(`update public.sanctions set ends_at = now() - interval '1 minute' where user_id = $1 and level = 'suspend'`, [ids.c])
await db.query(`select public.run_maintenance()`)
assert.equal(await statusOf(), 'active')
await as('b', `select public.admin_sanction($1, 'warning', '욕설')`, [ids.c])
assert.equal(await statusOf(), 'suspended'); assert.equal(await daysLeft(), 14)
assert.ok((await db.query(`select 1 from public.messages m join public.chat_members cm on cm.room_id = m.room_id where cm.user_id = $1 and m.body like '%경고 2회%14일%'`, [ids.c])).rows.length)
await as('b', `select public.admin_sanction($1, 'warning', '욕설')`, [ids.c])
assert.equal(await statusOf(), 'banned')
assert.deepEqual((await db.query(`select level from public.sanctions where user_id = $1 order by starts_at, level`, [ids.c])).rows.map((r) => r.level).filter((l) => l === 'ban'), ['ban'])
await db.query(`delete from public.sanctions where user_id = $1`, [ids.c])
await db.query(`update public.profiles set status = 'active' where id = $1`, [ids.c])

// 금칙어: 글·댓글·프로필은 거절, 채팅은 가리고 원문은 운영자만
const newPost = (body) => as('a', `insert into public.posts (author_id, title, body) values ($1, '제목', $2) returning id`, [ids.a, body])
for (const bad of ['야 씨발 진짜', '씨.발', '씨 발 진짜', '씨1발', 'ㅅㅂ', 'ＦＵＣＫ'])
  await assert.rejects(newPost(bad), /blocked_word/, bad)
const okPost = (await newPost('7시 발표 예정, 시발점, 등신대 굿즈, 다시 발매')).rows[0].id // 오탐 없음
await assert.rejects(as('a', `insert into public.comments (post_id, author_id, body) values ($1, $2, '병.신')`, [okPost, ids.a]), /blocked_word/)
await assert.rejects(as('a', `update public.profiles set nickname = '보지' where id = $1`, [ids.a]), /blocked_word/)
await as('a', `update public.profiles set bio = '보지 마세요' where id = $1`, [ids.a]) // exact 단어는 닉네임 전체일 때만
await as('a', `insert into public.messages (room_id, sender_id, body) values ($1, $2, 'ㅋㅋ 씨발 뭐야')`, [sr, ids.a])
await as('a', `insert into public.messages (room_id, sender_id, body) values ($1, $2, '씨 발')`, [sr, ids.a])
const masked = (await db.query(`select m.id, m.body, o.body as orig from public.messages m left join public.message_originals o on o.message_id = m.id
  where m.room_id = $1 and m.sender_id = $2 order by m.created_at, m.body`, [sr, ids.a])).rows.filter((r) => r.orig)
assert.deepEqual(masked.map((r) => r.body).sort(), ['* *', 'ㅋㅋ ** 뭐야'])
await assert.rejects(as('a', `select * from public.message_originals`)) // 당사자도 원문을 못 읽는다
await as('a', `insert into public.reports (reporter, message_id, reason) values ($1, $2, 'abuse')`, [ids.a, masked[0].id])
assert.equal((await db.query(`select content_snapshot from public.reports where message_id = $1`, [masked[0].id])).rows[0].content_snapshot, masked[0].orig)
// 목록은 운영자만 읽고 고친다. 넣을 때 정규화된다
await assert.rejects(as('c', `select * from public.banned_words`), /permission denied/)
await assert.rejects(as('c', `insert into public.banned_words (word) values ('x')`), /permission denied/)
await assert.rejects(as('c', `select * from public.admin_test_text('x')`), /forbidden/)
await assert.rejects(as('c', `select public.admin_words()`), /forbidden/)
await assert.rejects(as('c', `select public.admin_add_word('x', false)`), /forbidden/)
await as('b', `select public.admin_add_word(' 발 표 ', false)`)
await assert.rejects(as('b', `select public.admin_add_word('발표', false)`), /word_exists/) // 정규화 후 같은 단어
assert.equal((await as('b', `select * from public.admin_test_text('7시 발표')`)).rows[0].word, '발표')
const words = (await as('b', `select public.admin_words() as w`)).rows[0].w
assert.ok(words.banned.some((x) => x.word === '발표')); assert.ok(Array.isArray(words.allowed))
await as('b', `select public.admin_add_word('발표회', true)`)
await as('b', `select public.admin_delete_word(true, '발표회')`)
assert.ok(!(await as('b', `select public.admin_words() as w`)).rows[0].w.allowed.includes('발표회'))
// 단어가 늘어도 이미 있는 글을 가릴 수 있다 (바뀐 칸만 검사). 운영자도 글 표에 직접 쓰진 못하고, 숨김은 운영자 함수(서버 권한)로 한다
await assert.rejects(as('b', `update public.posts set status = 'hidden' where id = $1`, [okPost]), /permission denied/)
await db.query(`update public.posts set status = 'hidden' where id = $1`, [okPost])
await db.query(`delete from public.reports where message_id = $1`, [masked[0].id])

// 로그인 아이디: 이메일 가입자만 아이디 만들기 대상. 네이버·카카오(external_ids)·아이디 있음은 제외
assert.ok(prof.rows.find((p) => p.id === ids.a).nickname.startsWith('덕친'), '닉네임 기본값에 이메일이 들어가지 않는다')
await db.query(`insert into auth.identities (user_id, provider) values ($1, 'email'), ($2, 'email')`, [ids.a, ids.b])
assert.deepEqual((await as('a', `select * from public.my_login()`)).rows[0], { social: null, has_login_id: false, needs_login_id: true })
assert.equal((await as('c', `select * from public.my_login()`)).rows[0].needs_login_id, false) // 비회원
await db.query(`insert into public.login_ids (user_id, id_hmac, id_enc) values ($1, 'h-a', 'v1:x:y')`, [ids.a])
assert.deepEqual((await as('a', `select * from public.my_login()`)).rows[0], { social: null, has_login_id: true, needs_login_id: false })
await db.query(`insert into public.external_ids (provider, subject_hmac, subject_enc, user_id) values ('kakao', 'k-b', 'v1:x:y', $1)`, [ids.b])
assert.deepEqual((await as('b', `select * from public.my_login()`)).rows[0], { social: 'kakao', has_login_id: false, needs_login_id: false })
await assert.rejects(db.query(`insert into public.login_ids (user_id, id_hmac, id_enc) values ($1, 'h-a', 'v1:x:y')`, [ids.b]), /duplicate/)
// 아이디 로그인: 맞는 비밀번호만 사용자 id. 앱은 이 함수를 부를 수 없다
await db.query(`update auth.users set encrypted_password = 'h:pw1' where id = $1`, [ids.a])
// 메일 인증 전에는 비밀번호가 맞아도 로그인되지 않는다 (남의 이메일로 가입해 로그인하는 것을 막는다)
assert.equal((await db.query(`select public.check_login('h-a', 'pw1') as u`)).rows[0].u, null)
await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [ids.a])
assert.equal((await db.query(`select public.check_login('h-a', 'pw1') as u`)).rows[0].u, ids.a)
assert.equal((await db.query(`select public.check_login('h-a', 'pw2') as u`)).rows[0].u, null)
assert.equal((await db.query(`select public.check_login('nope', 'pw1') as u`)).rows[0].u, null)
assert.equal((await db.query(`select * from public.login_id_by_email('A@X.COM')`)).rows[0].user_id, ids.a)
await assert.rejects(as('a', `select public.check_login('h-a', 'pw1')`), /permission denied/)
await assert.rejects(as('a', `select * from public.login_id_by_email('a@x.com')`), /permission denied/)
// 앱(anon·authenticated)은 아이디·외부 식별값·토큰·실패 기록 표를 읽지도 쓰지도 못한다
assert.equal((await db.query(`select public.email_registered('A@X.com') as r`)).rows[0].r, true)
assert.equal((await db.query(`select public.email_registered('nobody@x.com') as r`)).rows[0].r, false)
await assert.rejects(as('a', `select public.email_registered('a@x.com')`), /permission denied/)
for (const t of ['login_ids', 'external_ids', 'provider_tokens', 'login_attempts', 'email_codes'])
  await assert.rejects(as('a', `select * from public.${t}`), /permission denied/)
await assert.rejects(as('a', `insert into public.login_attempts (key) values ('x')`), /permission denied/)

// account deletion: delete a only; b, c data untouched
await as('a', `insert into public.reports (reporter, target_user, reason) values ($1, $2, 'spam')`, [ids.a, ids.c]) // 신고자는 자기 신고를 읽을 수 없다(returning 불가)
const repByA = (await db.query(`select id from public.reports where reporter = $1`, [ids.a])).rows[0].id
const before = (await db.query(`select count(*)::int n from public.profiles`)).rows[0].n
await db.query(`delete from auth.users where id = $1`, [ids.a])
assert.equal((await db.query(`select count(*)::int n from public.profiles`)).rows[0].n, before - 1)
assert.equal((await db.query(`select count(*)::int n from public.comments`)).rows[0].n, 0)
assert.equal((await db.query(`select count(*)::int n from public.posts`)).rows[0].n, 1)
// 탈퇴한 a 가 낸 신고는 남고 신고자 연결만 끊긴다
assert.equal((await db.query(`select reporter from public.reports where id = $1`, [repByA])).rows[0].reporter, null)
assert.equal((await db.query(`select count(*)::int n from public.user_artists where user_id = $1`, [ids.b])).rows[0].n, 1)
assert.equal((await db.query(`select count(*)::int n from public.login_ids`)).rows[0].n, 0) // 탈퇴하면 아이디도 지워진다
// ── 마이그 56: 정보 제보 + 포인트 ──
// 회원·가입 3일 뒤·제보 동의 후, 하루 10건, 같은 공연·종류 대기 1건 → 운영자 적용 시 반영·포인트·알림
ids.d = (await db.query(`insert into auth.users (email) values ('d@x.com') returning id`)).rows[0].id
await db.query(`insert into auth.identities (user_id, provider) values ($1, 'email')`, [ids.d])
await db.query(`update public.profiles set is_guest = false where id = $1`, [ids.d])
{
  const soon = new Date(Date.now() + 7 * 86400e3).toISOString()
  const tip = (k, at, url) => as(k, `select public.submit_contribution($1, 'ticket_open', open_at => $2, source_url => $3)`, [con, at, url])
  const msgs = async (like) => (await db.query(`select 1 from public.messages m join public.chat_members cm on cm.room_id = m.room_id where cm.user_id = $1 and m.body like $2`, [ids.d, like])).rows.length
  const sum = async () => (await as('d', `select coalesce(sum(delta), 0)::int s from public.my_points()`)).rows[0].s
  const contrib = async (user, extra = {}) => (await db.query(
    `insert into public.contributions (concert_id, user_id, kind, genre_ids, created_at) values ($1, $2, 'genre', $3, $4) returning id`,
    [con, user, extra.genres ?? [1], extra.at ?? new Date().toISOString()])).rows[0].id

  await assert.rejects(tip('c', soon, 'https://e.com'), /members_only/)
  await assert.rejects(tip('d', soon, 'https://example.com/notice'), /contrib_too_new/) // 가입 3일 전
  await db.query(`update public.profiles set created_at = now() - interval '4 days' where id = $1`, [ids.d])
  await assert.rejects(tip('d', soon, 'https://example.com/notice'), /contrib_consent/) // 동의 전
  await assert.rejects(as('c', `select public.agree_contribution('v1')`), /members_only/)
  await assert.rejects(as('d', `select public.set_contrib_nickname('v1', true)`), /contrib_consent/) // 동의 전엔 표시 설정도 없음
  await as('d', `select public.agree_contribution('v1', true)`)
  await tip('d', soon, 'https://example.com/notice')
  await assert.rejects(tip('d', soon, 'https://example.com/2'), /tip_exists/)
  await assert.rejects(tip('d', soon, 'javascript:alert(1)'), /tip_bad_url|tip_exists/)
  await assert.rejects(tip('d', new Date(Date.now() + 3 * 365 * 86400e3).toISOString(), 'https://e.com'), /tip_bad_date/)
  // 표는 직접 못 읽고 못 쓴다 (포인트 셀프 지급 불가)
  for (const t of ['contributions', 'point_ledger', 'concert_infos', 'contribution_sanctions'])
    await assert.rejects(as('d', `select * from public.${t}`), /permission denied/, t)
  await assert.rejects(as('d', `insert into public.point_ledger (user_id, delta, reason, label) values ($1, 999, 'contribution', 'x')`, [ids.d]), /permission denied/)
  await assert.rejects(as('d', `select * from public.admin_contributions('pending')`), /forbidden/)
  await assert.rejects(as('d', `select public.admin_approve_contribution(gen_random_uuid())`), /forbidden/)

  const pending = (await as('b', `select * from public.admin_contributions('pending')`)).rows
  assert.equal(pending.length, 1); assert.equal(pending[0].current_open_at, null); assert.equal(pending[0].nickname.length > 0, true)
  await as('b', `select public.admin_approve_contribution($1)`, [pending[0].id])
  assert.equal(new Date((await db.query(`select ticket_open_at from public.concerts where id = $1`, [con])).rows[0].ticket_open_at).toISOString(), soon)
  assert.ok(await msgs('%예매 오픈일%30포인트%'))
  await assert.rejects(as('b', `select public.admin_approve_contribution($1)`, [pending[0].id]), /not_found/) // 이미 처리됨 → 두 번 지급 없음
  assert.equal(await sum(), 30)
  assert.match((await as('d', `select label from public.my_points()`)).rows[0].label, /예매 오픈일/)

  // 공연 정보: 금칙어 차단, 운영자가 0~30 포인트, 공개 페이지에 동의한 제보자 닉네임
  const info = (body) => as('d', `select public.submit_contribution($1, 'info', category => 'tips', title => '입장 팁', body => $2)`, [con, body])
  await assert.rejects(info('굿즈 줄 서다가 병.신 같은 일'), /blocked_word/)
  await assert.rejects(info('짧음'), /contrib_bad_text/)
  await info('굿즈 줄은 두 시간 전부터 서요. <b>꼭</b>')
  const infoId = (await as('b', `select id from public.admin_contributions('pending')`)).rows[0].id
  await assert.rejects(as('b', `select public.admin_approve_contribution($1, 31)`, [infoId]), /bad_points/)
  await as('b', `select public.admin_approve_contribution($1, 25)`, [infoId])
  assert.equal(await sum(), 55)
  const extra = (await as('c', `select * from public.concert_extra($1)`, [con])).rows // 비회원도 읽기 가능
  const dNick = (await db.query(`select nickname from public.profiles where id = $1`, [ids.d])).rows[0].nickname
  assert.equal(extra.find((x) => x.kind === 'info').nickname, dNick)
  assert.equal(extra.find((x) => x.kind === 'ticket_open').nickname, dNick)
  // 닉네임 표시는 선택: 끄면 이미 공개된 정보에서도 바로 사라진다
  await as('d', `select public.set_contrib_nickname('v1', false)`)
  assert.ok((await as('c', `select * from public.concert_extra($1)`, [con])).rows.every((x) => x.nickname === null))
  await as('d', `select public.set_contrib_nickname('v1', true)`)
  // 운영자가 값을 직접 바꾸면 그 제보자 표시는 사라진다
  await db.query(`update public.concerts set ticket_open_at = now() + interval '9 days' where id = $1`, [con])
  assert.equal((await as('c', `select * from public.concert_extra($1)`, [con])).rows.some((x) => x.kind === 'ticket_open'), false)

  // 예매일·장르: 먼저 적용된 한 건만 지급, 같은 공연·종류 대기 제보는 중복으로
  // 장르는 여러 개 (1~3개, 있는 장르만, 겹치지 않게)
  const genre = (g) => as('d', `select public.submit_contribution($1, 'genre', genres => $2::smallint[])`, [con, g])
  await assert.rejects(genre([]), /bad_genres/)
  await assert.rejects(genre([1, 2, 3, 4]), /bad_genres/)
  await assert.rejects(genre([99]), /bad_genres/)
  await genre([3, 2, 3])
  const g1 = (await as('b', `select id, genre_ids from public.admin_contributions('pending')`)).rows[0]
  assert.deepEqual(g1.genre_ids, [2, 3]) // 정렬·중복 제거
  await assert.rejects(db.query(`update public.concerts set genre_ids = '{1,1}' where id = $1`, [con]), /bad_genres/)
  const g2 = await contrib(ids.b, { genres: [4] })
  await assert.rejects(as('b', `select public.admin_approve_contribution($1)`, [g2]), /self_review/) // 운영자 본인 제보 검수 불가
  await as('b', `select public.admin_approve_contribution($1)`, [g1.id])
  assert.deepEqual((await db.query(`select genre_ids from public.concerts where id = $1`, [con])).rows[0].genre_ids, [2, 3])
  assert.equal((await db.query(`select status from public.contributions where id = $1`, [g2])).rows[0].status, 'duplicate')
  assert.equal(await sum(), 65)
  assert.equal((await as('c', `select * from public.concert_extra($1)`, [con])).rows.find((x) => x.kind === 'genre').nickname, dNick)
  await assert.rejects(genre([3, 2]), /contrib_same/) // 순서만 다른 같은 조합

  // 하루 10건 (이미 처리된 건도 센다)
  for (let i = 0; i < 7; i++) await db.query(`insert into public.contributions (concert_id, user_id, kind, genre_ids, status) values ($1, $2, 'genre', '{1}', 'rejected')`, [con, ids.d])
  await assert.rejects(genre([4]), /daily_limit/)

  // 거부: 사유 필수·사용자에게 전달, 그냥 거부는 제재에 세지 않는다
  const plain = await contrib(ids.d)
  await assert.rejects(as('b', `select public.admin_reject_contribution($1, ' ')`, [plain]), /bad_reason/)
  await as('b', `select public.admin_reject_contribution($1, '공지에 없는 날짜예요')`, [plain])
  assert.ok(await msgs('%반려%공지에 없는 날짜예요%'))
  assert.equal((await db.query(`select count(*)::int n from public.contribution_sanctions where user_id = $1`, [ids.d])).rows[0].n, 0)
  assert.equal((await as('b', `select * from public.admin_contributions('done')`)).rows.some((x) => x.id === plain), true)

  // 거부 및 제재: 7일 → 14일 → 30일 → 영구
  for (const days of [7, 14, 30, null]) {
    const x = await contrib(ids.d)
    await as('b', `select public.admin_reject_contribution($1, '고의로 틀린 정보', true)`, [x])
    const s = (await db.query(`select ends_at from public.contribution_sanctions where contribution_id = $1`, [x])).rows[0]
    if (days === null) assert.equal(s.ends_at, null)
    else assert.equal(Math.round((new Date(s.ends_at) - Date.now()) / 86400e3), days)
  }
  assert.equal((await as('b', `select * from public.admin_contributions('penalized')`)).rows.length, 4)
  assert.equal((await as('d', `select * from public.my_contrib_restriction()`)).rows[0].ends_at, null)
  await db.query(`delete from public.contributions where user_id = $1 and created_at > now() - interval '1 day'`, [ids.d]) // 하루 한도 비우기
  await assert.rejects(tip('d', soon, 'https://example.com/3'), /contrib_restricted/)
  assert.ok(await msgs('%더 이상 쓸 수 없어요%'))
  assert.equal(await sum(), 65) // 제재는 포인트를 건드리지 않는다
  await assert.rejects(as('b', `select public.admin_reject_contribution($1, 'x', true)`, [await contrib(ids.b)]), /self_review/)
}

// 운영자 전체 사용자: 검색·전체 수·로그인 방식, 운영자만
// 회원·비회원 칸 분리: 기본은 회원만, guests=true 면 비회원만
const users = (await as('b', `select * from public.admin_users('', 50, 0)`)).rows
assert.ok(users.length >= 2); assert.equal(Number(users[0].total), users.length)
assert.ok(users.every((u) => !u.is_guest))
assert.equal(users.find((u) => u.id === ids.d).login, 'email')
const guestRows = (await as('b', `select * from public.admin_users('', 50, 0, true)`)).rows
assert.ok(guestRows.length >= 1 && guestRows.every((u) => u.is_guest))
assert.equal(guestRows.find((u) => u.id === ids.c).login, 'guest')
assert.equal(users.find((u) => u.id === ids.b).is_admin, true)
const dNick = users.find((u) => u.id === ids.d).nickname
assert.deepEqual((await as('b', `select id from public.admin_users($1)`, [dNick])).rows.map((r) => r.id), [ids.d])
const stats = (await as('b', `select * from public.admin_user_stats()`)).rows[0]
assert.ok(Number(stats.members) >= 2 && Number(stats.guests) >= 1)
await assert.rejects(as('d', `select * from public.admin_users()`), /forbidden/)
// 비회원: 14일 무접속이면 정기 작업이 지운다. 회원·최근 접속 비회원은 그대로
const g1 = (await db.query(`insert into auth.users (is_anonymous) values (true) returning id`)).rows[0].id
const g2 = (await db.query(`insert into auth.users (is_anonymous) values (true) returning id`)).rows[0].id
await db.query(`update public.profiles set last_seen_at = now() - interval '15 days' where id = any($1)`, [[g1, ids.d]])
await db.query(`update public.profiles set last_seen_at = now() - interval '13 days' where id = $1`, [g2])
assert.equal((await db.query(`select public.cleanup_guests() as n`)).rows[0].n, 1)
assert.equal((await db.query(`select count(*)::int n from public.profiles where id = any($1)`, [[g1, g2, ids.d]])).rows[0].n, 2)
assert.ok((await db.query(`select nickname from public.profiles where id = $1`, [g2])).rows[0].nickname.startsWith('익명의 팬'))
await assert.rejects(as('d', `select public.cleanup_guests()`), /permission denied/)
// 운영자 글 삭제: 사유와 함께 지우고 작성자에게 알림, 대기 신고는 조치 완료. 일반 회원은 불가
await db.query(`update public.profiles set community_agreed_at = now(), profile_setup_done = true where id = $1`, [ids.d])
// 마이그 58: 지운 글의 사진 URL 을 돌려준다. 작성자 자신의 posts 폴더 것만 (남의 사진 URL 을 넣어도 지우게 하지 않음)
const pub = (path) => `https://x.supabase.co/storage/v1/object/public/public-media/${path}`
const dPost = (await as('d', `insert into public.posts (author_id, title, body, image_urls) values ($1, '삭제될 글', '본문', $2) returning id`,
  [ids.d, [pub(`${ids.d}/posts/p.png`), pub(`${ids.a}/posts/a.png`), pub(`${ids.d}/avatar/me.png`)]])).rows[0].id
await db.query(`insert into public.reports (reporter, target_user, post_id, reason) values ($1, $2, $3, 'spam')`, [ids.b, ids.d, dPost])
await assert.rejects(as('d', `select public.admin_delete_post($1, '스팸')`, [dPost]), /forbidden/)
await assert.rejects(as('b', `select public.admin_delete_post($1, ' ')`, [dPost]), /bad_request/)
assert.deepEqual((await as('b', `select public.admin_delete_post($1, '스팸·홍보') urls`, [dPost])).rows[0].urls, [pub(`${ids.d}/posts/p.png`)])
// 운영자는 남의 글 사진을 지울 수 있고, 다른 폴더(프로필 등)는 못 지운다. 일반 회원은 남의 글 사진을 못 지운다
await db.query(`insert into storage.objects (bucket_id, name) values ('public-media', $1), ('public-media', $2), ('public-media', $3)`,
  [`${ids.d}/posts/p.png`, `${ids.d}/posts/q.png`, `${ids.d}/avatar/me.png`])
assert.equal((await as('a', `delete from storage.objects where name = $1`, [`${ids.d}/posts/q.png`])).affectedRows, 0)
assert.equal((await as('b', `delete from storage.objects where name = $1`, [`${ids.d}/posts/p.png`])).affectedRows, 1)
assert.equal((await as('b', `delete from storage.objects where name = $1`, [`${ids.d}/avatar/me.png`])).affectedRows, 0)
assert.equal((await db.query(`select count(*)::int n from public.posts where id = $1`, [dPost])).rows[0].n, 0)
assert.equal((await db.query(`select status from public.reports where target_user = $1 order by created_at desc limit 1`, [ids.d])).rows[0].status, 'resolved')
assert.ok((await db.query(`select 1 from public.messages m join public.chat_members cm on cm.room_id = m.room_id where cm.user_id = $1 and m.body like '%글이 삭제됐어요%삭제될 글%'`, [ids.d])).rows.length)
await assert.rejects(as('b', `select public.admin_delete_post($1, '스팸')`, [dPost]), /not_found/)

// 운영자 사용자 상세·제재 이력
const ud = (await as('b', `select * from public.admin_user($1)`, [ids.d])).rows[0]
assert.equal(ud.login, 'email'); assert.equal(ud.reports_against, 1); assert.equal(ud.posts, 0)
await as('b', `select public.admin_sanction($1, 'warning', '테스트')`, [ids.d])
assert.deepEqual((await as('b', `select level from public.admin_user_sanctions($1)`, [ids.d])).rows.map((r) => r.level).sort(), ['suspend', 'warning'])
await assert.rejects(as('d', `select * from public.admin_user($1)`, [ids.d]), /forbidden|account_restricted/)
// 대댓글: 한 단계로 붙고, 다른 글의 댓글에는 못 단다. 원 댓글을 지우면 답글도 지워진다
await db.query(`update public.profiles set status = 'active' where id = $1`, [ids.d])
await db.query(`delete from public.sanctions where user_id = $1`, [ids.d])
const rp = (await as('d', `insert into public.posts (author_id, title, body) values ($1, '대댓글 글', '본문') returning id`, [ids.d])).rows[0].id
const root = (await as('d', `insert into public.comments (post_id, author_id, body) values ($1, $2, '원 댓글') returning id`, [rp, ids.d])).rows[0].id
const r1 = (await as('d', `insert into public.comments (post_id, author_id, body, parent_id, reply_to) values ($1, $2, '답글', $3, $2) returning id, parent_id`, [rp, ids.d, root])).rows[0]
assert.equal(r1.parent_id, root)
const r2 = (await as('d', `insert into public.comments (post_id, author_id, body, parent_id, reply_to) values ($1, $2, '답글의 답글', $3, $2) returning parent_id, reply_to`, [rp, ids.d, r1.id])).rows[0]
assert.equal(r2.parent_id, root); assert.equal(r2.reply_to, ids.d)
const other = (await as('d', `insert into public.posts (author_id, title, body) values ($1, '다른 글', '본문') returning id`, [ids.d])).rows[0].id
await assert.rejects(as('d', `insert into public.comments (post_id, author_id, body, parent_id) values ($1, $2, 'x', $3)`, [other, ids.d, root]), /bad_request/)
assert.equal((await db.query(`select comment_count from public.posts where id = $1`, [rp])).rows[0].comment_count, 3)
await as('d', `delete from public.comments where id = $1`, [root])
assert.equal((await db.query(`select count(*)::int n from public.comments where post_id = $1`, [rp])).rows[0].n, 0)
// 글·댓글 수정: 작성자 본인만, 함수로만. 다른 회원(b)·비회원(c)은 못 고치고, 표 직접 수정도 막힌다
const ec = (await as('d', `insert into public.comments (post_id, author_id, body) values ($1, $2, '원래 댓글') returning id`, [rp, ids.d])).rows[0].id
await as('d', `select public.edit_post($1, '고친 제목', '고친 내용', '{후기}')`, [rp])
await as('d', `select public.edit_comment($1, '고친 댓글')`, [ec])
const edited = (await db.query(`select p.title, p.edited_at, c.body from public.posts p join public.comments c on c.post_id = p.id where c.id = $1`, [ec])).rows[0]
assert.equal(edited.title, '고친 제목'); assert.equal(edited.body, '고친 댓글'); assert.ok(edited.edited_at)
await assert.rejects(as('b', `select public.edit_post($1, 'x', 'x', '{}')`, [rp]), /not_found/)
await assert.rejects(as('b', `select public.edit_comment($1, 'x')`, [ec]), /not_found/)
await assert.rejects(as('c', `select public.edit_comment($1, 'x')`, [ec]), /members_only/)
const ep = (await as('d', `insert into public.posts (author_id, title, body) values ($1, '남의 글 테스트', '본문') returning id`, [ids.d])).rows[0].id
ids.e = (await db.query(`insert into auth.users (email) values ('e@x.com') returning id`)).rows[0].id
await db.query(`update public.profiles set is_guest = false, community_agreed_at = now(), profile_setup_done = true where id = $1`, [ids.e])
await assert.rejects(as('e', `update public.posts set title = 'hack' where id = $1`, [ep]), /permission denied/)
await assert.rejects(as('d', `update public.posts set title = 'direct' where id = $1`, [ep]), /permission denied/) // 본인도 표 직접 수정은 불가 (상태·추천 수 보호, 마이그 29 로 권한 자체 회수)
await assert.rejects(as('e', `update public.comments set body = 'hack' where id = $1`, [ec]), /permission denied/)
await assert.rejects(as('e', `select public.edit_post($1, 'x', 'x', '{}')`, [ep]), /not_found/)
await assert.rejects(as('d', `select public.edit_post($1, '씨발', '본문', '{}')`, [ep]), /blocked_word/)
await db.query(`update public.posts set status = 'hidden' where id = $1`, [ep])
await assert.rejects(as('d', `select public.edit_post($1, '가려진 글 수정', '본문', '{}')`, [ep]), /not_found/) // 운영자가 가린 글은 못 고친다
// 정지 계정: 캘린더(관심 공연·아티스트)와 문의는 되고, 친구·DM·커뮤니티는 안 된다
const dmReq = (await as('d', `select public.send_friend_request($1) as id`, [ids.e])).rows[0].id
const dm = (await as('e', `select public.respond_friend_request($1, true) as r`, [dmReq])).rows[0].r
await db.query(`update public.profiles set status = 'banned' where id = $1`, [ids.e])
await as('e', `insert into public.favorites (user_id, concert_id) values ($1, $2)`, [ids.e, cUp])
await as('e', `insert into public.user_artists (user_id, artist_id) values ($1, $2)`, [ids.e, art.rows[0].id])
const eSupport = (await as('e', `select public.ensure_support_room() as r`)).rows[0].r
await as('e', `insert into public.inquiries (user_id, category, body) values ($1, 'account', '제재 이의 제기')`, [ids.e])
await as('e', `insert into public.messages (room_id, sender_id, body) values ($1, $2, '문의 추가')`, [eSupport, ids.e])
await assert.rejects(as('e', `insert into public.messages (room_id, sender_id, body) values ($1, $2, 'dm')`, [dm, ids.e])) // 친구 DM 은 막힘
await assert.rejects(as('e', `select public.send_friend_request($1)`, [ids.b]), /account_restricted/)
await assert.rejects(as('e', `insert into public.comments (post_id, author_id, body) values ($1, $2, 'x')`, [rp, ids.e]))
await as('d', `insert into public.messages (room_id, sender_id, body) values ($1, $2, 'active dm')`, [dm, ids.d]) // 상대(활성 회원)는 그대로
// 비회원: 닉네임·사진·배너는 못 바꾸고 소개글은 된다. 운영자 SQL 정리(본인이 아닌 변경)는 된다
const g = (await db.query(`insert into auth.users (is_anonymous) values (true) returning id`)).rows[0].id
ids.g = g
await assert.rejects(as('g', `update public.profiles set nickname = '새닉네임' where id = $1`, [g]), /members_only/)
await assert.rejects(as('g', `update public.profiles set banner_url = 'https://evil.example/x.png' where id = $1`, [g]), /members_only/)
await assert.rejects(as('g', `update public.profiles set avatar_url = 'https://evil.example/x.png' where id = $1`, [g]), /members_only/)
await as('g', `update public.profiles set bio = '소개', last_seen_at = now() where id = $1`, [g])
await db.exec(`select set_config('request.uid', '', false)`) // SQL Editor 처럼 로그인 사용자 없음
await db.query(`update public.profiles set nickname = '익명의 팬0001' where id = $1`, [g])
// ── 2단계 (마이그 27) ──
// I2: 동의 시각은 직접 못 바꾸고, 함수는 동의 기록과 함께 찍는다
await assert.rejects(as('d', `update public.profiles set community_agreed_at = now() where id = $1`, [ids.d]), /permission denied/)
const consentCount = async () => (await db.query(`select count(*)::int n from public.consents where user_id = $1 and item = 'community'`, [ids.d])).rows[0].n
const consentsBefore = await consentCount()
await as('d', `select public.agree_community('v2')`)
assert.equal(await consentCount(), consentsBefore + 1)
// M7·M8: 운영자(b)가 musicbrainz 라고 보내도 admin 으로 저장되고, 누가 했는지 남는다. 운영 기록은 앱에서 못 읽는다
await assert.rejects(as('b', `insert into public.artists (name, source) values ('출처 위조', 'musicbrainz')`), /permission denied/) // 3단계: 표 직접 쓰기 불가
const fakeArtId = (await as('b', `select public.admin_save_artist(null, '출처 위조', null, null, '{}') as id`)).rows[0].id
const fakeArt = (await db.query(`select id, source, created_by from public.artists where id = $1`, [fakeArtId])).rows[0]
assert.equal(fakeArt.source, 'admin'); assert.equal(fakeArt.created_by, ids.b)
await as('b', `select public.admin_publish_concert($1, '{}', now())`, [cUp])
const stamped = (await db.query(`select source, updated_by from public.concerts where id = $1`, [cUp])).rows[0]
assert.equal(stamped.source, 'admin'); assert.equal(stamped.updated_by, ids.b)
const audits = (await db.query(`select table_name, action from public.admin_audit_log where actor = $1`, [ids.b])).rows
assert.ok(audits.some((r) => r.table_name === 'artists' && r.action === 'insert'))
assert.ok(audits.some((r) => r.table_name === 'concerts' && r.action === 'update'))
await assert.rejects(as('b', `select * from public.admin_audit_log`), /permission denied/)
await db.exec(`select set_config('request.uid', '', false)`) // 수집 함수처럼 로그인 사용자 없음 → 보낸 출처 그대로
await db.query(`update public.artists set name = '수집 갱신', source = 'musicbrainz' where id = $1`, [fakeArt.id])
assert.equal((await db.query(`select source from public.artists where id = $1`, [fakeArt.id])).rows[0].source, 'musicbrainz')
// L7: 내 메시지만 지운다. 화면엔 '삭제된 메시지예요', 원문은 운영자용으로 남아 나중에 신고해도 스냅숏에 원문이 들어간다
const dMsg = (await db.query(`select id from public.messages where room_id = $1 and sender_id = $2 and body = 'active dm'`, [dm, ids.d])).rows[0].id
await assert.rejects(as('e', `select public.delete_my_message($1)`, [dMsg]), /not_found/)
assert.equal((await as('d', `select public.delete_my_message($1) as p`, [dMsg])).rows[0].p, null)
const gone = (await db.query(`select body, deleted_at from public.messages where id = $1`, [dMsg])).rows[0]
assert.equal(gone.body, '삭제된 메시지예요'); assert.ok(gone.deleted_at)
await assert.rejects(as('d', `select public.delete_my_message($1)`, [dMsg]), /not_found/)
await db.query(`insert into public.reports (reporter, message_id, reason) values ($1, $2, 'abuse')`, [ids.e, dMsg])
assert.equal((await db.query(`select content_snapshot from public.reports where message_id = $1`, [dMsg])).rows[0].content_snapshot, 'active dm')
await db.query(`delete from public.reports where message_id = $1`, [dMsg])
// 정지 계정(e): 사용자 검색·추천 0건, 프로필 수정 불가(알림 설정은 됨), 친구 DM 방은 보낼 수 없음 표시, 운영팀 방은 가능
assert.equal((await as('e', `select * from public.search_users('')`)).rows.length, 0)
assert.equal((await as('e', `select * from public.recommend_friends(10)`)).rows.length, 0)
await assert.rejects(as('e', `update public.profiles set bio = '이의 있음' where id = $1`, [ids.e]), /account_restricted/)
await as('e', `update public.profiles set notify_like = false where id = $1`, [ids.e])
const eRooms = (await as('e', `select room_id, kind, can_send from public.list_my_rooms()`)).rows
assert.equal(eRooms.find((r) => r.room_id === dm).can_send, false)
assert.equal(eRooms.find((r) => r.kind === 'support').can_send, true)
// ── 마이그 30 ──
// 답변 완료 문의만 운영자가 지운다. 대기 중은 거절, 일반 회원은 forbidden, 지운 사실은 운영 기록에
const eInq = (await db.query(`select id from public.inquiries where user_id = $1 order by created_at desc limit 1`, [ids.e])).rows[0].id
await assert.rejects(as('b', `select public.admin_delete_inquiry($1)`, [eInq]), /not_answered/)
await db.query(`update public.inquiries set status = 'answered', answer = '답변', answered_at = now() where id = $1`, [eInq])
await assert.rejects(as('d', `select public.admin_delete_inquiry($1)`, [eInq]), /forbidden/)
await as('b', `select public.admin_delete_inquiry($1)`, [eInq])
assert.equal((await db.query(`select count(*)::int n from public.inquiries where id = $1`, [eInq])).rows[0].n, 0)
assert.equal((await db.query(`select count(*)::int n from public.admin_audit_log where table_name = 'inquiries' and action = 'delete' and actor = $1`, [ids.b])).rows[0].n, 1)
await assert.rejects(as('b', `select public.admin_delete_inquiry($1)`, [eInq]), /not_found/)
// 남의 차단 관계는 함수로도 알아낼 수 없다 (당사자만 true)
await db.query(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [ids.d, ids.e])
assert.equal((await as('d', `select public.is_blocked_between($1, $2) as v`, [ids.d, ids.e])).rows[0].v, true)
assert.equal((await as('b', `select public.is_blocked_between($1, $2) as v`, [ids.d, ids.e])).rows[0].v, false)
await db.query(`delete from public.blocks where blocker = $1 and blocked = $2`, [ids.d, ids.e])
// 비로그인(anon) 요청은 회원 전용 함수를 못 부른다. 공연 공개 정책이 쓰는 is_admin() 은 그대로
await db.exec(`reset role; select set_config('request.uid', '', false); set role anon`)
try {
  await assert.rejects(db.query(`select public.my_profile()`), /permission denied/)
  await assert.rejects(db.query(`select public.is_member()`), /permission denied/)
  assert.ok((await db.query(`select count(*) from public.concerts where status = 'published'`)).rows.length)
} finally { await db.exec('reset role') }
// 마이그 32: 비밀번호 재설정 뒤 모든 로그인 끊기 — 서버 키만, 그 사람 세션만
await db.query(`insert into auth.sessions (user_id) values ($1), ($1), ($2)`, [ids.d, ids.b])
await assert.rejects(as('d', `select public.revoke_user_sessions($1)`, [ids.b]), /permission denied/)
await db.query(`select public.revoke_user_sessions($1)`, [ids.d])
assert.deepEqual((await db.query(`select user_id from auth.sessions`)).rows.map((r) => r.user_id), [ids.b])
// 알림 종류별 설정: 본인이 바꿀 수 있다
await as('d', `update public.profiles set notify_like = false, notify_concert = false where id = $1`, [ids.d])
assert.deepEqual((await db.query(`select notify_friend, notify_like, notify_comment, notify_concert from public.profiles where id = $1`, [ids.d])).rows[0],
  { notify_friend: true, notify_like: false, notify_comment: true, notify_concert: false })
// 마이그 33: 공지 — 운영자(b)만 올리고 지운다, 로그인한 누구나 읽는다, 직접 쓰기는 막힘
await assert.rejects(as('c', `select public.admin_post_notice('t', 'b')`), /forbidden/)
await assert.rejects(as('c', `insert into public.notices (title, body) values ('t', 'b')`), /permission denied/)
const nid = (await as('b', `select public.admin_post_notice(' 점검 안내 ', '내용') as id`)).rows[0].id
assert.equal((await as('c', `select title from public.notices where id = $1`, [nid])).rows[0].title, '점검 안내')
await assert.rejects(as('c', `select public.admin_delete_notice($1)`, [nid]), /forbidden/)
await as('b', `select public.admin_delete_notice($1)`, [nid])
assert.equal((await db.query(`select count(*)::int as n from public.notices`)).rows[0].n, 0)
// 마이그 34: 노출 기간 — 지난 시각은 거절, 앞으로의 시각은 저장
await assert.rejects(as('b', `select public.admin_post_notice('t', 'b', now() - interval '1 hour')`), /notice_bad_period/)
const nid2 = (await as('b', `select public.admin_post_notice('t', 'b', now() + interval '3 days') as id`)).rows[0].id
assert.ok((await db.query(`select ends_at from public.notices where id = $1`, [nid2])).rows[0].ends_at)
// 마이그 35: 업로드 예약 — 시각 전에는 운영자만 보고, publish_due_notices 가 시각이 되면 연다
await assert.rejects(as('b', `select public.admin_post_notice('t', 'b', now() + interval '1 hour', now() + interval '2 hours')`), /notice_bad_period/)
const sid = (await as('b', `select public.admin_post_notice('예약', 'b', null, now() + interval '1 hour') as id`)).rows[0].id
assert.equal((await as('c', `select id from public.notices where id = $1`, [sid])).rows.length, 0)
assert.equal((await as('b', `select id from public.notices where id = $1`, [sid])).rows.length, 1)
await assert.rejects(as('c', `select public.publish_due_notices()`), /permission denied/)
await db.query(`select public.publish_due_notices()`)
assert.equal((await as('c', `select id from public.notices where id = $1`, [sid])).rows.length, 0) // 아직 시각 전
await db.query(`update public.notices set starts_at = now() - interval '1 minute' where id = $1`, [sid])
await db.query(`select public.publish_due_notices()`)
assert.equal((await as('c', `select id from public.notices where id = $1`, [sid])).rows.length, 1)
// 마이그 36: 관리자 id 목록 — 로그인한 누구나(비회원 c 포함) 관리자 b 만 받는다, 로그인 안 한 요청은 못 부른다
assert.deepEqual((await as('c', `select public.admin_ids() as id`)).rows.map((r) => r.id), [ids.b])
await db.exec('set role anon')
try { await assert.rejects(db.query(`select public.admin_ids()`), /permission denied/) } finally { await db.exec('reset role') }
// 마이그 37: 메시지 수정 — 본인 글만, 금칙어는 가리고 원문 기록에 수정 내용이 붙는다
const dsr = (await as('d', `select public.ensure_support_room() as r`)).rows[0].r
const em = (await as('d', `insert into public.messages (room_id, sender_id, body) values ($1, $2, '처음') returning id`, [dsr, ids.d])).rows[0].id
await assert.rejects(as('b', `select public.edit_my_message($1, '남의 글')`, [em]), /not_found/)
await assert.rejects(as('d', `select public.edit_my_message($1, '  ')`, [em]), /bad_body/)
await as('d', `select public.edit_my_message($1, '고침 씨발')`, [em])
const editedMsg = (await db.query(`select m.body, m.edited_at, o.body as orig from public.messages m join public.message_originals o on o.message_id = m.id where m.id = $1`, [em])).rows[0]
assert.ok(editedMsg.edited_at && !editedMsg.body.includes('씨발'))
assert.equal(editedMsg.orig, '처음\n[수정] 고침 씨발')
// 마이그 38: 사진 칸은 chat-media 경로 또는 KLIPY 주소(+slug)만. 다른 외부 주소는 막는다, 공용 GIF 모음은 없어졌다
const img = (path, slug) => as('d', `insert into public.messages (room_id, sender_id, kind, image_path, gif_slug) values ($1, $2, 'image', $3, $4)`, [dsr, ids.d, path, slug])
await img(`${dsr}/${ids.d}/a.jpg`, null)
await img('https://static.klipy.com/ii/abc/def/x.webp', 'cat-dance-1')
await assert.rejects(img('https://evil.example.com/x.gif', 'cat-dance-1'), /messages_image_source/)
await assert.rejects(img('https://evil.example.com/x.gif', null), /messages_image_source/)
await assert.rejects(img('https://static.klipy.com/x.webp', null), /messages_image_source/) // slug 없는 KLIPY 주소 X
await assert.rejects(img(`${dsr}/${ids.d}/a.jpg`, 'cat'), /messages_image_source/) // slug 는 KLIPY 주소에만
assert.equal((await db.query(`select to_regclass('public.gifs') as t`)).rows[0].t, null)
// 마이그 55(PR #21): 사진·GIF 메시지에 글을 실어 금칙어 필터를 건너뛰지 못한다
await assert.rejects(as('d', `insert into public.messages (room_id, sender_id, kind, image_path, body) values ($1, $2, 'image', 'x', '씨발')`, [dsr, ids.d]), /messages_image_no_body/)
// 마이그 55(PR #21): 운영자가 신고 처리로 가린 메시지는 보낸 사람이 고치지 못한다 (사진 메시지도)
for (const ins of [
  [`insert into public.messages (room_id, sender_id, body) values ($1, $2, '신고될 글') returning id`, [dsr, ids.d]],
  [`insert into public.messages (room_id, sender_id, kind, image_path) values ($1, $2, 'image', $3) returning id`, [dsr, ids.d, `${dsr}/${ids.d}/bad.jpg`]],
]) {
  const hm = (await as('d', ...ins)).rows[0].id
  const hr = (await db.query(`insert into public.reports (reporter, target_user, message_id, reason) values ($1, $2, $3, 'scam') returning id`, [ids.b, ids.d, hm])).rows[0].id
  await as('b', `select public.admin_resolve_report($1, 'resolved', true)`, [hr])
  const hidden = (await db.query(`select m.kind, m.body, m.image_path, m.moderated_at, o.body as orig from public.messages m left join public.message_originals o on o.message_id = m.id where m.id = $1`, [hm])).rows[0]
  assert.ok(hidden.moderated_at && hidden.kind === 'text' && hidden.image_path === null)
  assert.ok(hidden.orig) // 가리기 전 원문(사진은 경로)이 남는다
  await assert.rejects(as('d', `select public.edit_my_message($1, 'https://scam.example')`, [hm]), /not_found/)
  assert.equal((await db.query(`select body from public.messages where id = $1`, [hm])).rows[0].body, '운영정책에 따라 가려진 메시지예요.')
}
// 마이그 39: 모든 FK 는 그 첫 컬럼으로 시작하는 (부분 인덱스 아닌) 인덱스가 있어야 한다 — 부모 삭제 때 자식 표 전체 스캔 방지
const fkNoIdx = (await db.query(`select c.conrelid::regclass || '.' || a.attname as col from pg_constraint c
  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
  where c.contype = 'f' and c.connamespace = 'public'::regnamespace
    and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1] and i.indpred is null)`)).rows.map((r) => r.col)
assert.deepEqual(fkNoIdx, [], `FK 인덱스 없음: ${fkNoIdx.join(', ')}`)
// 마이그 40: 예매 링크 클릭 — 공연에 있는 링크만, 같은 사람·링크 10분 1회, 집계는 운영자만, 표 직접 접근 없음
await db.query(`insert into public.ticket_links (concert_id, vendor, url) values ($1, '예스24', 'https://ticket.yes24.com/x')`, [con])
for (const k of ['d', 'd', 'c']) await as(k, `select public.log_ticket_click($1, 'https://ticket.yes24.com/x')`, [con])
await as('d', `select public.log_ticket_click($1, 'https://evil.example.com')`, [con]) // 없는 링크는 무시
const clk = (await as('b', `select * from public.admin_ticket_clicks(30)`)).rows
assert.deepEqual(clk.map((r) => [r.vendor, Number(r.clicks), Number(r.users)]), [['예스24', 2, 2]])
await assert.rejects(as('d', `select * from public.admin_ticket_clicks(30)`), /forbidden/)
await assert.rejects(as('d', `select * from public.ticket_link_clicks`), /permission denied/)
await db.exec('set role anon')
try { await assert.rejects(db.query(`select public.log_ticket_click($1, 'https://ticket.yes24.com/x')`, [con]), /permission denied/) } finally { await db.exec('reset role') }

// ── 마이그 42: 내 문의 내역 — 본인 문의만, 답변까지 보인다 ──
const myInq = await db.query(`insert into public.inquiries (user_id, category, body) values ($1, 'bug', '문의 하나') returning id`, [ids.d])
await db.query(`insert into public.inquiries (user_id, category, body, status, answer, answered_at) values ($1, 'etc', '문의 둘', 'answered', '답변이에요', now())`, [ids.d])
const dInq = (await as('d', `select * from public.my_inquiries()`)).rows
assert.deepEqual(dInq.map((r) => [r.body, r.status, r.answer]).sort(), [['문의 둘', 'answered', '답변이에요'], ['문의 하나', 'open', null]])
assert.ok(!(await as('c', `select * from public.my_inquiries()`)).rows.some((r) => r.id === myInq.rows[0].id)) // 남의 문의는 안 보인다
await db.exec('set role anon')
try { await assert.rejects(db.query(`select * from public.my_inquiries()`), /permission denied/) } finally { await db.exec('reset role') }

// ── 마이그 43: 멤버십 — 한도(무료 5 / 구독 20), 담은 순서 유지, 구독 끝나도 지우지 않음 ──
const many = (await db.query(`insert into public.artists (name) select 'M' || g from generate_series(1, 22) g order by g returning id`)).rows.map((r) => r.id)
const myArtists = async () => (await as('d', `select artist_id from public.user_artists where user_id = $1 order by created_at`, [ids.d])).rows.map((r) => r.artist_id)
const myTier = async () => (await as('d', `select * from public.my_membership()`)).rows[0]
await as('d', `select public.set_my_artists($1)`, [[]])
await assert.rejects(as('d', `select public.set_my_artists($1)`, [many.slice(0, 6)]), /limit_reached/)
await as('d', `select public.set_my_artists($1)`, [many.slice(0, 5)])
assert.deepEqual(await myArtists(), many.slice(0, 5)) // 고른 순서대로
await as('d', `select public.set_my_artists($1)`, [[many[5], ...many.slice(1, 5)]]) // 첫 번째를 빼고 새로 하나 → 새 것이 맨 뒤
assert.deepEqual(await myArtists(), [...many.slice(1, 5), many[5]])
assert.deepEqual([(await myTier()).tier, (await myTier()).max_artists, (await myTier()).months], ['free', 5, null])
await assert.rejects(as('d', `select public.admin_set_membership($1, 'subscribe', 1)`, [ids.d]), /forbidden/)
await assert.rejects(as('b', `select public.admin_set_membership($1, 'subscribe', 1)`, [ids.c]), /not_found/) // 비회원에게는 못 준다
await assert.rejects(as('b', `select public.admin_set_membership($1, 'supporter')`, [ids.d]), /bad_request/) // 단건 후원은 없앴다
assert.equal((await as('c', `select public.member_badge($1) as m`, [ids.d])).rows[0].m, null)
// 월 구독: 아티스트·장르 20, 첫 달(0개월) 뱃지부터 남에게도 보인다
await as('b', `select public.admin_set_membership($1, 'subscribe', 1)`, [ids.d])
await as('d', `select public.set_my_artists($1)`, [many.slice(0, 20)])
await as('d', `select public.set_my_genres($1)`, [[1, 2, 3, 4, 5, 6]])
assert.deepEqual([(await myTier()).tier, (await myTier()).max_genres, (await myTier()).months], ['subscriber', 20, 0]) // 첫 달은 0개월
assert.equal((await as('c', `select public.member_badge($1) as m`, [ids.d])).rows[0].m, 0)
await db.query(`update public.memberships set sub_started_at = now() - interval '3 months' + interval '1 hour' where user_id = $1`, [ids.d])
assert.equal((await myTier()).months, 2) // 석 달을 한 시간 남기면 아직 2개월
await db.query(`update public.memberships set sub_started_at = now() - interval '3 months' where user_id = $1`, [ids.d])
assert.equal((await myTier()).months, 3) // 석 달 채우면 3개월
await as('b', `select public.admin_set_membership($1, 'subscribe', 1)`, [ids.d]) // 구독 중 연장은 시작일을 유지
assert.equal((await myTier()).months, 3)
// 해지 예약: 자동 갱신만 끄고 만료일까지는 그대로 구독 중. 다시 켜면 해지 취소. 구독 중이 아니면 거절
assert.equal((await myTier()).auto_renew, true)
await as('d', `select public.set_my_auto_renew(false)`)
assert.deepEqual([(await myTier()).tier, (await myTier()).auto_renew, (await myTier()).months], ['subscriber', false, 3])
await as('d', `select public.set_my_auto_renew(true)`)
assert.equal((await myTier()).auto_renew, true)
await assert.rejects(as('c', `select public.set_my_auto_renew(false)`), /not_subscribed/)
await db.exec('set role anon')
await assert.rejects(db.query(`select public.set_my_auto_renew(false)`), /permission denied/)
await db.exec('reset role')
await as('d', `select public.set_my_auto_renew(false)`) // 해지 예약한 채로 끝나고 다시 구독하면 자동 갱신부터
// 구독이 끝나면: 담아 둔 20개는 그대로, 더 담기는 막히고, 빼기는 된다. 다시 구독하면 0개월부터 새로 센다
await as('b', `select public.admin_set_membership($1, 'end_sub')`, [ids.d])
assert.equal((await myArtists()).length, 20)
assert.deepEqual([(await myTier()).tier, (await myTier()).max_artists], ['free', 5])
await assert.rejects(as('d', `select public.set_my_artists($1)`, [[...many.slice(0, 20), many[20]]]), /limit_reached/)
await as('d', `select public.set_my_artists($1)`, [many.slice(1, 20)])
assert.equal((await myArtists()).length, 19)
assert.equal((await as('c', `select public.member_badge($1) as m`, [ids.d])).rows[0].m, null)
await as('b', `select public.admin_set_membership($1, 'subscribe', 1)`, [ids.d])
assert.deepEqual([(await myTier()).months, (await myTier()).auto_renew], [0, true])
await assert.rejects(as('d', `select * from public.memberships`), /permission denied/)
await assert.rejects(as('d', `select * from public.admin_membership($1)`, [ids.d]), /forbidden/)
assert.equal((await as('b', `select * from public.admin_membership($1)`, [ids.d])).rows[0].months, 0)
await db.exec('set role anon')
try { await assert.rejects(db.query(`select * from public.my_membership()`), /permission denied/) } finally { await db.exec('reset role') }
await as('b', `select public.admin_set_membership($1, 'clear')`, [ids.d])
assert.equal((await myTier()).tier, 'free')

// ── 마이그 44: 웹 PG 정기결제 — 앱은 결제 표·함수에 손대지 못하고, 금액·기간은 서버가 정한다 ──
await db.exec('grant usage on schema public to service_role')
const svc = async (sql, params = []) => {
  await db.exec('reset role; set role service_role;')
  try { return await db.query(sql, params) } finally { await db.exec('reset role') }
}
const sub = async (id) => (await db.query(`select * from public.subscriptions where id = $1`, [id])).rows[0]
const PAY_TABLES = ['membership_products', 'billing_customers', 'subscriptions', 'pg_billing', 'pg_charges', 'payment_events', 'checkout_intents']
for (const t of PAY_TABLES) {
  await assert.rejects(as('d', `select * from public.${t}`), /permission denied/, t)
  await assert.rejects(as('d', `insert into public.${t} default values`), /permission denied/, t)
}
for (const f of [`pg_checkout($1)`, `pg_begin($1, gen_random_uuid())`, `refresh_membership($1)`, `membership_started($1, now())`]) {
  await assert.rejects(as('d', `select * from public.${f}`, [ids.d]), /permission denied/, f)
}
await assert.rejects(as('d', `select * from public.pg_charge_result('x', true, 1, now(), null)`), /permission denied/)
await assert.rejects(as('d', `select * from public.pg_due(10)`), /permission denied/)
await db.exec('set role anon')
try { await assert.rejects(db.query(`select * from public.membership_offer()`), /permission denied/) } finally { await db.exec('reset role') }
// 판매 전(active=false)에는 결제 준비가 막힌다. 비회원(게스트)도 막힌다
await assert.rejects(svc(`select * from public.pg_checkout($1)`, [ids.d]), /not_ready/)
await db.query(`update public.membership_products set active = true, first_price_krw = 990 where id = 'monthly'`)
await assert.rejects(svc(`select * from public.pg_checkout($1)`, [ids.c]), /members_only/)
assert.deepEqual((await as('d', `select * from public.membership_offer()`)).rows[0], { price_krw: 4900, first_price_krw: 990, available: true })
const checkout = async (k) => (await svc(`select * from public.pg_checkout($1)`, [ids[k]])).rows[0]
const begin = async (k, issue) => (await svc(`select * from public.pg_begin($1, $2)`, [ids[k], issue])).rows[0]
const result = async (pid, ok, krw, at = 'now()', reason = null) =>
  (await svc(`select public.pg_charge_result($1, $2, $3, ${at}, $4) as r`, [pid, ok, krw, reason])).rows[0].r
// 금액이 다르면 반영하지 않는다 (구독은 시작되지 않음)
let co = await checkout('d')
assert.deepEqual([co.amount_krw, co.promo], [990, true]) // 처음이면 첫 달 할인가
await assert.rejects(svc(`select * from public.pg_begin($1, $2)`, [ids.b, co.issue_id]), /checkout_expired/) // 남의 결제 준비 번호
let b1 = await begin('d', co.issue_id)
await assert.rejects(svc(`select * from public.pg_begin($1, $2)`, [ids.d, co.issue_id]), /checkout_expired/) // 1회용
await assert.rejects(checkout('d'), /already_subscribed/) // 진행 중인 결제가 있으면 또 못 시작
assert.equal(b1.payment_id, `mbr_${b1.subscription_id}_0_0`)
assert.equal(await result(b1.payment_id, true, 100), 'amount_mismatch')
assert.equal((await sub(b1.subscription_id)).state, 'ended')
assert.equal((await myTier()).tier, 'free')
// 정상 결제: 첫 달 할인 그대로(아직 한 번도 시작 안 됨), 같은 결과가 두 번 와도 한 번만
co = await checkout('d')
assert.equal(co.amount_krw, 990)
const b2 = await begin('d', co.issue_id)
await svc(`select public.pg_save_billing($1, 'v1:x:y', '카카오페이', 'production')`, [b2.subscription_id])
assert.equal(await result(b2.payment_id, true, 990), 'applied')
assert.equal(await result(b2.payment_id, false, null), 'ignored')
let t = await myTier()
assert.deepEqual([t.tier, t.months, t.platform, t.method_label, t.next_amount_krw, t.past_due], ['subscriber', 0, 'pg', '카카오페이', 4900, false])
const s2 = await sub(b2.subscription_id)
assert.equal(new Date(t.next_charge_at).getTime(), new Date(s2.period_end).getTime())
assert.equal((await as('d', `select * from public.membership_offer()`)).rows[0].first_price_krw, null) // 할인은 처음 한 번
await assert.rejects(checkout('d'), /already_subscribed/)
await assert.rejects(db.query(`insert into public.subscriptions (user_id, product_id, state) values ($1, 'monthly', 'active')`, [ids.d]), /subscriptions_one_live/) // 한 사람에 살아 있는 구독 하나
await assert.rejects(as('b', `select public.admin_set_membership($1, 'end_sub')`, [ids.d]), /has_paid_subscription/) // 실제 결제는 운영자도 못 고친다
// 갱신: 결제일이 되면 청구 행을 한 번만 만든다 (겹쳐 돌아도 같은 번호)
await db.query(`update public.subscriptions set period_end = now() - interval '1 minute' where id = $1`, [s2.id])
let due = (await svc(`select * from public.pg_due(10)`)).rows
assert.deepEqual(due.map((r) => [r.payment_id, r.amount_krw, r.billing_key_enc]), [[`mbr_${s2.id}_1_0`, 4900, 'v1:x:y']])
assert.equal((await svc(`select * from public.pg_due(10)`)).rows.length, 0)
// 실패 → 유예(혜택 유지) + 다음 날 재시도
assert.equal(await result(due[0].payment_id, false, null, 'now()', 'card_declined'), 'retry')
let s = await sub(s2.id)
assert.deepEqual([s.state, s.retries], ['past_due', 1])
assert.equal(new Date(s.retry_at).getTime() - new Date(s.period_end).getTime(), 86400000)
t = await myTier()
assert.deepEqual([t.tier, t.past_due], ['subscriber', true])
await assert.rejects(as('d', `select public.set_my_auto_renew(true)`), /payment_retry/)
assert.equal((await svc(`select * from public.pg_due(10)`)).rows.length, 0) // 재시도 시각 전
await db.query(`update public.subscriptions set retry_at = now() - interval '1 minute' where id = $1`, [s2.id])
due = (await svc(`select * from public.pg_due(10)`)).rows
assert.equal(due[0].payment_id, `mbr_${s2.id}_1_1`)
assert.equal(await result(due[0].payment_id, true, 4900), 'applied') // 유예 안에 결제 → 결제일 그대로
s = await sub(s2.id)
assert.deepEqual([s.state, s.period_n, s.retries], ['active', 1, 0])
assert.equal(new Date(s.period_end).getTime(), new Date((await db.query(`select anchor_at + interval '2 months' as x from public.subscriptions where id = $1`, [s2.id])).rows[0].x).getTime())
// 유예가 지나 혜택이 끊긴 뒤 늦게 결제(14일 안) → 결제한 날이 새 결제일, 연속 구독(시작일)은 유지
const started = (await myTier()).sub_started_at
await db.query(`update public.subscriptions set state = 'past_due', period_end = now() - interval '5 days', retry_at = now() - interval '1 minute' where id = $1`, [s2.id])
await db.query(`select public.refresh_membership($1)`, [ids.d])
assert.equal((await myTier()).tier, 'free')
due = (await svc(`select * from public.pg_due(10)`)).rows
assert.equal(await result(due[0].payment_id, true, 4900), 'applied')
s = await sub(s2.id)
assert.ok(Math.abs(new Date(s.anchor_at).getTime() - Date.now()) < 60000)
t = await myTier()
assert.deepEqual([t.tier, new Date(t.sub_started_at).getTime()], ['subscriber', new Date(started).getTime()])
// 해지 예약: 결제일까지 이용, 다음 결제 없음. 결제일이 지나면 정리 cron 이 끝낸다
await as('d', `select public.set_my_auto_renew(false)`)
t = await myTier()
assert.deepEqual([t.auto_renew, t.next_charge_at, new Date(t.sub_until).getTime()], [false, null, new Date(s.period_end).getTime()])
await db.query(`update public.subscriptions set period_end = now() - interval '1 minute' where id = $1`, [s2.id])
assert.equal((await svc(`select * from public.pg_due(10)`)).rows.length, 0) // 해지 예약이면 청구 안 함
await svc(`select * from public.pg_sweep()`)
assert.equal((await sub(s2.id)).state, 'ended')
assert.equal((await myTier()).tier, 'free')
assert.equal((await db.query(`select count(*)::int as n from public.pg_billing where subscription_id = $1`, [s2.id])).rows[0].n, 0) // 끝나면 빌링키 삭제
// 14일 넘게 쉬고 다시 시작 → 정가, 개월 수는 0부터
await db.query(`update public.memberships set sub_until = now() - interval '20 days' where user_id = $1`, [ids.d])
co = await checkout('d')
assert.deepEqual([co.amount_krw, co.promo], [4900, false])
const b3 = await begin('d', co.issue_id)
await svc(`select public.pg_save_billing($1, 'v1:a:b', '신한카드 ****1234', 'production')`, [b3.subscription_id])
assert.equal(await result(b3.payment_id, true, 4900), 'applied')
t = await myTier()
assert.ok(Math.abs(new Date(t.sub_started_at).getTime() - Date.now()) < 60000)
assert.equal(t.months, 0)
// 운영자 화면: 결제 구독·환불 가능 금액. 후원 판정 함수는 앱이 직접 못 부른다
const am = (await as('b', `select * from public.admin_membership($1)`, [ids.d])).rows[0]
assert.deepEqual([Number(am.subscription_id), am.sub_state, am.refundable_krw, am.method_label, am.within_7days], [Number(b3.subscription_id), 'active', 4900, '신한카드 ****1234', true])
await assert.rejects(as('d', `select public.is_subscriber($1)`, [ids.d]), /permission denied/)
// 환불(지금 기간 결제 취소) → 바로 끝
const q = (await svc(`select * from public.pg_refund_quote($1)`, [b3.subscription_id])).rows[0]
assert.deepEqual([q.payment_id, q.refundable_krw, q.within_7days], [b3.payment_id, 4900, true])
assert.equal((await svc(`select public.pg_charge_canceled($1, 4900) as r`, [b3.payment_id])).rows[0].r, 'applied')
assert.equal((await sub(b3.subscription_id)).state, 'revoked')
assert.equal((await myTier()).tier, 'free')
// 결제 실패가 14일을 넘기면 끝
co = await checkout('d')
const b4 = await begin('d', co.issue_id)
await svc(`select public.pg_save_billing($1, 'v1:c:d', '토스페이', 'production')`, [b4.subscription_id])
await result(b4.payment_id, true, 4900)
await db.query(`update public.subscriptions set state = 'past_due', period_end = now() - interval '15 days', retry_at = null where id = $1`, [b4.subscription_id])
await svc(`select * from public.pg_sweep()`)
assert.equal((await sub(b4.subscription_id)).state, 'ended')
// 첫 결제 실패면 구독은 시작되지 않는다
co = await checkout('d')
const b5 = await begin('d', co.issue_id)
assert.equal(await result(b5.payment_id, false, null, 'now()', 'user_canceled'), 'first_failed')
assert.equal((await sub(b5.subscription_id)).state, 'ended')
// 감사 기록: 고치기·지우기 불가, 같은 알림 두 번이면 두 번째는 false
assert.equal((await svc(`select public.pg_log('pg_webhook', 'wh_1', null, 'Transaction.Paid', 'applied', 'h') as r`)).rows[0].r, true)
assert.equal((await svc(`select public.pg_log('pg_webhook', 'wh_1', null, 'Transaction.Paid', 'applied', 'h') as r`)).rows[0].r, false)
await assert.rejects(db.query(`update public.payment_events set result = 'x'`), /append_only/)
await assert.rejects(db.query(`delete from public.payment_events`), /append_only/)
// 탈퇴: 결제 기록은 남고(user_id 만 끊김) 구독은 끝, 빌링키는 삭제
ids.e = (await db.query(`insert into auth.users (email) values ('e@x.com') returning id`)).rows[0].id
await db.query(`update public.profiles set is_guest = false where id = $1`, [ids.e])
co = await checkout('e')
const b6 = await begin('e', co.issue_id)
await svc(`select public.pg_save_billing($1, 'v1:e:f', '네이버페이', 'production')`, [b6.subscription_id])
await result(b6.payment_id, true, 990)
await db.query(`delete from auth.users where id = $1`, [ids.e])
s = await sub(b6.subscription_id)
assert.deepEqual([s.user_id, s.state], [null, 'ended'])
assert.equal((await db.query(`select count(*)::int as n from public.pg_billing where subscription_id = $1`, [b6.subscription_id])).rows[0].n, 0)
assert.equal((await db.query(`select status from public.pg_charges where payment_id = $1`, [b6.payment_id])).rows[0].status, 'paid')
// 지역: 취향이 같으면 내 지역에 가까운 사람이 먼저. 없는 지역 이름은 못 넣는다
for (const k of ['h', 'i', 'j']) {
  ids[k] = (await db.query(`insert into auth.users (email) values ($1) returning id`, [`${k}@x.com`])).rows[0].id
  await db.query(`update public.profiles set is_guest = false where id = $1`, [ids[k]])
  await as(k, `insert into public.user_artists (user_id, artist_id) values ($1, $2)`, [ids[k], art.rows[1].id])
  await as(k, `update public.profiles set profile_setup_done = true, region = $2 where id = $1`, [ids[k], { h: '서울', i: '부산', j: '경기' }[k]])
  await as(k, `select public.agree_community('v1')`)
}
await assert.rejects(as('h', `update public.profiles set region = '화성' where id = $1`, [ids.h]))
const near = (await as('h', `select id, region from public.recommend_friends(10)`)).rows
assert.deepEqual(near.slice(0, 2).map((r) => r.id), [ids.j, ids.i])
assert.equal(near[0].region, '경기')
assert.equal((await as('h', `select region from public.profile_card($1)`, [ids.j])).rows[0].region, '경기')
// 지역 비공개: 남에게 지역이 안 보이고 '가까운 사람 먼저'에서도 빠진다 (본인은 보인다)
await as('j', `update public.profiles set region_public = false where id = $1`, [ids.j])
assert.equal((await as('h', `select region from public.profile_card($1)`, [ids.j])).rows[0].region, null)
assert.equal((await as('j', `select region from public.profile_card($1)`, [ids.j])).rows[0].region, '경기')
const near2 = (await as('h', `select id, region, score from public.recommend_friends(10)`)).rows
const j2 = near2.find((r) => r.id === ids.j)
assert.equal(j2.region, null)
assert.equal(j2.score, near2.find((r) => r.id === ids.i).score) // 취향이 같고 가까움 0 (부산은 300km 밖) → 같은 점수
// 덕질 사진: 구독자만, 본인 폴더만, 미래 날짜 안 됨, 하루 10장, 남은 못 본다
const ins = (k, day, path) => as(k, `insert into public.daily_photos (day, path) values ((now() at time zone 'Asia/Seoul')::date + $1::int, $2)`, [day, path])
await assert.rejects(ins('h', 0, `${ids.h}/a.jpg`))
await db.query(`insert into public.memberships (user_id, sub_until) values ($1, now() + interval '30 days') on conflict (user_id) do update set sub_until = excluded.sub_until`, [ids.h])
await assert.rejects(ins('h', 0, `${ids.i}/a.jpg`))
await assert.rejects(ins('h', 2, `${ids.h}/f.jpg`))
for (let n = 0; n < 10; n++) await ins('h', 0, `${ids.h}/${n}.jpg`)
await assert.rejects(ins('h', 0, `${ids.h}/x.jpg`))
assert.equal((await as('h', `select count(*)::int as n from public.daily_photos`)).rows[0].n, 10)
assert.equal((await as('i', `select count(*)::int as n from public.daily_photos`)).rows[0].n, 0)
// ── 마이그 47: 이미 닫은 청구·끝난 구독에 결제가 들어오면 late_paid (서버 함수가 그 결제를 취소), 취소 반영이 쓰는 구독을 끊지 않는다 ──
for (const k of ['p1', 'p2']) ids[k] = (await db.query(`insert into auth.users (email) values ($1) returning id`, [`${k}@x.com`])).rows[0].id
const chargeOf = async (pid) => (await db.query(`select status, fail_reason from public.pg_charges where payment_id = $1`, [pid])).rows[0]
const dueOf = async (sid) => (await svc(`select * from public.pg_due(50)`)).rows.find((r) => r.subscription_id === sid)
// 첫 청구가 '결제 없음'으로 실패 처리된 뒤 PAID 로 확인됨
let cp = await checkout('p1')
const lp = await begin('p1', cp.issue_id)
assert.equal(await result(lp.payment_id, false, null, 'now()', 'not_created'), 'first_failed')
assert.equal(await result(lp.payment_id, true, cp.amount_krw), 'late_paid')
assert.equal((await chargeOf(lp.payment_id)).status, 'failed')
assert.equal((await db.query(`select count(*)::int n from public.payment_events where kind = $1`, [`late_paid:${lp.payment_id}`])).rows[0].n, 1)
// 갱신 0번째 시도는 실패 처리, 1번째 시도로 결제됨 → 0번째가 뒤늦게 결제돼 취소돼도 구독은 그대로
cp = await checkout('p2')
const q2 = await begin('p2', cp.issue_id)
await svc(`select public.pg_save_billing($1, 'v1:x:y', '카카오페이', 'production')`, [q2.subscription_id])
assert.equal(await result(q2.payment_id, true, cp.amount_krw), 'applied')
await db.query(`update public.subscriptions set period_end = now() - interval '1 hour' where id = $1`, [q2.subscription_id])
const rr0 = await dueOf(q2.subscription_id)
assert.equal(await result(rr0.payment_id, false, null, 'now()', 'not_created'), 'retry')
await db.query(`update public.subscriptions set retry_at = now() - interval '1 minute' where id = $1`, [q2.subscription_id])
const rr1 = await dueOf(q2.subscription_id)
assert.equal(await result(rr1.payment_id, true, rr1.amount_krw), 'applied')
assert.equal(await result(rr0.payment_id, true, rr0.amount_krw), 'late_paid')
assert.equal((await svc(`select public.pg_charge_canceled($1, $2) as r`, [rr0.payment_id, rr0.amount_krw])).rows[0].r, 'applied')
assert.equal((await sub(q2.subscription_id)).state, 'active')
// 재시도 청구가 진행 중일 때 해지 → 그 결제가 성공해도 반영하지 않고 late_paid
await db.query(`update public.subscriptions set period_end = now() - interval '1 hour' where id = $1`, [q2.subscription_id])
const rr2 = await dueOf(q2.subscription_id)
assert.equal(await result(rr2.payment_id, false, null, 'now()', 'card_declined'), 'retry')
await db.query(`update public.subscriptions set retry_at = now() - interval '1 minute' where id = $1`, [q2.subscription_id])
const rr3 = await dueOf(q2.subscription_id)
await as('p2', `select public.set_my_auto_renew(false)`)
assert.equal((await sub(q2.subscription_id)).state, 'ended')
assert.equal(await result(rr3.payment_id, true, rr3.amount_krw), 'late_paid')
assert.deepEqual(await chargeOf(rr3.payment_id), { status: 'failed', fail_reason: 'late_paid' })
// 운영자 환불(원래 paid 청구)은 지금처럼 구독을 끝낸다는 기존 검사는 위(마이그 44)에 있다

// ── 마이그 48: 닉네임은 대소문자·공백·_·.·- 차이를 같은 닉네임으로 본다 ──
await as('p1', `update public.profiles set nickname = 'Duck Fan' where id = $1`, [ids.p1])
for (const n of ['duck_fan', 'DUCK.FAN', 'duckfan', 'duck-fan']) {
  await assert.rejects(as('p2', `update public.profiles set nickname = $2 where id = $1`, [ids.p2, n]), /profiles_nickname_key/, n)
}
await as('p1', `update public.profiles set nickname = 'duck_fan' where id = $1`, [ids.p1]) // 내 닉네임 표기만 바꾸기는 된다
for (const n of [' 덕친', '덕친 ', '덕  친', '__.']) {
  await assert.rejects(as('p2', `update public.profiles set nickname = $2 where id = $1`, [ids.p2, n]), /profiles_nickname_shape/, n)
}
const avail = async (k, n) => (await as(k, `select public.nickname_available($1) as ok`, [n])).rows[0].ok
assert.equal(await avail('p2', 'Duck.Fan'), false)
assert.equal(await avail('p1', 'DuckFan'), true) // 내 것과 같은 건 괜찮다
assert.equal(await avail('p2', '덕친소새이름'), true)
await db.exec('set role anon')
try { await assert.rejects(db.query(`select public.nickname_available('x')`), /permission denied/) } finally { await db.exec('reset role') }

// ── 마이그 49: insert 는 앱이 보내는 열만. 서버 값(시각·카운트·상태·답변)은 권한에서 막힌다 (RLS 보다 먼저) ──
// 정상 경로(앱과 같은 열)는 위 테스트들이 이미 지난다. 동의 기록만 여기서 따로 확인
await as('p1', `insert into public.consents (user_id, item, version, agreed) values ($1, 'push', 'v1', true)`, [ids.p1])
for (const [sql, params] of [
  [`insert into public.posts (author_id, title, body, like_count) values ($1, 't', 'b', 999999)`, [ids.p1]],
  [`insert into public.posts (author_id, title, body, created_at) values ($1, 't', 'b', '2099-01-01')`, [ids.p1]],
  [`insert into public.comments (post_id, author_id, body, created_at) values ($2, $1, 'c', '2099-01-01')`, [ids.p1, pid]],
  [`insert into public.messages (room_id, sender_id, body, created_at) values ($2, $1, 'x', '2099-01-01')`, [ids.p1, sr]],
  [`insert into public.messages (room_id, sender_id, body, deleted_at) values ($2, $1, 'x', now())`, [ids.p1, sr]],
  [`insert into public.inquiries (user_id, category, body, status, answer) values ($1, 'etc', 'x', 'answered', '가짜 답변')`, [ids.p1]],
  [`insert into public.reports (reporter, target_user, reason, status) values ($1, $1, 'spam', 'resolved')`, [ids.p1]],
  [`insert into public.consents (user_id, item, version, agreed, created_at) values ($1, 'push', 'v1', true, '2020-01-01')`, [ids.p1]],
  [`insert into public.favorites (user_id, concert_id, created_at) values ($1, $2, '2099-01-01')`, [ids.p1, cUp]],
]) await assert.rejects(as('p1', sql, params), /permission denied/, sql)

// ── 마이그 50: 조용한 거절. 보낸 사람(p1)은 거절을 알 수 없고, 받은 사람(p2) 목록에서는 빠진다 ──
{
  const mine = async (k) => (await as(k, `select from_user, to_user, status from public.my_requests()`)).rows
  const rid = (await as('p1', `select public.send_friend_request($1) as id`, [ids.p2])).rows[0].id
  assert.equal((await mine('p2')).length, 1)
  await as('p2', `select public.respond_friend_request($1, false)`, [rid])
  assert.equal((await as('p1', `select * from public.friend_requests where id = $1`, [rid])).rows.length, 0) // 직접 읽기·Realtime 으로 못 본다
  assert.deepEqual(await mine('p1'), [{ from_user: ids.p1, to_user: ids.p2, status: 'pending' }]) // 만료 전까지 대기 중으로 보인다
  assert.equal((await mine('p2')).length, 0)
  assert.equal((await as('p2', `select status from public.friend_requests where id = $1`, [rid])).rows[0].status, 'declined')
  await assert.rejects(as('p1', `select public.send_friend_request($1)`, [ids.p2]), /duplicate/) // 다시 보내기로도 알 수 없다
  await db.query(`update public.friend_requests set expires_at = now() - interval '1 minute' where id = $1`, [rid])
  assert.equal((await mine('p1')).length, 0) // 만료되면 사라진다
  // 거절된 요청 취소도 대기 중 요청처럼 된다
  await db.query(`update public.friend_requests set expires_at = now() + interval '1 day' where id = $1`, [rid])
  await as('p1', `select public.cancel_friend_request($1)`, [ids.p2])
  assert.equal((await mine('p1')).length, 0)
  await db.exec('set role anon')
  try { await assert.rejects(db.query(`select * from public.my_requests()`), /permission denied/) } finally { await db.exec('reset role') }
}
// ── 마이그 51: 현재 비밀번호 확인은 서버 함수(service_role)만 ──
{
  await db.query(`update auth.users set encrypted_password = extensions.crypt('pw1234ab', 'salt') where id = $1`, [ids.p1])
  const chk = async (uid, pw) => (await db.query(`select public.check_password($1, $2) as ok`, [uid, pw])).rows[0].ok
  assert.equal(await chk(ids.p1, 'pw1234ab'), true)
  assert.equal(await chk(ids.p1, 'wrong999'), false)
  assert.equal(await chk(ids.p2, 'pw1234ab'), false) // 비밀번호 없는 계정
  await assert.rejects(as('p1', `select public.check_password($1, 'pw1234ab')`, [ids.p1]), /permission denied/)
}
// ── 마이그 52: 소셜 로그인 교환 코드 — 맞는 challenge 로 한 번만, 두 번째·틀린 값은 'reused'(세션 폐기 신호) ──
{
  const put = (code, exp = "now() + interval '2 minutes'") =>
    db.query(`insert into public.social_handoff (code_hash, challenge, user_id, token_hash, expires_at) values ($1, 'cc', $2, 'tok', ${exp})`, [code, ids.p1])
  const take = async (code, cc) => (await db.query(`select * from public.take_social_handoff($1, $2)`, [code, cc])).rows[0]
  await put('h1')
  assert.deepEqual(await take('h1', 'cc'), { result: 'ok', user_id: ids.p1, token_hash: 'tok' })
  assert.deepEqual(await take('h1', 'cc'), { result: 'reused', user_id: ids.p1, token_hash: null }) // 두 번째 사용
  await put('h2')
  assert.equal((await take('h2', 'other')).result, 'reused') // 다른 기기의 verifier
  assert.equal((await take('h2', 'cc')).result, 'reused')    // 그 뒤로는 맞는 값이어도 못 쓴다
  await put('h3', "now() - interval '1 second'")
  assert.equal((await take('h3', 'cc')).result, 'expired')
  assert.equal((await take('nope', 'cc')).result, 'expired')
  assert.equal((await db.query(`select count(*)::int as n from public.social_handoff where token_hash is not null and used_at is not null`)).rows[0].n, 0) // 꺼낸 토큰은 지운다
  await assert.rejects(as('p1', `select * from public.take_social_handoff('h1', 'cc')`), /permission denied/)
  await assert.rejects(as('p1', `select * from public.social_handoff`), /permission denied/)
}
// ── 마이그 53: 횟수 제한은 세기·기록이 한 번에. 넘으면 null(기록 안 함), 메일처럼 창이 둘인 규칙도 ──
{
  const take = async (rules) => (await db.query(`select public.take_attempts($1) as ids`, [JSON.stringify(rules)])).rows[0].ids
  const r = [{ key: 'id:race', max: 2, sec: 600 }, { key: 'ip:race', max: 10, sec: 600 }]
  const first = await take(r)
  assert.equal(first.length, 2) // 키마다 한 줄
  assert.ok(await take(r))
  assert.equal(await take(r), null) // 세 번째는 막힘
  assert.equal((await db.query(`select count(*)::int as n from public.login_attempts where key = 'id:race'`)).rows[0].n, 2) // 막힌 요청은 기록하지 않는다
  await db.query(`delete from public.login_attempts where id = any($1)`, [first]) // 성공하면 자리를 돌려준다(실패만 센다)
  assert.ok(await take(r))
  const mail = [{ key: 'mail:x', max: 3, sec: 3600 }, { key: 'mail:x', max: 5, sec: 86400 }]
  await db.query(`insert into public.login_attempts (key, at) values ('mail:x', now() - interval '2 hours'), ('mail:x', now() - interval '3 hours'), ('mail:x', now() - interval '4 hours'), ('mail:x', now() - interval '5 hours')`)
  assert.equal((await take(mail)).length, 1) // 같은 키 두 규칙이어도 한 줄
  assert.equal(await take(mail), null)        // 하루 5회
  await assert.rejects(as('b', `select public.take_attempts('[]')`), /permission denied/)
  // 코드 입력: 비교 전에 시도를 쓰고, 5번이 지나면 맞는 코드도 못 쓴다
  await db.query(`insert into public.email_codes (email_hmac, code_hmac, expires_at) values ('ek', 'ch', now() + interval '5 minutes')`)
  for (let i = 0; i < 5; i++) assert.equal((await db.query(`select public.use_code_try('ek', 5) as c`)).rows[0].c, 'ch')
  assert.equal((await db.query(`select public.use_code_try('ek', 5) as c`)).rows[0].c, null)
  await db.query(`insert into public.email_codes (email_hmac, code_hmac, expires_at) values ('ek2', 'ch', now() - interval '1 second')`)
  assert.equal((await db.query(`select public.use_code_try('ek2', 5) as c`)).rows[0].c, null) // 만료
  await assert.rejects(as('b', `select public.use_code_try('ek', 5)`), /permission denied/)
}
// ── 마이그 54: 후기는 공개된 공연이 시작한 뒤에만 연결 ──
{
  const review = (concert) => db.query(`insert into public.posts (author_id, title, body, concert_id) values ($1, '후기', '본문', $2) returning id`, [ids.b, concert])
  await assert.rejects(review(cUp), /review_not_open/) // 시작 전
  const ok = (await review(cPast)).rows[0].id
  const hiddenStarted = (await db.query(`insert into public.concerts (title, venue_name, venue_query, status) values ('검수중', 'v', 'v', 'review') returning id`)).rows[0].id
  await db.query(`insert into public.concert_schedules (concert_id, starts_at) values ($1, now() - interval '1 day')`, [hiddenStarted])
  await assert.rejects(review(hiddenStarted), /review_not_open/) // 공개 안 된 공연
  await assert.rejects(db.query(`update public.posts set concert_id = $2 where id = $1`, [ok, cUp]), /review_not_open/) // 바꿔 끼우기도
  await db.query(`update public.posts set title = '고친 후기' where id = $1`, [ok]) // concert_id 안 바꾸는 수정은 그대로
  await db.query(`insert into public.posts (author_id, title, body) values ($1, '일반 글', '본문')`, [ids.b]) // 공연 없는 글은 그대로
}
// ── 마이그 59: 스토어 인앱 구독 — 서버 함수만 반영, 고객 번호가 같은 사람만, 한 스토어 구독은 한 사람에게만 ──
{
  for (const k of ['s1', 's2']) {
    ids[k] = (await db.query(`insert into auth.users (email) values ($1) returning id`, [`${k}@x.com`])).rows[0].id
    await db.query(`update public.profiles set is_guest = false where id = $1`, [ids[k]])
  }
  await assert.rejects(as('c', `select public.my_store_token()`), /members_only/) // 비회원
  const tok = async (k) => (await as(k, `select public.my_store_token() as t`)).rows[0].t
  const t1 = await tok('s1')
  assert.equal(await tok('s1'), t1) // 늘 같은 값
  const t2 = await tok('s2')
  await assert.rejects(as('s1', `select public.store_apply('apple', 'x', $1, 'production', 'active', now(), now() + interval '1 month', true)`, [t1]), /permission denied/)
  await assert.rejects(as('s1', `select * from public.store_stale(10)`), /permission denied/)
  const apply = (p, key, token, state, expires = `now() + interval '1 month'`, caller = null, replaces = null, auto = true) =>
    svc(`select public.store_apply($1, $2, $3, 'production', $4, now(), ${expires}, $5, $6, $7) as r`, [p, key, token, state, auto, caller, replaces])
  const tier = async (k) => (await as(k, `select * from public.my_membership()`)).rows[0]
  await assert.rejects(apply('apple', 'tx1', crypto.randomUUID(), 'active'), /unknown_account/)
  await assert.rejects(apply('apple', 'tx1', t1, 'active', undefined, ids.s2), /not_owner/) // s2 가 s1 의 영수증을 붙이려 함
  assert.equal((await apply('apple', 'tx1', t1, 'active', undefined, ids.s1)).rows[0].r, 'applied')
  assert.deepEqual([(await tier('s1')).tier, (await tier('s1')).platform], ['subscriber', 'apple'])
  await assert.rejects(apply('apple', 'tx1', t2, 'active'), /not_owner/) // 같은 스토어 구독은 다른 계정에 못 묶는다
  await assert.rejects(as('s1', `select public.set_my_auto_renew(false)`), /use_store/) // 해지는 스토어에서
  await assert.rejects(svc(`select * from public.pg_checkout($1)`, [ids.s1]), /already_subscribed/) // 웹 PG 중복 결제 막기
  await assert.rejects(apply('google', 'gp1', t1, 'active'), /already_subscribed/) // 다른 스토어로 또 구독
  // 해지 예약(auto_renew=false) → 만료일까지만, 환불(revoked) → 바로 끝
  await apply('apple', 'tx1', t1, 'active', `now() + interval '1 month'`, null, null, false)
  assert.equal((await tier('s1')).auto_renew, false)
  await apply('apple', 'tx1', t1, 'revoked')
  assert.equal((await tier('s1')).tier, 'free')
  // Google 재구독: 새 토큰이 이전 토큰을 대신한다
  await apply('google', 'gp1', t2, 'active')
  await apply('google', 'gp2', t2, 'active', undefined, null, 'gp1')
  const g = (await db.query(`select store_key, state from public.subscriptions where user_id = $1 order by id`, [ids.s2])).rows
  assert.deepEqual(g.map((r) => [r.store_key, r.state]), [['gp1', 'ended'], ['gp2', 'active']])
  // 알림이 빠져 결제일이 지난 구독은 다시 물어볼 목록에
  await db.query(`update public.subscriptions set period_end = now() - interval '1 minute', last_verified_at = now() - interval '2 hours' where store_key = 'gp2'`)
  assert.deepEqual((await svc(`select * from public.store_stale(10)`)).rows, [{ platform: 'google', store_key: 'gp2' }])
  await assert.rejects(db.query(`insert into public.subscriptions (user_id, platform, product_id) values ($1, 'apple', 'monthly')`, [ids.s1]), /subscriptions_store_key/) // 스토어 구독엔 키가 꼭

  // 웹 PG 와 섞이는 경우
  const mk = async (k) => {
    ids[k] = (await db.query(`insert into auth.users (email) values ($1) returning id`, [`${k}@x.com`])).rows[0].id
    await db.query(`update public.profiles set is_guest = false where id = $1`, [ids[k]])
    return tok(k)
  }
  const past = `now() - interval '1 day'`
  await db.exec(`update public.membership_products set active = true`)
  const webBegin = async (k) => {
    const c = (await svc(`select * from public.pg_checkout($1)`, [ids[k]])).rows[0]
    return (await svc(`select * from public.pg_begin($1, $2)`, [ids[k], c.issue_id])).rows[0]
  }
  const webFail = async (k) => svc(`select public.pg_charge_result($1, false, null, null, 'x')`, [(await webBegin(k)).payment_id])
  // 만료 → 웹 결제 실패 → 같은 키로 재구독: 혜택이 살아야 한다
  const t3 = await mk('s3')
  await apply('apple', 'tx3', t3, 'active')
  await apply('apple', 'tx3', t3, 'ended', past)
  await webFail('s3')
  await apply('apple', 'tx3', t3, 'active')
  assert.equal((await tier('s3')).tier, 'subscriber')
  // 대기 → 완료: 구독 시작일이 남는다
  const t4 = await mk('s4')
  await apply('google', 'gp4', t4, 'pending')
  await apply('google', 'gp4', t4, 'active')
  assert.ok((await db.query(`select sub_started_at from public.memberships where user_id = $1`, [ids.s4])).rows[0].sub_started_at)
  // 스토어 결제 재시도 중에는 웹 결제를 시작할 수 없고 스토어 구독은 그대로
  const t5 = await mk('s5')
  await apply('apple', 'tx5', t5, 'active')
  await apply('apple', 'tx5', t5, 'past_due', past)
  await assert.rejects(webBegin('s5'), /already_subscribed/)
  assert.equal((await db.query(`select state from public.subscriptions where store_key = 'tx5'`)).rows[0].state, 'past_due')
  // 2시간 넘은 스토어 대기 구매는 웹 결제 준비의 정리 대상이 아니다
  const t7 = await mk('s7')
  await apply('google', 'gp7', t7, 'pending')
  await db.query(`update public.subscriptions set created_at = now() - interval '3 hours' where store_key = 'gp7'`)
  await assert.rejects(webBegin('s7'), /already_subscribed/)
  assert.equal((await db.query(`select state from public.subscriptions where store_key = 'gp7'`)).rows[0].state, 'pending')
  // 웹 구독 중에 옛 스토어 구독이 살아나면: 오류 대신 한 번만 기록
  const t6 = await mk('s6')
  await apply('apple', 'tx6', t6, 'active')
  await apply('apple', 'tx6', t6, 'ended', past)
  await webBegin('s6')
  assert.equal((await apply('apple', 'tx6', t6, 'active')).rows[0].r, 'double_billing')
  assert.equal((await apply('apple', 'tx6', t6, 'active')).rows[0].r, 'double_billing')
  assert.equal((await db.query(`select count(*)::int n from public.payment_events where kind = 'double_billing'`)).rows[0].n, 1)
}
// ── 마이그 60: 다녀온 공연 기록·리캡 공개 ──
{
  for (const k of ['r1', 'r2', 'r3']) {
    ids[k] = (await db.query(`insert into auth.users (email) values ($1) returning id`, [`${k}@x.com`])).rows[0].id
    await db.query(`update public.profiles set is_guest = false where id = $1`, [ids[k]])
  }
  const con = async (title, status, at) => {
    const id = (await db.query(`insert into public.concerts (title, venue_name, venue_query, status) values ($1, 'v', 'v', $2) returning id`, [title, status])).rows[0].id
    const day = (await db.query(`insert into public.concert_schedules (concert_id, starts_at) values ($1, now() + $2::interval) returning ((starts_at at time zone 'Asia/Seoul')::date)::text as d`, [id, at])).rows[0].d
    return [id, day]
  }
  const [past, pd] = await con('다녀온', 'published', '-5 days')
  const [soon, sd] = await con('아직', 'published', '5 days')
  const [hid, hd] = await con('숨김', 'hidden', '-5 days')
  const set = (k, c, d, photo = null, touch = false) => as(k, `select public.set_attendance($1, $2::date, $3, $4) as old`, [c, d, photo, touch])
  const mine = async (k) => (await as(k, `select concert_id, photo_path from public.concert_attendance`)).rows
  const recaps = async (k, t) => (await as(k, `select public.user_recaps($1) as r`, [ids[t]])).rows[0].r
  await set('r1', past, pd)
  await set('r1', past, pd) // 두 번 눌러도 하나
  assert.equal((await mine('r1')).length, 1)
  assert.equal((await mine('r2')).length, 0) // 남의 기록은 안 보인다
  await assert.rejects(set('c', past, pd), /members_only/) // 비회원
  await assert.rejects(set('r1', soon, sd), /bad_request/) // 아직 안 열린 공연
  await assert.rejects(set('r1', hid, hd), /bad_request/) // 비공개 공연
  await assert.rejects(set('r1', past, sd), /bad_request/) // 회차가 없는 날
  await assert.rejects(as('r1', `insert into public.concert_attendance (user_id, concert_id, day) values ($1, $2, $3)`, [ids.r1, soon, sd]), /permission denied/)
  // 사진: 구독자만, 본인 폴더만. 건드리지 않으면 그대로, 바꾸면 옛 경로를 돌려준다
  await assert.rejects(set('r1', past, pd, `${ids.r1}/a.jpg`, true), /membership_only/)
  assert.deepEqual(await recaps('r2', 'r1'), { visible: false, records: [] }) // 구독자가 아니면 남에게 안 보인다
  await db.query(`insert into public.memberships (user_id, sub_until) values ($1, now() + interval '30 days')`, [ids.r1])
  await assert.rejects(set('r1', past, pd, `${ids.r2}/a.jpg`, true), /bad_request/)
  assert.equal((await set('r1', past, pd, `${ids.r1}/a.jpg`, true)).rows[0].old, null)
  await set('r1', past, pd)
  assert.equal((await mine('r1'))[0].photo_path, `${ids.r1}/a.jpg`)
  assert.equal((await set('r1', past, pd, `${ids.r1}/b.jpg`, true)).rows[0].old, `${ids.r1}/a.jpg`)
  assert.equal((await set('r1', past, pd, null, true)).rows[0].old, `${ids.r1}/b.jpg`)
  // 리캡: 공개한 구독자만 남에게, 사진 경로는 안 나간다. 비공개·차단이면 안 보이고 본인은 늘 보인다
  assert.deepEqual(await recaps('r2', 'r1'), { visible: true, records: [{ day: pd, concertId: past }] })
  await as('r1', `update public.profiles set recap_public = false where id = $1`, [ids.r1])
  assert.equal((await recaps('r2', 'r1')).visible, false)
  assert.equal((await recaps('r1', 'r1')).records.length, 1)
  await assert.rejects(as('r2', `select recap_public from public.profiles where id = $1`, [ids.r1]), /permission denied/)
  await as('r1', `update public.profiles set recap_public = true where id = $1`, [ids.r1])
  await as('r1', `select public.block_user($1)`, [ids.r3])
  assert.equal((await recaps('r3', 'r1')).visible, false)
  // 공연이 보관 기한으로 지워져도 기록은 남고, 고치기·지우기가 된다
  await db.query(`delete from public.concerts where id = $1`, [past])
  await set('r1', past, pd)
  assert.equal((await as('r2', `delete from public.concert_attendance`)).affectedRows, 0)
  assert.equal((await as('r1', `delete from public.concert_attendance`)).affectedRows, 1)
}
console.log('ALL OK')
