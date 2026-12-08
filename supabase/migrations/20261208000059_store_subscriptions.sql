-- 멤버십 3단계 (2026-12-02): 스토어 인앱 구독 (iOS App Store, Android Google Play). 설계: docs/결제_멤버십_연동_설계.md 3장
--   원칙은 PG 와 같다: 앱이 보낸 결과·스토어 알림 본문은 믿지 않고, 서버 함수가 스토어 서버 API 에 다시 물어 본 상태만 넣는다.
--   계정 연결: 앱은 구매할 때 billing_customers.customer_token 을 스토어에 넘긴다 (iOS appAccountToken, Android obfuscatedAccountId).
--   서버는 스토어가 돌려준 토큰으로 사람을 찾고, 한 스토어 구독(store_key)은 한 사람에게만 묶는다.

-- store_key: Apple originalTransactionId / Google purchaseToken (재조회에 원래 값이 필요해 해시하지 않는다. service role 만 읽는다)
alter table public.subscriptions add column store_key text, add column last_verified_at timestamptz;
alter table public.subscriptions add constraint subscriptions_store_key check ((platform = 'pg') = (store_key is null));
create unique index subscriptions_store_key_uq on public.subscriptions (platform, store_key) where store_key is not null;

-- 앱: 스토어 구매에 넣을 내 고객 번호 (회원만). 무작위 uuid 라 사용자 id 가 스토어로 가지 않는다
create or replace function public.my_store_token() returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); tok uuid;
begin
  if me is null or not exists (select 1 from public.profiles where id = me and not is_guest) then raise exception 'members_only'; end if;
  insert into public.billing_customers (user_id) values (me) on conflict (user_id) do nothing;
  select customer_token into tok from public.billing_customers where user_id = me;
  return tok;
end $$;

-- 스토어 상태 반영 (서버 함수 전용). 스토어 API 로 확인한 값만 넘긴다
--   caller: 앱이 부른 확인(store-verify)이면 호출자. 토큰 주인과 다르면 거절 (남의 영수증 붙이기 차단). 스토어 알림이면 null
--   replaces: Google 재구독·변경 때 이전 purchaseToken (그 구독은 끝낸다)
--   돌려주는 값: applied / double_billing(끝난 줄 알았던 구독이 살아났는데 다른 구독이 있다 → 기록만 하고 운영자가 환불)
create or replace function public.store_apply(p_platform text, p_key text, p_token uuid, p_env text, p_state text,
  p_started timestamptz, p_expires timestamptz, p_auto_renew boolean, p_caller uuid default null, p_replaces text default null)
returns text
language plpgsql security definer set search_path = '' as $$
declare uid uuid; s public.subscriptions; live boolean := p_state in ('pending', 'active', 'past_due');
begin
  if p_platform not in ('apple', 'google') or coalesce(p_key, '') = '' or p_env not in ('production', 'sandbox')
     or p_state not in ('pending', 'active', 'past_due', 'ended', 'revoked') or p_expires is null then
    raise exception 'bad_request';
  end if;
  select user_id into uid from public.billing_customers where customer_token = p_token;
  if uid is null then raise exception 'unknown_account'; end if;
  if p_caller is not null and p_caller <> uid then raise exception 'not_owner'; end if;

  select * into s from public.subscriptions where platform = p_platform and store_key = p_key for update;
  if found then
    if s.user_id is distinct from uid then raise exception 'not_owner'; end if; -- 탈퇴로 끊긴 구독도 다시 붙이지 않는다
    begin
      update public.subscriptions
         set state = p_state, period_end = p_expires, auto_renew = p_auto_renew and live, environment = p_env,
             ended_at = case when live then null else coalesce(s.ended_at, now()) end,
             last_verified_at = now(), updated_at = now()
       where id = s.id;
    exception when unique_violation then
      update public.subscriptions set last_verified_at = now() where id = s.id;
      insert into public.payment_events (source, subscription_id, kind, result)
        select p_platform, s.id, 'double_billing', 'needs_refund'
         where not exists (select 1 from public.payment_events where subscription_id = s.id and kind = 'double_billing');
      return 'double_billing';
    end;
    if live and p_state <> 'pending' and s.state not in ('active', 'past_due') then perform public.membership_started(uid, now()); end if;
  else
    if p_replaces is not null then
      update public.subscriptions set state = 'ended', auto_renew = false, ended_at = now(), updated_at = now()
       where platform = p_platform and store_key = p_replaces and user_id = uid and state in ('pending', 'active', 'past_due');
    end if;
    begin
      insert into public.subscriptions (user_id, platform, store_key, product_id, environment, state, anchor_at, period_end, auto_renew, ended_at, last_verified_at)
        values (uid, p_platform, p_key, 'monthly', p_env, p_state, p_started, p_expires, p_auto_renew and live,
                case when live then null else now() end, now());
    exception when unique_violation then
      raise exception 'already_subscribed'; -- 다른 수단(웹 PG 등)의 구독이 살아 있다. 앱이 구매 전에 막는다
    end;
    if p_state = 'active' then perform public.membership_started(uid, p_started); end if;
  end if;
  perform public.refresh_membership(uid);
  return 'applied';
end $$;

-- 스토어 알림이 빠졌을 때 다시 물어볼 구독: 결제일이 지났는데 1시간 넘게 확인 안 된 것 (pg-renew 가 15분마다)
create or replace function public.store_stale(max_rows int default 50)
returns table (platform text, store_key text)
language sql stable security definer set search_path = '' as $$
  select s.platform, s.store_key from public.subscriptions s
   where s.platform in ('apple', 'google') and s.user_id is not null and s.state in ('active', 'past_due')
     and s.period_end <= now() and coalesce(s.last_verified_at, '-infinity') < now() - interval '1 hour'
   order by s.period_end limit max_rows
$$;

revoke execute on function public.store_apply(text, text, uuid, text, text, timestamptz, timestamptz, boolean, uuid, text),
  public.store_stale(int), public.my_store_token() from public, anon, authenticated;
grant execute on function public.store_apply(text, text, uuid, text, text, timestamptz, timestamptz, boolean, uuid, text),
  public.store_stale(int) to service_role;
grant execute on function public.my_store_token() to authenticated;

-- ── 웹 PG 함수(마이그 44)를 스토어 구독에 맞게 다시 정의 (본문은 표시한 줄만 다르다) ──

create or replace function public.refresh_membership(uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.subscriptions; until timestamptz; grace interval := make_interval(days => public.setting_int('sub_grace_days'));
begin
  if uid is null then return; end if;
  select * into s from public.subscriptions where user_id = uid and state <> 'pending'
   order by state in ('active', 'past_due') desc, id desc limit 1; -- 살아 있는 구독 우선 (Apple 재구독은 옛 행이 다시 살아난다)
  if not found then return; end if;
  if s.state = 'active' then
    until := case when s.auto_renew then s.period_end + grace else s.period_end end;
  elsif s.state = 'past_due' then
    until := s.period_end + grace;
  else -- ended·revoked: 늘리지 않고 지금 끝낸다
    until := least(coalesce((select sub_until from public.memberships where user_id = uid), now()), now());
  end if;
  insert into public.memberships (user_id, sub_until, auto_renew) values (uid, until, s.auto_renew)
  on conflict (user_id) do update set sub_until = excluded.sub_until, auto_renew = excluded.auto_renew, updated_at = now();
end $$;

create or replace function public.pg_checkout(uid uuid)
returns table (issue_id uuid, customer_token uuid, order_name text, amount_krw int, promo boolean)
language plpgsql security definer set search_path = '' as $$
declare p public.membership_products; first boolean; amt int; tok uuid; iid uuid;
begin
  if not exists (select 1 from public.profiles where id = uid and not is_guest) then raise exception 'members_only'; end if;
  select * into p from public.membership_products where id = 'monthly' and active;
  if not found then raise exception 'not_ready'; end if;
  -- 오래 걸린 결제 준비(2시간 넘게 결과가 없는 것)는 정리 (그 사이 결제가 됐는지는 대사 cron 이 먼저 확인한다)
  update public.subscriptions s set state = 'ended', ended_at = now(), updated_at = now()
   where s.user_id = uid and s.platform = 'pg' and s.state = 'pending' and s.created_at < now() - interval '2 hours'
     and not exists (select 1 from public.pg_charges c where c.subscription_id = s.id and c.status in ('pending', 'paid'));
  -- 결제 실패 중(past_due)인 사람은 새 결제로 바꿀 수 있다 (pg_begin 이 이전 구독을 끝낸다)
  if (public.is_subscriber(uid)
             and not exists (select 1 from public.subscriptions where user_id = uid and state = 'past_due'))
     or exists (select 1 from public.subscriptions where user_id = uid
                and (state in ('pending', 'active') or (state = 'past_due' and platform <> 'pg'))) then -- 스토어 결제 재시도 중에는 웹 결제로 바꿀 수 없다
    raise exception 'already_subscribed';
  end if;
  first := p.first_price_krw is not null and not exists (select 1 from public.subscriptions where user_id = uid and anchor_at is not null);
  amt := case when first then p.first_price_krw else p.price_krw end;
  insert into public.billing_customers (user_id) values (uid) on conflict (user_id) do nothing;
  select b.customer_token into tok from public.billing_customers b where b.user_id = uid;
  insert into public.checkout_intents (user_id, product_id, amount_krw, promo, expires_at)
    values (uid, p.id, amt, first, now() + interval '15 minutes') returning checkout_intents.issue_id into iid;
  return query select iid, tok, p.name, amt, first;
end $$;

create or replace function public.pg_begin(uid uuid, issue uuid)
returns table (subscription_id bigint, payment_id text, amount_krw int, order_name text, customer_token uuid)
language plpgsql security definer set search_path = '' as $$
declare i public.checkout_intents; sid bigint; pid text;
begin
  select * into i from public.checkout_intents c where c.issue_id = issue for update;
  if not found or i.user_id <> uid or i.used_at is not null or i.expires_at <= now() then raise exception 'checkout_expired'; end if;
  if (public.is_subscriber(uid)
             and not exists (select 1 from public.subscriptions where user_id = uid and state = 'past_due'))
     or exists (select 1 from public.subscriptions where user_id = uid
                and (state in ('pending', 'active') or (state = 'past_due' and platform <> 'pg'))) then -- 스토어 결제 재시도 중에는 웹 결제로 바꿀 수 없다
    raise exception 'already_subscribed';
  end if;
  update public.subscriptions set state = 'ended', auto_renew = false, retry_at = null, ended_at = now(), updated_at = now()
   where user_id = uid and platform = 'pg' and state = 'past_due';
  delete from public.pg_billing b using public.subscriptions s where b.subscription_id = s.id and s.user_id = uid and s.state = 'ended';
  update public.checkout_intents set used_at = now() where checkout_intents.issue_id = issue;
  insert into public.subscriptions (user_id, product_id, promo) values (uid, i.product_id, i.promo) returning id into sid;
  pid := 'mbr_' || sid || '_0_0';
  insert into public.pg_charges (payment_id, subscription_id, period_n, attempt, amount_krw) values (pid, sid, 0, 0, i.amount_krw);
  insert into public.payment_events (source, subscription_id, actor, kind, result) values ('checkout', sid, uid, 'begin', 'applied');
  return query select sid, pid, i.amount_krw, (select name from public.membership_products where id = i.product_id),
                      (select b.customer_token from public.billing_customers b where b.user_id = uid);
end $$;
