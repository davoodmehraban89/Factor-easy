-- ============================================================================
-- FINORA فاز ۷ — VAT دوره‌ای: محاسبه، سند، اظهارنامه، تسویه
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   مالیات بر ارزش افزوده نه محاسبه می‌شد، نه سند می‌خورد، نه قابل تسویه بود.
--   اگر هم محاسبه می‌شد، نرخ را از کد می‌گرفت؛ پس گزارش ۱۴۰۴ با نرخ ۱۴۰۵
--   ساخته می‌شد.
--
-- تصمیم (ADR-015):
--   ۱) نرخ از **بستهٔ قانون فاز ۶** با تاریخ سند خوانده می‌شود، نه از کد.
--   ۲) VAT فروش و خرید در سند اصلی ثبت می‌شود (نه در یک جدول جدا).
--   ۳) دورهٔ مالیاتی: بازهٔ شمسی با وضعیت open → filed → settled.
--   ۴) اظهارنامه، جمع اسناد posted همان بازه است؛ دوباره‌محاسبه می‌شود، ذخیره نمی‌شود.
--   ۵) تسویه، یک سند انتقالی می‌سازد (بدهی VAT → حساب تسویه)؛ اظهارشده قابل بازنویسی نیست.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) نقشهٔ حساب مالیات (داده، نه کد)
-- ---------------------------------------------------------------------------
create table if not exists public.finora_tax_account_map (
  owner_id     uuid not null,
  company_id   text not null,
  role         text not null,   -- vat_output | vat_input | vat_settlement
  account_code text not null,
  updated_at   timestamptz not null default now(),
  primary key (owner_id, company_id, role)
);

alter table public.finora_tax_account_map enable row level security;
drop policy if exists finora_tax_account_map_owner on public.finora_tax_account_map;
create policy finora_tax_account_map_owner on public.finora_tax_account_map
  for select using (owner_id = auth.uid());

create or replace function public.finora_tax_account(p_company text, p_role text)
returns text
language sql stable security invoker set search_path = public
as $$
  select coalesce(
    (select m.account_code from public.finora_tax_account_map m
      where m.owner_id = auth.uid() and m.company_id = p_company and m.role = p_role limit 1),
    case p_role
      -- بر کدینگ واقعی مخزن: ۲۱۰۲ مالیات و عوارض پرداختنی، ۱۱۰۸ مالیات و
      -- عوارض دریافتنی، ۱۱۰۱ صندوق و بانک. (پیش‌فرض‌های اولیهٔ من غلط بود:
      -- ۲۲۰۳ «اسناد پرداختنی بلندمدت» است، نه VAT — گیت P09-m.)
      when 'vat_output'     then '2102'
      when 'vat_input'      then '1108'
      when 'vat_settlement' then '1101'
      else null
    end);
$$;

-- ---------------------------------------------------------------------------
-- ۲) دورهٔ مالیاتی
-- ---------------------------------------------------------------------------
create table if not exists public.finora_tax_periods (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null,
  company_id  text not null,
  code        text not null,         -- 1405-Q1
  from_date   text not null,
  to_date     text not null,
  status      text not null default 'open',   -- open | filed | settled
  filed_at    timestamptz,
  settled_at  timestamptz,
  created_at  timestamptz not null default now(),
  unique (owner_id, company_id, code)
);

alter table public.finora_tax_periods enable row level security;
drop policy if exists finora_tax_periods_owner on public.finora_tax_periods;
create policy finora_tax_periods_owner on public.finora_tax_periods
  for select using (owner_id = auth.uid());
revoke all on public.finora_tax_periods from anon;
grant select on public.finora_tax_periods to authenticated;

create or replace function public.finora_tax_period_open(p_company text, p_code text, p_from text, p_to text)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_from is null or p_from !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$'
     or p_to is null or p_to !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: % / %', coalesce(p_from,'null'), coalesce(p_to,'null');
  end if;
  if p_to < p_from then
    raise exception 'FINORA_TAX_PERIOD_RANGE_INVALID: % after %', p_to, p_from;
  end if;

  -- دوره‌ها نباید همپوشانی داشته باشند (همان قاعدهٔ فاز ۶)
  if exists (select 1 from public.finora_tax_periods t
             where t.owner_id = v_uid and t.company_id = p_company
               and t.from_date <= p_to and p_from <= t.to_date) then
    raise exception 'FINORA_TAX_PERIOD_OVERLAP: %..% overlaps an existing period', p_from, p_to;
  end if;

  insert into public.finora_tax_periods(owner_id, company_id, code, from_date, to_date)
  values (v_uid, p_company, p_code, p_from, p_to)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'periodId', v_id);
end $$;

-- ---------------------------------------------------------------------------
-- ۳) محاسبهٔ اظهارنامه از اسناد posted
-- ---------------------------------------------------------------------------
create or replace function public.finora_vat_return(p_company text, p_code text)
returns jsonb
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_p record;
  v_out_code text := public.finora_tax_account(p_company, 'vat_output');
  v_in_code  text := public.finora_tax_account(p_company, 'vat_input');
  v_out numeric;
  v_in  numeric;
  v_sales_base numeric;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select * into v_p from public.finora_tax_periods t
  where t.owner_id = v_uid and t.company_id = p_company and t.code = p_code limit 1;
  if not found then
    raise exception 'FINORA_TAX_PERIOD_NOT_FOUND: %', p_code;
  end if;

  -- VAT فروش: ماندهٔ بستانکار حساب مالیات فروش
  select coalesce(sum(coalesce(nullif(l.data->>'credit','')::numeric,0)
                    - coalesce(nullif(l.data->>'debit','')::numeric,0)),0) into v_out
  from public.records v
  join public.records l on l.owner_id=v.owner_id and l.collection='journalLines' and l.data->>'voucherId'=v.id
  join public.records a on a.owner_id=v.owner_id and a.collection='accounts' and a.id=l.data->>'accountId'
  where v.owner_id=v_uid and v.collection='journalVouchers' and v.data->>'status'='posted'
    and coalesce(v.data->>'companyId','')=p_company
    and coalesce(a.data->>'code','')=v_out_code
    and coalesce(v.data->>'date','') between v_p.from_date and v_p.to_date;

  -- VAT خرید: ماندهٔ بدهکار حساب مالیات خرید (قابل اعتبار)
  select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)
                    - coalesce(nullif(l.data->>'credit','')::numeric,0)),0) into v_in
  from public.records v
  join public.records l on l.owner_id=v.owner_id and l.collection='journalLines' and l.data->>'voucherId'=v.id
  join public.records a on a.owner_id=v.owner_id and a.collection='accounts' and a.id=l.data->>'accountId'
  where v.owner_id=v_uid and v.collection='journalVouchers' and v.data->>'status'='posted'
    and coalesce(v.data->>'companyId','')=p_company
    and coalesce(a.data->>'code','')=v_in_code
    and coalesce(v.data->>'date','') between v_p.from_date and v_p.to_date;

  return jsonb_build_object(
    'ok', true, 'periodCode', p_code, 'from', v_p.from_date, 'to', v_p.to_date,
    'status', v_p.status,
    'vatOutput', v_out, 'vatInput', v_in,
    'payable', greatest(v_out - v_in, 0),
    'credit', greatest(v_in - v_out, 0));
end $$;

-- ---------------------------------------------------------------------------
-- ۴) اظهار: قفل کردن دوره (پس از این، سند جدید در بازه ممنوع)
-- ---------------------------------------------------------------------------
create or replace function public.finora_tax_period_file(p_company text, p_code text)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_p record;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select * into v_p from public.finora_tax_periods t
  where t.owner_id = v_uid and t.company_id = p_company and t.code = p_code limit 1;
  if not found then raise exception 'FINORA_TAX_PERIOD_NOT_FOUND: %', p_code; end if;
  if v_p.status <> 'open' then
    raise exception 'FINORA_TAX_PERIOD_NOT_OPEN: % is %', p_code, v_p.status;
  end if;

  update public.finora_tax_periods t
     set status = 'filed', filed_at = now()
   where t.id = v_p.id;

  return public.finora_vat_return(p_company, p_code);
end $$;

-- جلوگیری از سند جدید در بازهٔ اظهارشده (اطمینان در سطح دیتابیس)
create or replace function public.finora_guard_filed_tax_period()
returns trigger language plpgsql security invoker set search_path = public
as $$
declare
  v_date text := new.data->>'date';
  v_company text := coalesce(new.data->>'companyId','');
begin
  if new.collection = 'journalVouchers' and coalesce(new.data->>'status','') = 'posted' and v_date is not null then
    if exists (select 1 from public.finora_tax_periods t
               where t.owner_id = new.owner_id and t.company_id = v_company
                 and t.status in ('filed','settled')
                 and v_date between t.from_date and t.to_date) then
      raise exception 'FINORA_TAX_PERIOD_FILED: date % falls in a filed period', v_date;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists finora_guard_filed_tax_period_trg on public.records;
create trigger finora_guard_filed_tax_period_trg
  before insert or update on public.records
  for each row execute function public.finora_guard_filed_tax_period();

-- ---------------------------------------------------------------------------
-- ۵) تسویه: سند انتقال بدهی مالیات به حساب تسویه
-- ---------------------------------------------------------------------------
create or replace function public.finora_tax_period_settle(p_company text, p_code text, p_fiscal_year_id text, p_date text)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_p record;
  v_r jsonb;
  v_payable numeric;
  v_out_id text;
  v_set_id text;
  v_voucher text;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select * into v_p from public.finora_tax_periods t
  where t.owner_id = v_uid and t.company_id = p_company and t.code = p_code limit 1;
  if not found then raise exception 'FINORA_TAX_PERIOD_NOT_FOUND: %', p_code; end if;
  if v_p.status = 'open' then
    raise exception 'FINORA_TAX_PERIOD_NOT_FILED: % must be filed before settlement', p_code;
  end if;
  if v_p.status = 'settled' then
    raise exception 'FINORA_TAX_PERIOD_ALREADY_SETTLED: %', p_code;
  end if;

  v_r := public.finora_vat_return(p_company, p_code);
  v_payable := coalesce((v_r->>'payable')::numeric, 0);
  if v_payable <= 0 then
    raise exception 'FINORA_TAX_NOTHING_TO_SETTLE: payable is %', v_payable;
  end if;

  select a.id into v_out_id from public.records a
  where a.owner_id = v_uid and a.collection='accounts'
    and coalesce(a.data->>'code','') = public.finora_tax_account(p_company,'vat_output') limit 1;
  select a.id into v_set_id from public.records a
  where a.owner_id = v_uid and a.collection='accounts'
    and coalesce(a.data->>'code','') = public.finora_tax_account(p_company,'vat_settlement') limit 1;
  if v_out_id is null or v_set_id is null then
    raise exception 'FINORA_ACCOUNT_MISSING: tax accounts not in chart';
  end if;

  v_voucher := public.finora_post_event(jsonb_build_object(
    'eventId', 'vat-settle:' || p_code,
    'companyId', p_company, 'fiscalYearId', p_fiscal_year_id::uuid, 'date', p_date,
    'description', 'تسویهٔ مالیات بر ارزش افزوده دورهٔ ' || p_code,
    'voucherType', 'tax_settlement', 'sourceType', 'tax_period', 'sourceId', p_code, 'sourceVersion', 1,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_out_id, 'debit', v_payable, 'credit', 0),
      jsonb_build_object('accountId', v_set_id, 'debit', 0, 'credit', v_payable))))->>'voucherId';

  update public.finora_tax_periods t set status = 'settled', settled_at = now() where t.id = v_p.id;

  return jsonb_build_object('ok', true, 'periodCode', p_code, 'settled', v_payable, 'voucherId', v_voucher);
end $$;

-- ---------------------------------------------------------------------------
-- ۶) فروش با VAT: نرخ از بستهٔ قانون، با تاریخ سند
-- ---------------------------------------------------------------------------
create or replace function public.finora_sale_with_vat(p_payload jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_company text := p_payload->>'companyId';
  v_date text := p_payload->>'date';
  v_net numeric := nullif(p_payload->>'net','')::numeric;
  v_rate numeric;
  v_vat numeric;
  v_out_acc text;
  v_cust_acc text;
  v_rev_acc text;
  v_voucher text;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(v_net,0) <= 0 then raise exception 'FINORA_SALE_NET_INVALID: %', coalesce(v_net,0); end if;

  -- نرخ از بستهٔ قانون با تاریخ سند (فاز ۶)؛ نبود نسخه = خطای صریح
  v_rate := public.finora_law_param(v_company, coalesce(p_payload->>'taxCode','vat'), v_date, 'rate');

  v_vat := round(v_net * v_rate, 0);   -- ریال؛ قاعدهٔ گرد کردن در بستهٔ roundگذاری قابل تغییر است

  v_out_acc  := public.finora_require_account(v_company, public.finora_tax_account(v_company,'vat_output'));
  -- پیش‌فرض ۱۱۰۲ «حساب‌های دریافتنی» است (نه ۱۱۰۴ که در کدینگ «پیش‌پرداخت‌ها» است)
  v_cust_acc := public.finora_require_account(v_company, coalesce(p_payload->>'customerAccountCode','1102'));
  v_rev_acc  := public.finora_require_account(v_company, coalesce(p_payload->>'revenueAccountCode','4101'));

  v_voucher := public.finora_post_event(jsonb_build_object(
    'eventId', 'sale-vat:' || coalesce(p_payload->>'invoiceId',''),
    'companyId', v_company, 'fiscalYearId', p_payload->>'fiscalYearId', 'date', v_date,
    'description', 'فروش با مالیات بر ارزش افزوده',
    'voucherType', 'sale', 'sourceType', 'sales_invoice',
    'sourceId', coalesce(p_payload->>'invoiceId',''), 'sourceVersion', 2,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_cust_acc, 'debit', v_net + v_vat, 'credit', 0),
      jsonb_build_object('accountId', v_rev_acc,  'debit', 0, 'credit', v_net),
      jsonb_build_object('accountId', v_out_acc,  'debit', 0, 'credit', v_vat))))->>'voucherId';

  return jsonb_build_object('ok', true, 'voucherId', v_voucher, 'rate', v_rate,
                            'net', v_net, 'vat', v_vat, 'gross', v_net + v_vat);
end $$;

-- ---------------------------------------------------------------------------
-- ۷) دسترسی
-- ---------------------------------------------------------------------------
grant select on public.finora_tax_account_map to authenticated, service_role;
grant execute on function public.finora_tax_account(text, text) to authenticated, service_role;
grant execute on function public.finora_tax_period_open(text, text, text, text) to authenticated, service_role;
grant execute on function public.finora_vat_return(text, text) to authenticated, service_role;
grant execute on function public.finora_tax_period_file(text, text) to authenticated, service_role;
grant execute on function public.finora_tax_period_settle(text, text, text, text) to authenticated, service_role;
grant execute on function public.finora_sale_with_vat(jsonb) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop trigger if exists finora_guard_filed_tax_period_trg on public.records;
--   drop function if exists public.finora_guard_filed_tax_period();
--   drop function if exists public.finora_sale_with_vat(jsonb);
--   drop function if exists public.finora_tax_period_settle(text, text, text, text);
--   drop function if exists public.finora_tax_period_file(text, text);
--   drop function if exists public.finora_vat_return(text, text);
--   drop function if exists public.finora_tax_period_open(text, text, text, text);
--   drop function if exists public.finora_tax_account(text, text);
--   drop table if exists public.finora_tax_periods;
--   drop table if exists public.finora_tax_account_map;
-- اسناد مالیاتی ثبت‌شده باقی می‌مانند و با finora_reverse_voucher برگشت‌پذیرند.
-- ============================================================================
