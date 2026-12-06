-- ============================================================================
-- FINORA فاز ۶ — بستهٔ قانون نسخه‌دار: نرخ‌ها با تاریخ اعتبار، نه در کد
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   نرخ مالیات، آستانه‌ها و قاعدهٔ گرد کردن، اگر در کد یا در یک ردیف تنظیمات
--   «فعلی» باشند، با هر تغییر، گزارش‌های گذشته را عوض می‌کنند. یعنی سند ۱۴۰۴
--   با نرخ ۱۴۰۵ بازمحاسبه می‌شود و دیگر قابل دفاع نیست.
--
-- تصمیم (ADR-014):
--   ۱) پارامتر قانون در **بستهٔ نسخه‌دار** با تاریخ اعتبار شمسی نگه‌داری می‌شود.
--   ۲) حلّ پارامتر همیشه با تاریخ سند انجام می‌شود، هرگز «آخرین نسخه».
--   ۳) بسته پس از ثبت، تغییرناپذیر است (append-only)؛ تغییر = نسخهٔ جدید.
--   ۴) بازه‌های اعتبار نباید همپوشانی داشته باشند (قید در سطح دیتابیس).
--   ۵) هر بسته هش محتوا دارد تا محتوای تأییدشده با محتوای اجراشده یکی باشد.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) جدول بستهٔ قانون
-- ---------------------------------------------------------------------------
create table if not exists public.finora_law_packages (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null,
  company_id     text not null,
  code           text not null,             -- مثلاً vat / payroll / rounding
  version        int  not null,
  effective_from text not null,             -- شمسی 1405/01/01
  effective_to   text,                      -- null = باز
  payload        jsonb not null,            -- پارامترها
  content_hash   text not null,
  published_at   timestamptz not null default now(),
  note           text,
  unique (owner_id, company_id, code, version)
);

comment on table public.finora_law_packages is
  'بستهٔ قانون نسخه‌دار. حلّ پارامتر با تاریخ سند انجام می‌شود، نه با «آخرین نسخه» (گیت P06-c).';

alter table public.finora_law_packages enable row level security;
drop policy if exists finora_law_packages_owner on public.finora_law_packages;
create policy finora_law_packages_owner on public.finora_law_packages
  for select using (owner_id = auth.uid());
revoke all on public.finora_law_packages from anon;
grant select on public.finora_law_packages to authenticated;

-- ---------------------------------------------------------------------------
-- ۲) تغییرناپذیری بسته (نسخهٔ منتشرشده بازنویسی نمی‌شود)
-- ---------------------------------------------------------------------------
create or replace function public.finora_law_package_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'FINORA_LAW_PACKAGE_IMMUTABLE: publish a new version instead';
end $$;

drop trigger if exists finora_law_packages_no_update on public.finora_law_packages;
create trigger finora_law_packages_no_update
  before update or delete on public.finora_law_packages
  for each row execute function public.finora_law_package_immutable();

-- ---------------------------------------------------------------------------
-- ۳) ثبت نسخهٔ جدید — با کنترل همپوشانی
-- ---------------------------------------------------------------------------
create or replace function public.finora_law_publish(
  p_company text, p_code text, p_version int, p_from text, p_to text, p_payload jsonb, p_note text default null)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_hash text;
  v_id uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  if p_from is null or p_from !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', coalesce(p_from,'null');
  end if;
  if p_to is not null and p_to !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', p_to;
  end if;
  if p_to is not null and p_to < p_from then
    raise exception 'FINORA_LAW_RANGE_INVALID: to % before from %', p_to, p_from;
  end if;
  if p_payload is null or p_payload = '{}'::jsonb then
    raise exception 'FINORA_LAW_PAYLOAD_EMPTY';
  end if;

  if exists (select 1 from public.finora_law_packages p
             where p.owner_id = v_uid and p.company_id = p_company and p.code = p_code
               and p.version = p_version) then
    raise exception 'FINORA_LAW_VERSION_EXISTS: % version % already published', p_code, p_version;
  end if;

  -- همپوشانی دو بازه: [from,to] و [efrom,eto] هم‌پوشان‌اند اگر
  --   (to باز است یا efrom <= to) و (eto باز است یا from <= eto)
  -- نسخهٔ اول این تست را برعکس نوشته بود و بازهٔ باز همیشه «هم‌پوشان» دیده می‌شد.
  if exists (
    select 1 from public.finora_law_packages p
    where p.owner_id = v_uid and p.company_id = p_company and p.code = p_code
      and (p_to is null or p.effective_from <= p_to)
      and (p.effective_to is null or p_from <= p.effective_to)
  ) then
    raise exception 'FINORA_LAW_OVERLAP: % % overlaps an existing version', p_code, p_from;
  end if;

  v_hash := md5(p_payload::text);

  insert into public.finora_law_packages(owner_id, company_id, code, version, effective_from, effective_to, payload, content_hash, note)
  values (v_uid, p_company, p_code, p_version, p_from, p_to, p_payload, v_hash, p_note)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'packageId', v_id, 'contentHash', v_hash);
end $$;

-- ---------------------------------------------------------------------------
-- ۴) حلّ بستهٔ معتبر در یک تاریخ (هرگز «آخرین نسخه»)
-- ---------------------------------------------------------------------------
create or replace function public.finora_law_package_at(p_company text, p_code text, p_date text)
returns uuid
language sql stable security invoker set search_path = public
as $$
  select p.id from public.finora_law_packages p
  where p.owner_id = auth.uid() and p.company_id = p_company and p.code = p_code
    and p.effective_from <= p_date
    and coalesce(p.effective_to, '9999/12/29') >= p_date
  order by p.effective_from desc, p.version desc
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- ۵) حلّ یک پارامتر در یک تاریخ
-- ---------------------------------------------------------------------------
create or replace function public.finora_law_param(p_company text, p_code text, p_date text, p_key text)
returns numeric
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_id uuid;
  v_val text;
begin
  v_id := public.finora_law_package_at(p_company, p_code, p_date);
  if v_id is null then
    raise exception 'FINORA_LAW_NOT_EFFECTIVE: % has no version covering %', p_code, p_date;
  end if;

  select p.payload->>p_key into v_val from public.finora_law_packages p where p.id = v_id;
  if v_val is null then
    raise exception 'FINORA_LAW_PARAM_MISSING: % in % at %', p_key, p_code, p_date;
  end if;

  return v_val::numeric;
end $$;

-- ---------------------------------------------------------------------------
-- ۶) فهرست نسخه‌ها برای بازرسی
-- ---------------------------------------------------------------------------
create or replace function public.finora_law_history(p_company text, p_code text)
returns table(version int, effective_from text, effective_to text, content_hash text, published_at timestamptz)
language sql stable security invoker set search_path = public
as $$
  select p.version, p.effective_from, p.effective_to, p.content_hash, p.published_at
  from public.finora_law_packages p
  where p.owner_id = auth.uid() and p.company_id = p_company and p.code = p_code
  order by p.effective_from, p.version;
$$;

-- ---------------------------------------------------------------------------
-- ۷) دسترسی
-- ---------------------------------------------------------------------------
grant execute on function public.finora_law_publish(text, text, int, text, text, jsonb, text) to authenticated, service_role;
grant execute on function public.finora_law_package_at(text, text, text) to authenticated, service_role;
grant execute on function public.finora_law_param(text, text, text, text) to authenticated, service_role;
grant execute on function public.finora_law_history(text, text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_law_history(text, text);
--   drop function if exists public.finora_law_param(text, text, text, text);
--   drop function if exists public.finora_law_package_at(text, text, text);
--   drop function if exists public.finora_law_publish(text, text, int, text, text, jsonb, text);
--   drop trigger if exists finora_law_packages_no_update on public.finora_law_packages;
--   drop function if exists public.finora_law_package_immutable();
--   drop table if exists public.finora_law_packages;
-- هیچ سندی تغییر نمی‌کند؛ اسنادی که با نسخهٔ قبلی محاسبه شده‌اند معتبر می‌مانند.
-- ============================================================================
