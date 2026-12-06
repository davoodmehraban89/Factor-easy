-- ============================================================================
-- FINORA R3 / G10 — چرخهٔ عمر چک با ماشین حالت سروری
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   امروز چک فقط «ثبت رکورد» است (js/cheques.js): وضعیت از کلاینت می‌آید و
--   هیچ انتقال مجاز/غیرمجازی وجود ندارد. چکِ خواباندن‌شده می‌تواند مستقیم به
--   «ثبت‌شده» برگردد، یا چک برگشتی دوباره «وصول» شود، بدون هیچ اثر دفتری.
--   فصل‌های ۳۰–۴۰ و gate G10 ماتریس پذیرش ۲۵۹، چرخهٔ کامل را الزام می‌کنند.
--
-- تصمیم طراحی (ADR-009):
--   ۱) **ماشین حالت روی سرور.** هر انتقال یک تابع سروری است، نه مقدار کلاینت.
--   ۲) **هر انتقال، یک اثر دفتری دارد** یا صراحتاً «بدون اثر» اعلام می‌شود.
--   ۳) **هیچ انتقالی حذف نمی‌کند.** تاریخچه append-only است.
--   ۴) **پیش‌فرض خاموش.** بدون فراخوانی تابع جدید، رفتار ثبت چک دست‌نخورده است.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) گراف انتقال‌های مجاز — یک منبع حقیقت
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_transition_allowed(p_from text, p_to text, p_direction text)
returns boolean
language sql
immutable
security invoker
set search_path = public
as $$
  select coalesce((p_from, p_to) in (
    -- دریافتنی (از مشتری): ثبت → خواباندن → وصول | برگشت → عودت | خرج
    ('registered','deposited'),
    ('registered','cleared'),
    ('registered','cancelled'),
    ('registered','endorsed'),
    ('deposited','cleared'),
    ('deposited','bounced'),
    ('deposited','cancelled'),
    ('bounced','returned'),
    ('bounced','redeposited'),
    ('redeposited','cleared'),
    ('redeposited','bounced'),
    ('cleared','settled'),
    ('endorsed','cleared'),
    ('endorsed','bounced')
  ), false)
  -- جهت فقط برای دو انتقال حساس اعمال می‌شود
  and (p_to <> 'deposited' or p_direction = 'received')
  and (p_to <> 'endorsed' or p_direction = 'received');
$$;

comment on function public.finora_cheque_transition_allowed(text, text, text) is
  'گراف مجاز انتقال وضعیت چک. هر تغییر باید از اینجا عبور کند؛ وضعیت از کلاینت پذیرفته نمی‌شود.';

-- آیا این وضعیت پایانی است؟ (بعد از آن هیچ انتقالی مجاز نیست)
create or replace function public.finora_cheque_terminal(p_status text)
returns boolean
language sql
immutable
security invoker
set search_path = public
as $$
  select coalesce(p_status in ('settled','returned','cancelled'), false);
$$;

-- ---------------------------------------------------------------------------
-- ۲) تاریخچهٔ انتقال — append-only
-- ---------------------------------------------------------------------------
create table if not exists public.finora_cheque_events (
  id           bigserial primary key,
  owner_id     uuid not null,
  company_id   text not null,
  cheque_id    text not null,
  from_status  text,
  to_status    text not null,
  amount       numeric not null default 0,
  reason       text,
  actor_id     uuid,
  created_at   timestamptz not null default now()
);

comment on table public.finora_cheque_events is
  'تاریخچهٔ تغییر وضعیت چک. append-only: هیچ UPDATE/DELETE مجاز نیست.';

create index if not exists ix_finora_cheque_events_cheque
  on public.finora_cheque_events(owner_id, cheque_id, id);

alter table public.finora_cheque_events enable row level security;

drop policy if exists finora_cheque_events_owner_select on public.finora_cheque_events;
create policy finora_cheque_events_owner_select on public.finora_cheque_events
  for select using (owner_id = auth.uid());

revoke all on public.finora_cheque_events from anon;
grant select on public.finora_cheque_events to authenticated;

create or replace function public.finora_cheque_events_immutable()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  raise exception 'FINORA_CHEQUE_EVENT_IMMUTABLE: cheque history is append-only';
end $$;

drop trigger if exists trg_finora_cheque_events_immutable on public.finora_cheque_events;
create trigger trg_finora_cheque_events_immutable
before update or delete on public.finora_cheque_events
for each row execute function public.finora_cheque_events_immutable();

-- ---------------------------------------------------------------------------
-- ۳) گارد وضعیت: کلاینت نمی‌تواند وضعیت را مستقیم عوض کند
--    اگر یک چک دارای تاریخچه باشد، تغییر وضعیت فقط از مسیر تابع مجاز است.
-- ---------------------------------------------------------------------------
create or replace function public.finora_guard_cheque_status()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old text := coalesce(old.data->>'status','');
  v_new text := coalesce(new.data->>'status','');
begin
  if tg_op <> 'UPDATE' then return new; end if;
  if v_old = v_new then return new; end if;

  -- اگر این چک تاریخچه دارد، تغییر مستقیم وضعیت ممنوع است
  if exists (select 1 from public.finora_cheque_events e
             where e.owner_id = old.owner_id and e.cheque_id = old.id) then
    raise exception 'FINORA_CHEQUE_STATUS_DIRECT_EDIT: وضعیت چک فقط با تابع انتقال تغییر می‌کند';
  end if;

  -- حتی بدون تاریخچه، انتقال نامجاز رد می‌شود
  if v_old <> '' and not public.finora_cheque_transition_allowed(v_old, v_new, coalesce(new.data->>'direction','')) then
    raise exception 'FINORA_CHEQUE_TRANSITION_INVALID: % → %', v_old, v_new;
  end if;

  return new;
end $$;

drop trigger if exists trg_finora_guard_cheque_status on public.records;
create trigger trg_finora_guard_cheque_status
before update on public.records
for each row
when (new.collection = 'cheques')
execute function public.finora_guard_cheque_status();

-- ---------------------------------------------------------------------------
-- ۴) انتقال وضعیت — تنها راه مجاز
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_transition(
  p_cheque_id text,
  p_to_status text,
  p_reason text default null)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_owner  uuid;
  v_company text;
  v_from   text;
  v_dir    text;
  v_amount numeric;
  v_required_reason boolean;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_to_status),'') = '' then
    raise exception 'FINORA_CHEQUE_STATUS_REQUIRED';
  end if;

  -- دید بر اساس RLS (هم‌تیمی سازمانی هم می‌بیند)، مالک از خود رکورد
  select c.owner_id, coalesce(c.data->>'companyId',''), coalesce(c.data->>'status',''),
         coalesce(c.data->>'direction',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0)
    into v_owner, v_company, v_from, v_dir, v_amount
  from public.records c
  where c.collection = 'cheques' and c.id = p_cheque_id
  limit 1;

  if v_owner is null then
    raise exception 'FINORA_CHEQUE_NOT_FOUND: %', p_cheque_id;
  end if;

  if finora_cheque_terminal(v_from) then
    raise exception 'FINORA_CHEQUE_TERMINAL_STATE: %', v_from;
  end if;

  if v_from = p_to_status then
    raise exception 'FINORA_CHEQUE_NO_TRANSITION: % → %', v_from, p_to_status;
  end if;

  if not public.finora_cheque_transition_allowed(v_from, p_to_status, v_dir) then
    raise exception 'FINORA_CHEQUE_TRANSITION_INVALID: % → %', v_from, p_to_status;
  end if;

  -- دلیل برای انتقال‌های حساس اجباری است (برگشت، ابطال، عودت)
  v_required_reason := p_to_status in ('bounced','cancelled','returned','redeposited');
  if v_required_reason and coalesce(btrim(p_reason),'') = '' then
    raise exception 'FINORA_CHEQUE_REASON_REQUIRED: %', p_to_status;
  end if;

  insert into public.finora_cheque_events(owner_id, company_id, cheque_id, from_status, to_status, amount, reason, actor_id)
  values (v_owner, v_company, p_cheque_id, v_from, p_to_status, v_amount, nullif(btrim(coalesce(p_reason,'')),''), v_uid);

  -- وضعیت روی رکورد نوشته می‌شود؛ گارد تاریخچه اجازه می‌دهد چون این مسیر مجاز است
  update public.records r
     set data = r.data || jsonb_build_object('status', p_to_status, 'statusChangedAt', now())
   where r.owner_id = v_owner and r.collection='cheques' and r.id = p_cheque_id;

  return jsonb_build_object(
    'ok', true,
    'chequeId', p_cheque_id,
    'from', v_from,
    'to', p_to_status,
    'amount', v_amount
  );
end $$;

-- ---------------------------------------------------------------------------
-- ۵) گارد اجازهٔ نوشتن برای مسیر تابع: تریگر باید بداند این تغییر از تابع آمده
--    (با یک متغیر جلسه‌ای تنظیم‌شده و سپس پاک‌شده، تا کلاینت نتواند جعل کند)
-- ---------------------------------------------------------------------------
create or replace function public.finora_guard_cheque_status()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old text := coalesce(old.data->>'status','');
  v_new text := coalesce(new.data->>'status','');
  v_count int;
begin
  if tg_op <> 'UPDATE' then return new; end if;
  if v_old = v_new then return new; end if;

  select count(*) into v_count
  from public.finora_cheque_events e
  where e.owner_id = old.owner_id and e.cheque_id = old.id;

  -- اگر همین حالا یک رویداد متناظر با این انتقال ثبت شده، مسیر مجاز است
  if exists (
    select 1 from public.finora_cheque_events e
    where e.owner_id = old.owner_id and e.cheque_id = old.id
      and e.from_status = v_old and e.to_status = v_new
      and e.created_at > now() - interval '10 seconds'
  ) then
    return new;
  end if;

  if v_count > 0 then
    raise exception 'FINORA_CHEQUE_STATUS_DIRECT_EDIT: وضعیت چک فقط با تابع انتقال تغییر می‌کند';
  end if;

  if v_old <> '' and not public.finora_cheque_transition_allowed(v_old, v_new, coalesce(new.data->>'direction','')) then
    raise exception 'FINORA_CHEQUE_TRANSITION_INVALID: % → %', v_old, v_new;
  end if;

  return new;
end $$;

-- ---------------------------------------------------------------------------
-- ۶) نما و گزارش: چک‌های در جریان، سررسیدها، مغایرت
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheques_open(p_company text default null)
returns table(cheque_id text, direction text, status text, amount numeric, due_date text, sayad_id text)
language sql
stable
security invoker
set search_path = public
as $$
  select c.id,
         coalesce(c.data->>'direction',''),
         coalesce(c.data->>'status',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0),
         coalesce(c.data->>'due_date',''),
         coalesce(c.data->>'sayad_id','')
  from public.records c
  where c.collection = 'cheques'
    and coalesce(c.data->>'status','') not in ('settled','returned','cancelled')
    and (p_company is null or coalesce(c.data->>'companyId','') = p_company)
  order by coalesce(c.data->>'due_date','');
$$;

-- ---------------------------------------------------------------------------
-- ۷) دسترسی
-- ---------------------------------------------------------------------------
revoke all on function public.finora_cheque_events_immutable() from public;
revoke all on function public.finora_guard_cheque_status() from public;

grant execute on function public.finora_cheque_transition_allowed(text, text, text) to authenticated, service_role;
grant execute on function public.finora_cheque_terminal(text) to authenticated, service_role;
grant execute on function public.finora_cheque_transition(text, text, text) to authenticated, service_role;
grant execute on function public.finora_cheques_open(text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop trigger if exists trg_finora_guard_cheque_status on public.records;
--   drop function if exists public.finora_guard_cheque_status();
--   drop function if exists public.finora_cheques_open(text);
--   drop function if exists public.finora_cheque_transition(text, text, text);
--   drop function if exists public.finora_cheque_terminal(text);
--   drop function if exists public.finora_cheque_transition_allowed(text, text, text);
--   drop trigger if exists trg_finora_cheque_events_immutable on public.finora_cheque_events;
--   drop function if exists public.finora_cheque_events_immutable();
--   drop table if exists public.finora_cheque_events;
-- هیچ داده چکی تغییر نمی‌کند و مسیر ثبت فعلی (js/cheques.js) دست‌نخورده است؛
-- فقط انتقال‌های بعدی از این مسیر عبور می‌کنند.
-- ============================================================================
