-- ============================================================================
-- FINORA فاز ۵ — COGS خودکار: فروش، انبار و دفترکل در یک تراکنش
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   فاز ۴ موجودی را سمت سرور آورد، ولی فروش کالا هنوز بهای تمام‌شده را به
--   دفترکل نمی‌برد. یعنی سود ناخالص می‌توانست هر عددی باشد و هیچ سندی
--   نمی‌گفت «این بهای تمام‌شده از کدام حرکت انبار آمده».
--
-- تصمیم (ADR-013):
--   ۱) فروش، یک عملیات واحد است: حرکت انبار + سند فروش + سند بهای تمام‌شده،
--      همه در یک تراکنش. اگر یکی شکست بخورد، هیچ‌کدام نمی‌ماند.
--   ۲) بهای تمام‌شده از **همان** کاردکس فاز ۴ خوانده می‌شود، نه از ورودی کاربر.
--   ۳) حساب‌ها از کدینگ: ۱۱۰۳ موجودی کالا، ۵۱۰۱ بهای تمام‌شده.
--   ۴) idempotency: یک فاکتور، یک COGS.
--   ۵) فروش بیشتر از موجودی = خطا (بدون فروش منفی).
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) نقشهٔ حساب برای COGS (داده، نه کد)
-- ---------------------------------------------------------------------------
create table if not exists public.finora_cogs_account_map (
  owner_id     uuid not null,
  company_id   text not null,
  role         text not null,     -- inventory | cogs | sales
  account_code text not null,
  updated_at   timestamptz not null default now(),
  primary key (owner_id, company_id, role)
);

comment on table public.finora_cogs_account_map is
  'نقشهٔ حساب برای فروش کالا. پیش‌فرض‌ها بر کدینگ js/accounting-foundation.js: 1103 موجودی، 5101 COGS، 4101 فروش (گیت P05-b).';

alter table public.finora_cogs_account_map enable row level security;
drop policy if exists finora_cogs_account_map_owner on public.finora_cogs_account_map;
create policy finora_cogs_account_map_owner on public.finora_cogs_account_map
  for select using (owner_id = auth.uid());

-- ---------------------------------------------------------------------------
-- ۲) اعتبارسنجی کد حساب در کدینگ (موتور R1 خودش شماره را به شناسه تبدیل می‌کند)
-- ---------------------------------------------------------------------------
-- موتور R1 آرتیکل را با شناسهٔ رکورد حساب می‌شناسد، نه کد. این تابع کد را به
-- شناسه تبدیل می‌کند و اگر حساب در کدینگ نباشد صریح خطا می‌دهد (نه سند ناقص).
create or replace function public.finora_require_account(p_company text, p_code text)
returns text
language plpgsql stable security invoker set search_path = public
as $$
declare v_id text;
begin
  select a.id into v_id from public.records a
  where a.owner_id = auth.uid() and a.collection='accounts'
    and coalesce(a.data->>'code','') = p_code
    and coalesce(a.data->>'companyId','') = p_company
    and coalesce((a.data->>'active')::boolean, true)
    and coalesce((a.data->>'postingAllowed')::boolean, false)
  limit 1;
  if v_id is null then
    raise exception 'FINORA_ACCOUNT_MISSING: %', p_code;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- ۲ب) حلّ کد حساب: تنظیمات شرکت، وگرنه پیش‌فرض کدینگ استاندارد
-- ---------------------------------------------------------------------------
create or replace function public.finora_cogs_account(p_company text, p_role text)
returns text
language sql stable security invoker set search_path = public
as $$
  select coalesce(
    (select m.account_code from public.finora_cogs_account_map m
      where m.owner_id = auth.uid() and m.company_id = p_company and m.role = p_role limit 1),
    case p_role
      when 'inventory' then '1103'   -- موجودی کالا و مواد
      when 'cogs'      then '5101'   -- بهای تمام‌شده کالای فروش‌رفته
      when 'sales'     then '4101'   -- فروش / درآمد خدمات
      else null
    end
  );
$$;

-- ---------------------------------------------------------------------------
-- ۳) فروش کالا با بهای تمام‌شدهٔ خودکار
--    payload: { companyId, fiscalYearId, date, invoiceId, warehouseCode,
--               itemCode, qty, unitPrice, customerAccountCode }
-- ---------------------------------------------------------------------------
create or replace function public.finora_sale_with_cogs(p_payload jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_company text := p_payload->>'companyId';
  v_fy      text := p_payload->>'fiscalYearId';
  v_date    text := p_payload->>'date';
  v_inv     text := p_payload->>'invoiceId';
  v_wh      text := p_payload->>'warehouseCode';
  v_item    text := p_payload->>'itemCode';
  v_qty     numeric := nullif(p_payload->>'qty','')::numeric;
  v_price   numeric := nullif(p_payload->>'unitPrice','')::numeric;
  -- پیش‌فرض مشتری/دریافتنی: ۱۱۰۲ «حساب‌های دریافتنی» در کدینگ مخزن است؛
  -- ۱۱۰۴ «پیش‌پرداخت‌ها» است و استفاده از آن یک اشتباه حسابداری بود (گیت P09-m).
  v_cust    text := coalesce(p_payload->>'customerAccountCode','1102');
  v_inv_acc text;
  v_cogs_acc text;
  v_sale_acc text;
  v_pos     record;
  v_cogs    numeric;
  v_move    jsonb;
  v_sale_v  text;
  v_cogs_v  text;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if v_company is null then raise exception 'FINORA_COMPANY_REQUIRED'; end if;
  if v_fy is null then raise exception 'FINORA_FISCAL_YEAR_REQUIRED'; end if;
  if v_date is null or v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', coalesce(v_date,'null');
  end if;
  if v_inv is null then raise exception 'FINORA_INVOICE_REQUIRED'; end if;
  if coalesce(v_qty,0) <= 0 then raise exception 'FINORA_SALE_QTY_INVALID: %', coalesce(v_qty,0); end if;
  if coalesce(v_price,0) < 0 then raise exception 'FINORA_SALE_PRICE_INVALID: %', v_price; end if;

  -- idempotency: نشانهٔ ثبت قبلی، حرکت انبار با کلید حصاری است. حرکت و اسناد
  -- در یک تراکنش ساخته می‌شوند، پس وجود حرکت یعنی کل عملیات قبلاً انجام شده.
  if exists (select 1 from public.finora_stock_movements s
             where s.owner_id = v_uid and s.idempotency_key = 'sale:' || v_inv) then
    return jsonb_build_object('ok', true, 'duplicate', true, 'invoiceId', v_inv);
  end if;

  -- بهای تمام‌شده از کاردکس فاز ۴ (نه از ورودی کاربر)
  select p.qty, p.avg_cost into v_pos from public.finora_stock_position(v_wh, v_item) p;
  if coalesce(v_pos.qty,0) < v_qty then
    raise exception 'FINORA_STOCK_INSUFFICIENT: available % requested %', coalesce(v_pos.qty,0), v_qty;
  end if;
  v_cogs := round(v_qty * coalesce(v_pos.avg_cost,0), 6);
  if v_cogs <= 0 then
    raise exception 'FINORA_COGS_ZERO: no cost basis for % in %', v_item, v_wh;
  end if;

  -- هر سه حساب باید در کدینگ موجود و فعال باشند؛ وگرنه سند ناقص ساخته نمی‌شود
  v_inv_acc  := public.finora_require_account(v_company, public.finora_cogs_account(v_company, 'inventory'));
  v_cogs_acc := public.finora_require_account(v_company, public.finora_cogs_account(v_company, 'cogs'));
  v_sale_acc := public.finora_require_account(v_company, public.finora_cogs_account(v_company, 'sales'));
  v_cust     := public.finora_require_account(v_company, v_cust);

  -- ۱) حرکت انبار (از تابع فاز ۴؛ idempotent و با کنترل موجودی)
  v_move := public.finora_stock_move(jsonb_build_object(
    'warehouseCode', v_wh, 'itemCode', v_item, 'kind', 'out', 'qty', v_qty,
    'date', v_date, 'sourceType', 'sales_invoice', 'sourceId', v_inv,
    'idempotencyKey', 'sale:' || v_inv));
  if not coalesce((v_move->>'ok')::boolean, false) then
    raise exception 'FINORA_STOCK_MOVE_FAILED: %', v_move::text;
  end if;

  -- ۲) سند فروش: بدهکار حساب مشتری، بستانکار فروش
  v_sale_v := public.finora_post_event(jsonb_build_object(
    'eventId', 'sale:' || v_inv,
    'companyId', v_company, 'fiscalYearId', v_fy, 'date', v_date,
    'description', 'فروش کالا ' || v_item,
    -- sourceType باید از COGS متفاوت باشد: کلید idempotency موتور R1 روی
    -- sourceType+sourceId+version است و یکسان بودن آن، سند دوم را «تکرار» می‌کرد.
    'voucherType', 'sale', 'sourceType', 'sales_invoice', 'sourceId', v_inv, 'sourceVersion', 1,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_cust,   'debit', v_qty * v_price, 'credit', 0),
      jsonb_build_object('accountId', v_sale_acc, 'debit', 0, 'credit', v_qty * v_price))))->>'voucherId';

  -- ۳) سند بهای تمام‌شده: بدهکار COGS، بستانکار موجودی کالا
  v_cogs_v := public.finora_post_event(jsonb_build_object(
    'eventId', 'cogs:' || v_inv,
    'companyId', v_company, 'fiscalYearId', v_fy, 'date', v_date,
    'description', 'بهای تمام‌شدهٔ فروش ' || v_item,
    'voucherType', 'cogs', 'sourceType', 'sales_cogs', 'sourceId', v_inv, 'sourceVersion', 1,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_cogs_acc, 'debit', v_cogs, 'credit', 0),
      jsonb_build_object('accountId', v_inv_acc,  'debit', 0, 'credit', v_cogs))))->>'voucherId';

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'invoiceId', v_inv,
    'saleVoucherId', v_sale_v, 'cogsVoucherId', v_cogs_v,
    'cogs', v_cogs, 'avgCost', v_pos.avg_cost,
    'revenue', v_qty * v_price,
    'grossProfit', (v_qty * v_price) - v_cogs,
    'stockMovementId', v_move->>'movementId');
end $$;

-- ---------------------------------------------------------------------------
-- ۴) سود ناخالص یک دوره، از اسناد posted
-- ---------------------------------------------------------------------------
create or replace function public.finora_gross_profit(p_company text, p_from text, p_to text)
returns jsonb
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_sales_acc text := public.finora_cogs_account(p_company,'sales');
  v_cogs_acc  text := public.finora_cogs_account(p_company,'cogs');
  v_rev  numeric;
  v_cogs numeric;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select coalesce(sum(coalesce(nullif(l.data->>'credit','')::numeric,0)
                    - coalesce(nullif(l.data->>'debit','')::numeric,0)),0) into v_rev
  from public.records v
  join public.records l on l.owner_id=v.owner_id and l.collection='journalLines' and l.data->>'voucherId'=v.id
  join public.records a on a.owner_id=v.owner_id and a.collection='accounts' and a.id=l.data->>'accountId'
  where v.owner_id=v_uid and v.collection='journalVouchers' and v.data->>'status'='posted'
    and coalesce(v.data->>'companyId','')=p_company
    and coalesce(a.data->>'code','')=v_sales_acc
    and coalesce(v.data->>'date','') >= p_from and coalesce(v.data->>'date','') <= p_to;

  select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)
                    - coalesce(nullif(l.data->>'credit','')::numeric,0)),0) into v_cogs
  from public.records v
  join public.records l on l.owner_id=v.owner_id and l.collection='journalLines' and l.data->>'voucherId'=v.id
  join public.records a on a.owner_id=v.owner_id and a.collection='accounts' and a.id=l.data->>'accountId'
  where v.owner_id=v_uid and v.collection='journalVouchers' and v.data->>'status'='posted'
    and coalesce(v.data->>'companyId','')=p_company
    and coalesce(a.data->>'code','')=v_cogs_acc
    and coalesce(v.data->>'date','') >= p_from and coalesce(v.data->>'date','') <= p_to;

  return jsonb_build_object('ok',true,'revenue',v_rev,'cogs',v_cogs,
                            'grossProfit',v_rev - v_cogs,
                            'margin', case when v_rev = 0 then 0 else round((v_rev - v_cogs)/v_rev, 4) end);
end $$;

-- ---------------------------------------------------------------------------
-- ۵) دسترسی
-- ---------------------------------------------------------------------------
grant select on public.finora_cogs_account_map to authenticated, service_role;
grant execute on function public.finora_require_account(text, text) to authenticated, service_role;
grant execute on function public.finora_cogs_account(text, text) to authenticated, service_role;
grant execute on function public.finora_sale_with_cogs(jsonb) to authenticated, service_role;
grant execute on function public.finora_gross_profit(text, text, text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_gross_profit(text, text, text);
--   drop function if exists public.finora_sale_with_cogs(jsonb);
--   drop function if exists public.finora_cogs_account(text, text);
--   drop function if exists public.finora_require_account(text, text);
--   drop table if exists public.finora_cogs_account_map;
-- اسناد تولیدشده و حرکات انبار باقی می‌مانند و با finora_reverse_voucher / حرکت
-- معکوس برگشت می‌خورند (ADR-004).
-- ============================================================================
