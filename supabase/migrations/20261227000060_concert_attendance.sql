-- 다녀온 공연 기록 (덕질 캘린더·리캡의 바탕)과 리캡 공개 여부. 기록은 회원 누구나, 후기 사진 한 장은 멤버십 회원만
-- concert_id 에 외래 키를 걸지 않는다: 공연은 보관 기한(concert_retention_days)이 지나면 지워지지만 내 기록은 남아야 한다
-- shortcut: 지워진 공연은 리캡에 '정리된 공연'으로 나온다, 1년 지난 리캡에 제목이 필요해지면 기록에 제목을 함께 저장한다
create table public.concert_attendance (
  user_id uuid not null references public.profiles (id) on delete cascade,
  concert_id uuid not null,
  day date not null,        -- 다녀온 날 (KST)
  photo_path text,          -- diary-media 버킷 {user_id}/파일
  created_at timestamptz not null default now(),
  primary key (user_id, concert_id, day)
);
alter table public.concert_attendance enable row level security;
create policy "attendance read own" on public.concert_attendance for select to authenticated using (user_id = auth.uid());
create policy "attendance delete own" on public.concert_attendance for delete to authenticated using (user_id = auth.uid());
grant select, delete on public.concert_attendance to authenticated; -- 넣기·고치기는 아래 함수로만

-- 넣기·고치기. set_photo = false 면 있던 사진을 그대로 둔다. 돌려주는 값: 더는 쓰지 않는 사진 경로 (앱이 파일을 지운다)
create or replace function public.set_attendance(concert uuid, on_day date, photo text default null, set_photo boolean default false)
returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); old_path text;
begin
  if not public.is_active_member() then raise exception 'members_only'; end if;
  if set_photo and photo is not null then
    if not public.is_subscriber(me) then raise exception 'membership_only'; end if;
    if photo not like me::text || '/%' then raise exception 'bad_request'; end if;
  end if;
  select a.photo_path into old_path from public.concert_attendance a
   where a.user_id = me and a.concert_id = concert and a.day = on_day for update;
  if not found and (on_day > (now() at time zone 'Asia/Seoul')::date
     or not exists (select 1 from public.concerts c join public.concert_schedules s on s.concert_id = c.id
                     where c.id = concert and c.status = 'published' and (s.starts_at at time zone 'Asia/Seoul')::date = on_day)) then
    raise exception 'bad_request'; -- 공개된 공연의, 이미 열린 회차 날짜만
  end if;
  insert into public.concert_attendance as a (user_id, concert_id, day, photo_path)
    values (me, concert, on_day, case when set_photo then photo end)
  on conflict (user_id, concert_id, day) do update
    set photo_path = case when set_photo then excluded.photo_path else a.photo_path end;
  return case when set_photo and old_path is distinct from photo then old_path end;
end $$;

-- 리캡 공개 여부 (기본 공개). 남의 값은 읽히지 않는다 (profiles 는 공개 칸만 select 를 준다)
alter table public.profiles add column recap_public boolean not null default true;
grant update (recap_public) on public.profiles to authenticated;

-- 리캡 재료: 본인은 늘, 남은 공개로 둔 구독자만. 사진 경로는 내보내지 않는다. 막힌 사이·정지된 계정은 비공개와 같게 보인다
create or replace function public.user_recaps(target uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := public.require_uid(); shown boolean;
begin
  shown := target = me or (public.is_subscriber(target) and not public.is_blocked_between(me, target)
    and exists (select 1 from public.profiles p where p.id = target and p.recap_public and p.status = 'active'));
  return jsonb_build_object('visible', shown, 'records', case when shown then
    coalesce((select jsonb_agg(jsonb_build_object('concertId', a.concert_id, 'day', a.day) order by a.day desc)
                from public.concert_attendance a where a.user_id = target), '[]'::jsonb) else '[]'::jsonb end);
end $$;

revoke execute on function public.set_attendance(uuid, date, text, boolean), public.user_recaps(uuid) from public, anon;
grant execute on function public.set_attendance(uuid, date, text, boolean), public.user_recaps(uuid) to authenticated;
