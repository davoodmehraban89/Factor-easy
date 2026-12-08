-- ============================================================================
-- FINORA فاز ۸ — صندوق ورودی تأیید و اعمال تفکیک وظایف روی «ثبت»
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   آستانهٔ SoD دو عملیات داشت: reverse و post. ولی فقط reverse اعمال می‌شد؛
--   آستانهٔ post در جدول قابل تنظیم بود و هیچ‌جا خوانده نمی‌شد. یعنی می‌شد
--   آستانهٔ ثبت را روشن کرد و هیچ اتفاقی نیفتاد — بدترین حالت: پیکربندی
--   «فعال» ولی بی‌اثر.
--   ضمناً هیچ‌جا نبود که تأییدکننده ببیند «چه چیزی منتظر من است».
--
-- تصمیم (ADR-016):
--   ۱) ثبت بالای آستانه به دو گام می‌شکند: «پیش‌نویس + درخواست تأیید» و سپس
--      «تأیید دیگری → ثبت».
--   ۲) درخواست‌های تأیید در یک صف صریح نگه‌داری می‌شوند (append-only + وضعیت).
--   ۳) تأییدکننده نمی‌تواند درخواست خودش را تأیید کند (هم در صف، هم در ثبت).
--   ۴) صف، «کارتابل» است: فهرست باز، فیلتر سازمان، شمارش.
--   ۵) پیش‌فرض خاموش: بدون ردیف فعال، رفتار همان قبل است.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) صف درخواست تأیید
-- ---------------------------------------------------------------------------
create table if not exists public.finora_approval_inbox (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null,
  company_id   text not null,
  operation    text not null check (operation in ('post','reverse')),
  amount       numeric not null,
  payload      jsonb not null,           -- رخداد آمادهٔ ثبت
  status       text not null default 'pending' check (status in ('pending','approved','rejected','withdrawn','posted')),
  organization_id uuid,
  requested_by uuid not null,
  request_note text,
  decided_by   uuid,
  decided_at   timestamptz,
  decision_note text,
  voucher_id   text,
  event_key    text not null,          -- هویت رخداد: eventId یا sourceType:sourceId
  created_at   timestamptz not null default now(),
  unique (owner_id, company_id, event_key)
);

comment on table public.finora_approval_inbox is
  'کارتابل تأیید. درخواست‌های بالای آستانه پیش از ثبت اینجا می‌نشینند (گیت P08).';

create index if not exists finora_approval_inbox_pending
  on public.finora_approval_inbox(owner_id, company_id, status, created_at desc);

alter table public.finora_approval_inbox enable row level security;
drop policy if exists finora_approval_inbox_select on public.finora_approval_inbox;
-- تأییدکنندهٔ هم‌سازمان باید درخواست را ببیند؛ سیاست قبلی فقط مالک را می‌دید و
-- کارتابل برای هر کس جز درخواست‌دهنده خالی بود (گیت P08-e).
-- ⚠️ اصلاح ۲۰۲۶-۱۲-۰۷: نسخهٔ قبلی این سیاست و تابع finora_my_org به
-- `public.profiles.organization_id` تکیه می‌کردند. چنین ستونی در هیچ مهاجرت
-- این مخزن ساخته نمی‌شود (organization در `public.organization_members` است)،
-- پس مهاجرت روی یک نصب تازه با «column p.organization_id does not exist» شکست
-- می‌خورد. تابع زیر همان قاعده را با معنای درست — «کارتابل، درخواست‌های
-- همهٔ سازمان‌های فعال من» — بر پایهٔ organization_members برمی‌دارد و با
-- انتخاب صریح شرکت در کلاینت هم سازگار است (شرکت غیرفعال درخواستی نمی‌بیند،
-- پس نبودِ آن در کارتابل همان رفتار مورد انتظار است).
-- امنیت: security definer با search_path خالی و فقط برای authenticated؛ نتیجه
-- فقط سازمان‌های خودِ auth.uid() را برمی‌گرداند.
create or replace function private.my_organization_ids()
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  -- همهٔ سازمان‌هایی که کاربر جاری عضو فعال آن‌هاست. همین تابع، مبنای سیاست
  -- دسترسی رکوردها در مهاجرت پایهٔ سازمان (private.current_organization_ids)
  -- هم هست؛ اینجا نسخهٔ thin wrapper لازم نیست، مستقیماً از عضویت می‌خوانیم.
  select m.organization_id from public.organization_members m
   where m.user_id = (select auth.uid()) and m.status = 'active'
$$;
revoke all on function private.my_organization_ids() from public, anon;
grant execute on function private.my_organization_ids() to authenticated;

create policy finora_approval_inbox_select on public.finora_approval_inbox
  for select using (
    owner_id = auth.uid()
    or requested_by = auth.uid()
    or decided_by = auth.uid()
    or (organization_id is not null
        and organization_id in (select private.my_organization_ids()))
  );
revoke all on public.finora_approval_inbox from anon;
grant select on public.finora_approval_inbox to authenticated;

-- ---------------------------------------------------------------------------
-- ۲) هویت رخداد — کلید یکتای درخواست
-- ---------------------------------------------------------------------------
create or replace function public.finora_event_key(p_event jsonb)
returns text
language sql immutable set search_path = public
as $$
  select coalesce(
    nullif(p_event->>'eventId',''),
    nullif(coalesce(p_event->>'sourceType','') || ':' || coalesce(p_event->>'sourceId',''), ':'),
    'anon:' || md5(p_event::text));
$$;

-- سازمان کاربر جاری (برای دیدن کارتابل هم‌تیمی).
-- اصلاح: پیش‌تر از ستون ناموجود profiles.organization_id خوانده می‌شد؛ اکنون از
-- همان منبع واقعی عضویت سازمانی.
create or replace function public.finora_my_org()
returns uuid
language sql stable security invoker set search_path = public
as $$ select private.default_organization_id(); $$;

-- ---------------------------------------------------------------------------
-- ۳) درخواست تأیید ثبت (idempotent روی هویت رخداد)
-- ---------------------------------------------------------------------------
create or replace function public.finora_request_post_approval(p_event jsonb, p_note text default null)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_company text := p_event->>'companyId';
  v_amount  numeric;
  v_key     text := public.finora_event_key(p_event);
  v_id      uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if v_company is null then raise exception 'FINORA_COMPANY_REQUIRED'; end if;
  if p_event is null or jsonb_typeof(p_event->'lines') <> 'array' then
    raise exception 'FINORA_EVENT_LINES_REQUIRED';
  end if;

  select coalesce(sum(coalesce(nullif(x->>'debit','')::numeric,0)),0) into v_amount
  from jsonb_array_elements(p_event->'lines') x;

  if coalesce(v_amount,0) <= 0 then
    raise exception 'FINORA_EVENT_AMOUNT_INVALID: %', coalesce(v_amount,0);
  end if;

  insert into public.finora_approval_inbox(
    owner_id, company_id, organization_id, operation, amount, payload, requested_by, request_note, event_key)
  values (v_uid, v_company, public.finora_my_org(), 'post', v_amount, p_event, v_uid, p_note, v_key)
  on conflict (owner_id, company_id, event_key) do update
    set payload = excluded.payload, amount = excluded.amount, request_note = coalesce(excluded.request_note, public.finora_approval_inbox.request_note)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'requestId', v_id, 'amount', v_amount, 'eventKey', v_key,
                            'requiresApproval', public.finora_sod_required(v_uid, v_company, 'post', v_amount));
end $$;

-- ---------------------------------------------------------------------------
-- ۴) تصمیم تأییدکننده — ثبت نمی‌کند، فقط اجازه می‌دهد
--    الگو همان SoD موجود است: تأیید می‌سپارد، درخواست‌دهنده خودش ثبت می‌کند
--    (مالکیت سند دست درخواست‌دهنده می‌ماند؛ گیت P08-g).
-- ---------------------------------------------------------------------------
create or replace function public.finora_decide_post_approval(p_request uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.finora_approval_inbox;
  v_org_ok boolean;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_decision not in ('approve','reject') then
    raise exception 'FINORA_DECISION_INVALID: %', coalesce(p_decision,'null');
  end if;

  select * into v_req from public.finora_approval_inbox r where r.id = p_request limit 1;
  if not found then
    raise exception 'FINORA_REQUEST_NOT_FOUND: %', p_request;
  end if;
  if v_req.status <> 'pending' then
    raise exception 'FINORA_REQUEST_NOT_PENDING: % is %', p_request, v_req.status;
  end if;
  if v_req.requested_by = v_uid then
    raise exception 'FINORA_SOD_SELF_APPROVAL: requester % cannot decide own request', v_uid;
  end if;

  -- تأییدکننده باید عضو فعال همان سازمان باشد (نه هر کاربری که uuid را می‌داند).
  -- اصلاح ۲۰۲۶-۱۲-۰۷: پیش‌تر از ستون ناموجود profiles.organization_id خوانده
  -- می‌شد که هم مهاجرت را روی نصب تازه می‌شکست و هم آزمون PGlite آن را نمی‌دید.
  -- درخواست بدون سازمان (رخداد شخصی) فقط توسط کاربران همان دامنه تصمیم‌گیری
  -- می‌شود، پس این گیت برای آن‌ها بی‌اثر است و رفتار قبلی حفظ می‌شود.
  select (v_req.organization_id is null) or exists (
    select 1 from public.organization_members m
    where m.user_id = v_uid and m.status = 'active'
      and m.organization_id = v_req.organization_id
  ) into v_org_ok;
  if not v_org_ok then
    raise exception 'FINORA_SOD_ORG_MISMATCH: approver must belong to the same organization';
  end if;

  if p_decision = 'reject' then
    update public.finora_approval_inbox r
       set status='rejected', decided_by=v_uid, decided_at=now(), decision_note=p_note
     where r.id = p_request;
    return jsonb_build_object('ok', true, 'requestId', p_request, 'status', 'rejected', 'posted', false);
  end if;

  -- تأیید: اجازه صادر می‌شود و در جدول append-only ثبت می‌گردد
  insert into public.finora_approvals(owner_id, company_id, voucher_id, operation, approved_by, requested_by, amount, reason)
  values (v_req.owner_id, v_req.company_id, v_req.event_key, 'post', v_uid, v_req.requested_by, v_req.amount, p_note)
  on conflict (owner_id, voucher_id, operation) do nothing;

  update public.finora_approval_inbox r
     set status='approved', decided_by=v_uid, decided_at=now(), decision_note=p_note
   where r.id = p_request;

  return jsonb_build_object('ok', true, 'requestId', p_request, 'status', 'approved', 'posted', false);
end $$;

-- ---------------------------------------------------------------------------
-- ۵) ثبت با اعمال آستانه — مسیر پیش‌فرض همهٔ رخدادها
-- ---------------------------------------------------------------------------
create or replace function public.finora_post_with_approval(p_event jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_company   text := p_event->>'companyId';
  v_amount    numeric;
  v_threshold numeric;
  v_key       text;
  v_req       public.finora_approval_inbox;
  v_posted    jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if v_company is null then raise exception 'FINORA_COMPANY_REQUIRED'; end if;

  select coalesce(sum(coalesce(nullif(x->>'debit','')::numeric,0)),0) into v_amount
  from jsonb_array_elements(coalesce(p_event->'lines','[]'::jsonb)) x;

  v_threshold := public.finora_sod_threshold(v_uid, v_company, 'post');

  -- زیر آستانه: رفتار قبلی، بدون تغییر
  if v_threshold = 0 or v_amount < v_threshold then
    return public.finora_post_event(p_event) || jsonb_build_object('requiresApproval', false, 'threshold', v_threshold);
  end if;

  -- بالای آستانه: باید تأیید دیگری برای همین رخداد موجود باشد
  v_key := public.finora_event_key(p_event);
  select * into v_req from public.finora_approval_inbox r
  where r.owner_id = v_uid and r.company_id = v_company and r.event_key = v_key
  limit 1;

  -- 'posted' هم پذیرفته است: رخداد قبلاً ثبت شده و تکرار باید idempotent برگردد،
  -- نه خطای گمراه‌کنندهٔ «نیاز به تأیید» (گیت P08-r).
  if not found or v_req.status not in ('approved','posted') then
    return jsonb_build_object('ok', true, 'requiresApproval', true, 'posted', false,
                              'amount', v_amount, 'threshold', v_threshold,
                              'requestId', v_req.id,
                              'code', 'FINORA_SOD_APPROVAL_REQUIRED',
                              'hint', 'an authorised approver must approve this request first');
  end if;

  -- تأیید معتبر است: خود درخواست‌دهنده ثبت می‌کند (مالکیت سند حفظ می‌شود)
  v_posted := public.finora_post_event(p_event);
  update public.finora_approval_inbox r
     set status='posted', voucher_id = coalesce(v_posted->>'voucherId', r.voucher_id)
   where r.id = v_req.id;

  -- پرچم idempotent موتور باید به مصرف‌کننده برسد؛ وگرنه «ثبت تکراری» از «ثبت
  -- موفق جدید» قابل تفکیک نیست (گیت P08-r).
  return v_posted || jsonb_build_object('requiresApproval', true, 'posted', true,
                                        'idempotent', coalesce((v_posted->>'idempotent')::boolean, false),
                                        'threshold', v_threshold, 'requestId', v_req.id);
end $$;

-- ---------------------------------------------------------------------------
-- ۵) کارتابل: چه چیزی منتظر من است
-- ---------------------------------------------------------------------------
create or replace function public.finora_approval_inbox_list(p_company text default null, p_include_decided boolean default false)
returns table(request_id uuid, company_id text, amount numeric, requested_by uuid,
              request_note text, status text, created_at timestamptz, age_days int, mine boolean)
language sql stable security invoker set search_path = public
as $$
  select r.id, r.company_id, r.amount, r.requested_by, r.request_note, r.status, r.created_at,
         greatest(0, (now()::date - r.created_at::date))::int,
         (r.requested_by = auth.uid())
  from public.finora_approval_inbox r
  where (r.owner_id = auth.uid() or r.requested_by = auth.uid()
         or (r.organization_id is not null
             and r.organization_id in (select private.my_organization_ids())))
    and (p_company is null or r.company_id = p_company)
    and (p_include_decided or r.status = 'pending')
    -- درخواست خودم در کارتابل تصمیم‌گیری نمی‌آید
    and not (r.status = 'pending' and r.requested_by = auth.uid())
  order by r.created_at;
$$;

create or replace function public.finora_approval_inbox_count(p_company text default null)
returns jsonb
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_pending int;
  v_mine int;
  v_total numeric;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  select count(*), coalesce(sum(amount),0) into v_pending, v_total
  from public.finora_approval_inbox r
  where r.status='pending' and r.requested_by <> v_uid
    and (r.owner_id = v_uid or r.requested_by = v_uid
         or (r.organization_id is not null
             and r.organization_id in (select private.my_organization_ids())))
    and (p_company is null or r.company_id = p_company);
  select count(*) into v_mine
  from public.finora_approval_inbox r
  where r.status='pending' and r.requested_by = v_uid
    and (p_company is null or r.company_id = p_company);
  return jsonb_build_object('ok', true, 'pendingForMe', coalesce(v_pending,0),
                            'pendingAmount', coalesce(v_total,0), 'awaitingOthers', coalesce(v_mine,0));
end $$;

-- ---------------------------------------------------------------------------
-- ۶) دسترسی
-- ---------------------------------------------------------------------------
grant execute on function public.finora_event_key(jsonb) to authenticated, service_role;
grant execute on function public.finora_my_org() to authenticated, service_role;
grant execute on function public.finora_request_post_approval(jsonb, text) to authenticated, service_role;
grant execute on function public.finora_decide_post_approval(uuid, text, text) to authenticated, service_role;
grant execute on function public.finora_post_with_approval(jsonb) to authenticated, service_role;
grant execute on function public.finora_approval_inbox_list(text, boolean) to authenticated, service_role;
grant execute on function public.finora_approval_inbox_count(text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_approval_inbox_count(text);
--   drop function if exists public.finora_approval_inbox_list(text, boolean);
--   drop function if exists public.finora_post_with_approval(jsonb);
--   drop function if exists public.finora_decide_post_approval(uuid, text, text);
--   drop function if exists private.my_organization_ids();
--   drop function if exists public.finora_request_post_approval(jsonb, text);
--   drop function if exists public.finora_my_org();
--   drop function if exists public.finora_event_key(jsonb);
--   drop table if exists public.finora_approval_inbox;
-- اسناد ثبت‌شده باقی می‌مانند؛ آستانه‌ها و تأییدهای append-only دست‌نخورده.
-- ============================================================================
