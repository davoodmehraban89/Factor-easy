-- ============================================================================
-- FINORA R2 / G09 — جداسازی وظایف (SoD) بر اساس مبلغ روی اسناد مالی
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   امروز هر کاربری که سند ثبت می‌کند، همان کاربر می‌تواند سند بزرگ را هم
--   برگشت بزند. فصل ۴۸/۶۵ (گردش کار و Approval) و فصل ۲۵۹ (gate G09) الزام
--   می‌کنند که بالای آستانهٔ تعیین‌شده، «تنظیم‌کننده ≠ تأییدکننده» باشد.
--
-- اصل طراحی:
--   ۱) **پیش‌فرض خاموش.** بدون ردیف فعال در `finora_approval_thresholds` هیچ
--      رفتاری تغییر نمی‌کند. هیچ آستانهٔ Hardcode وجود ندارد (قاعدهٔ ۲ سند مادر).
--   ۲) آستانه از پیکربندی خوانده می‌شود، نه از کد.
--   ۳) جداسازی وظایف با `auth.uid()` سنجیده می‌شود، نه با ادعای کلاینت.
--   ۴) تأیید یک رکورد append-only است؛ تأییدِ خودِ تنظیم‌کننده پذیرفته نمی‌شود.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) پیکربندی آستانه — هر شرکت، هر عملیات
--    p_operation: 'reverse' | 'post'   (فعلاً فقط reverse اجباری می‌شود)
--    مقدار صفر یا منفی = آستانه غیرفعال
-- ---------------------------------------------------------------------------
create table if not exists public.finora_approval_thresholds (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null,
  company_id        text not null,
  operation         text not null check (operation in ('post','reverse')),
  threshold_amount  numeric not null default 0 check (threshold_amount >= 0),
  currency          text not null default 'IRR',
  active            boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (owner_id, company_id, operation)
);

comment on table public.finora_approval_thresholds is
  'آستانهٔ مبلغ برای الزام جداسازی وظایف. ردیف active=false یا نبود ردیف = بدون تغییر رفتار.';

alter table public.finora_approval_thresholds enable row level security;

-- مالک فقط ردیف خودش را می‌بیند؛ نوشتن از طریق تابع سرور
drop policy if exists finora_approval_thresholds_owner_select on public.finora_approval_thresholds;
create policy finora_approval_thresholds_owner_select on public.finora_approval_thresholds
  for select using (owner_id = auth.uid());

revoke all on public.finora_approval_thresholds from anon;
grant select on public.finora_approval_thresholds to authenticated;

-- ---------------------------------------------------------------------------
-- ۲) تأییدها — append-only، بدون UPDATE/DELETE
-- ---------------------------------------------------------------------------
create table if not exists public.finora_approvals (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null,
  company_id    text not null,
  voucher_id    text not null,
  operation     text not null check (operation in ('post','reverse')),
  approved_by   uuid not null,
  requested_by  uuid,
  amount        numeric not null,
  reason        text,
  created_at    timestamptz not null default now(),
  unique (owner_id, voucher_id, operation)
);

comment on table public.finora_approvals is
  'تأیید اسناد بالای آستانه. append-only: هیچ UPDATE/DELETE مجاز نیست.';

alter table public.finora_approvals enable row level security;

drop policy if exists finora_approvals_owner_select on public.finora_approvals;
create policy finora_approvals_owner_select on public.finora_approvals
  for select using (owner_id = auth.uid());

revoke all on public.finora_approvals from anon;
grant select on public.finora_approvals to authenticated;

create or replace function public.finora_approvals_immutable()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  raise exception 'FINORA_APPROVAL_IMMUTABLE: approvals are append-only';
end $$;

drop trigger if exists trg_finora_approvals_immutable on public.finora_approvals;
create trigger trg_finora_approvals_immutable
before update or delete on public.finora_approvals
for each row execute function public.finora_approvals_immutable();

-- ---------------------------------------------------------------------------
-- ۳) توابع تصمیم — قلب قاعده
-- ---------------------------------------------------------------------------

-- آستانهٔ مؤثر: اگر ردیف فعال نبود، صفر (=بدون الزام)
create or replace function public.finora_sod_threshold(p_owner uuid, p_company text, p_operation text)
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce((
    select t.threshold_amount
    from public.finora_approval_thresholds t
    where t.owner_id = p_owner
      and t.company_id = p_company
      and t.operation = p_operation
      and t.active = true
    limit 1
  ), 0);
$$;

-- آیا این سند به تأیید مستقل نیاز دارد؟
create or replace function public.finora_sod_required(p_owner uuid, p_company text, p_operation text, p_amount numeric)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select public.finora_sod_threshold(p_owner, p_company, p_operation) > 0
     and coalesce(p_amount, 0) >= public.finora_sod_threshold(p_owner, p_company, p_operation);
$$;

-- تأیید معتبر موجود است؟ (و توسط تنظیم‌کننده صادر نشده)
create or replace function public.finora_has_valid_approval(p_owner uuid, p_voucher_id text, p_operation text)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select exists (
    select 1
    from public.finora_approvals a
    join public.records v
      on v.owner_id = a.owner_id
     and v.collection = 'journalVouchers'
     and v.id = a.voucher_id
    where a.owner_id = p_owner
      and a.voucher_id = p_voucher_id
      and a.operation = p_operation
      -- تنظیم‌کننده نمی‌تواند تأییدکنندهٔ سند خودش باشد
      and a.approved_by is distinct from nullif(v.data->>'createdBy','')::uuid
  );
$$;

-- مبلغ سند برای سنجش آستانه
create or replace function public.finora_voucher_amount(p_owner uuid, p_voucher_id text)
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(nullif(v.data->>'totalDebit','')::numeric, 0)
  from public.records v
  where v.owner_id = p_owner and v.collection='journalVouchers' and v.id = p_voucher_id
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- ۴) ثبت تأیید — با سه محافظ
--    الف) تأییدکننده ≠ تنظیم‌کننده
--    ب) تأییدکننده باید کاربر فعال همان سازمان باشد
--    ج) سند باید وجود داشته باشد
-- ---------------------------------------------------------------------------
create or replace function public.finora_approve_voucher(p_voucher_id text, p_operation text, p_reason text default null)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_owner     uuid;   -- مالکِ خود سند (نه لزوماً تأییدکننده)
  v_company   text;
  v_created   uuid;
  v_amount    numeric;
  v_org       uuid;
  v_approver  record;
  v_row       public.finora_approvals;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_operation not in ('post','reverse') then
    raise exception 'FINORA_OPERATION_INVALID: %', p_operation;
  end if;

  -- دید بر اساس RLS است: تأییدکنندهٔ هم‌تیمی سند سازمان را می‌بیند ولی مالک آن نیست.
  select v.owner_id, coalesce(v.data->>'companyId',''), nullif(v.data->>'createdBy','')::uuid
    into v_owner, v_company, v_created
  from public.records v
  where v.collection = 'journalVouchers' and v.id = p_voucher_id
  limit 1;

  if v_owner is null or v_company is null then
    raise exception 'FINORA_VOUCHER_NOT_FOUND: %', p_voucher_id;
  end if;

  if v_created is not null and v_created = v_uid then
    raise exception 'FINORA_SOD_SELF_APPROVAL: تنظیم‌کننده نمی‌تواند سند خودش را تأیید کند';
  end if;

  -- نقش از profiles خوانده می‌شود (ساختار واقعی مخزن: role in (user,admin))
  select p.id, p.role into v_approver
  from public.profiles p
  where p.id = v_uid
  limit 1;

  if not found then
    raise exception 'FINORA_APPROVER_NOT_FOUND: %', v_uid;
  end if;
  if v_approver.role not in ('admin') then
    raise exception 'FINORA_APPROVER_ROLE_INSUFFICIENT: %', v_approver.role;
  end if;

  -- هر دو طرف باید در یک سازمان باشند (اگر مفهوم سازمان برایشان تعریف شده باشد)
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='profiles' and column_name='organization_id') then
    execute 'select o.organization_id from public.profiles o where o.id = $1' into v_org using v_created;
    if v_org is not null and not exists (
      select 1 from public.profiles o where o.organization_id = v_org and o.id = v_uid
    ) then
      raise exception 'FINORA_APPROVER_SCOPE_MISMATCH: سازمان تأییدکننده با تنظیم‌کننده یکی نیست';
    end if;
  end if;

  v_amount := public.finora_voucher_amount(v_owner, p_voucher_id);

  insert into public.finora_approvals(owner_id, company_id, voucher_id, operation, approved_by, requested_by, amount, reason)
  values (v_owner, v_company, p_voucher_id, p_operation, v_uid, v_created, v_amount, nullif(btrim(coalesce(p_reason,'')),''))
  on conflict (owner_id, voucher_id, operation) do update
    set reason = coalesce(excluded.reason, public.finora_approvals.reason)
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'voucherId', p_voucher_id,
    'operation', p_operation,
    'approvedBy', v_row.approved_by,
    'amount', v_row.amount
  );
end $$;

-- ---------------------------------------------------------------------------
-- ۵) دروازهٔ برگشت — اگر آستانه فعال باشد، برگشت بدون تأیید ممکن نیست
--    این تابع جایگزین finora_reverse_voucher نیست؛ جلوی آن می‌ایستد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_sod_gate_reversal(p_owner uuid, p_voucher_id text)
returns void
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_company text;
  v_amount  numeric;
begin
  select coalesce(v.data->>'companyId','') into v_company
  from public.records v
  where v.owner_id = p_owner and v.collection='journalVouchers' and v.id = p_voucher_id
  limit 1;

  if v_company is null then
    raise exception 'FINORA_VOUCHER_NOT_FOUND: %', p_voucher_id;
  end if;

  v_amount := public.finora_voucher_amount(p_owner, p_voucher_id);

  if public.finora_sod_required(p_owner, v_company, 'reverse', v_amount)
     and not public.finora_has_valid_approval(p_owner, p_voucher_id, 'reverse') then
    raise exception '%',
      public.finora_ledger_error('FINORA_SOD_APPROVAL_REQUIRED', p_voucher_id)
      using errcode = '42501';
  end if;
end $$;

-- نسخهٔ محافظت‌شدهٔ برگشت: دروازه را اجرا می‌کند و سپس به موتور R1 می‌سپارد.
-- هیچ منطق حسابداری ندارد؛ فقط پیش‌شرط اضافه می‌کند.
create or replace function public.finora_reverse_voucher_v2(p_voucher_id text, p_date text, p_reason text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  perform public.finora_sod_gate_reversal(v_uid, p_voucher_id);
  return public.finora_reverse_voucher(p_voucher_id, p_date, p_reason);
end $$;

-- ---------------------------------------------------------------------------
-- ۶) دسترسی
-- ---------------------------------------------------------------------------
revoke all on function public.finora_approvals_immutable() from public;
revoke all on function public.finora_sod_gate_reversal(uuid, text) from public;

grant execute on function public.finora_sod_threshold(uuid, text, text) to authenticated, service_role;
grant execute on function public.finora_sod_required(uuid, text, text, numeric) to authenticated, service_role;
grant execute on function public.finora_has_valid_approval(uuid, text, text) to authenticated, service_role;
grant execute on function public.finora_voucher_amount(uuid, text) to authenticated, service_role;
grant execute on function public.finora_approve_voucher(text, text, text) to authenticated, service_role;
grant execute on function public.finora_reverse_voucher_v2(text, text, text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_reverse_voucher_v2(text, text, text);
--   drop function if exists public.finora_sod_gate_reversal(uuid, text);
--   drop function if exists public.finora_approve_voucher(text, text, text);
--   drop function if exists public.finora_voucher_amount(uuid, text);
--   drop function if exists public.finora_has_valid_approval(uuid, text, text);
--   drop function if exists public.finora_sod_required(uuid, text, text, numeric);
--   drop function if exists public.finora_sod_threshold(uuid, text, text);
--   drop trigger if exists trg_finora_approvals_immutable on public.finora_approvals;
--   drop function if exists public.finora_approvals_immutable();
--   drop table if exists public.finora_approvals;
--   drop table if exists public.finora_approval_thresholds;
-- هیچ داده مالی در این مهاجرت نوشته یا تغییر داده نمی‌شود. `finora_reverse_voucher`
-- دست‌نخورده می‌ماند؛ فقط نسخهٔ v2 با پیش‌شرط SoD اضافه می‌شود.
-- ============================================================================
