-- ============================================================================
-- FINORA فاز ۹ — صورت‌های مالی و drill-down
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   تراز آزمایشی، ترازنامه و سود و زیان وجود نداشت. تنها راه، جمع‌زدن دستی
--   اسناد در مرورگر بود؛ نتیجه: عددی که نه قابل تأیید بود، نه قابل ردیابی.
--   هیچ drill-down هم نبود: از عدد گزارش نمی‌شد به سند رسید.
--
-- تصمیم (ADR-017):
--   ۱) همهٔ گزارش‌ها فقط از آرتیکل‌های **posted** ساخته می‌شوند.
--   ۲) ترازنامه در هر تاریخ، تراز است یا خطا می‌دهد (کنترل حسابداری).
--   ۳) هر عدد قابل drill-down به فهرست اسناد همان حساب است.
--   ۴) دستهٔ حساب از کدینگ خوانده می‌شود (کلاس ۱..۶)، نه از کد حدسی.
--   ۵) گزارش، وضعیت را تغییر نمی‌دهد (stable).
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) تراز آزمایشی
-- ---------------------------------------------------------------------------
create or replace function public.finora_trial_balance(p_company text, p_as_of text)
returns table(account_code text, account_title text, class_code text, nature text,
              debit numeric, credit numeric, balance numeric)
language sql stable security invoker set search_path = public
as $$
  with lines as (
    select coalesce(a.data->>'code','') as code,
           coalesce(a.data->>'title','') as title,
           coalesce(a.data->>'nature', 'debit') as nature,
           left(coalesce(a.data->>'code',''), 1) as cls,
           coalesce(nullif(l.data->>'debit','')::numeric, 0) as d,
           coalesce(nullif(l.data->>'credit','')::numeric, 0) as c
    from public.records v
    join public.records l on l.owner_id = v.owner_id and l.collection='journalLines'
                         and l.data->>'voucherId' = v.id
    join public.records a on a.owner_id = v.owner_id and a.collection='accounts'
                         and a.id = l.data->>'accountId'
    where v.owner_id = auth.uid() and v.collection='journalVouchers'
      and v.data->>'status' = 'posted'
      and coalesce(v.data->>'companyId','') = p_company
      and (p_as_of is null or coalesce(v.data->>'date','') <= p_as_of)
  )
  select code, max(title), max(cls), max(nature), sum(d), sum(c), sum(d) - sum(c)
  from lines
  group by code
  having sum(d) <> 0 or sum(c) <> 0
  order by code;
$$;

-- ---------------------------------------------------------------------------
-- ۲) ترازنامه در یک تاریخ (با کنترل تراز)
-- ---------------------------------------------------------------------------
create or replace function public.finora_balance_sheet(p_company text, p_as_of text)
returns jsonb
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_assets numeric;
  v_liabilities numeric;
  v_equity numeric;
  v_pl numeric;
  v_rows jsonb;
  v_total_debit numeric;
  v_total_credit numeric;
begin
  if auth.uid() is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select coalesce(sum(case when left(t.account_code,1)='1' then t.balance end),0),
         coalesce(sum(case when left(t.account_code,1)='2' then t.balance end),0),
         coalesce(sum(case when left(t.account_code,1)='3' then t.balance end),0),
         coalesce(sum(case when left(t.account_code,1) in ('4','5','6') then t.balance end),0),
         coalesce(sum(t.debit),0), coalesce(sum(t.credit),0)
    into v_assets, v_liabilities, v_equity, v_pl, v_total_debit, v_total_credit
  from public.finora_trial_balance(p_company, p_as_of) t;

  -- ترازنامه با «سود و زیان دوره» بسته می‌شود؛ اگر تراز نبود، خطا نه عدد آرام
  if round(v_total_debit, 2) <> round(v_total_credit, 2) then
    raise exception 'FINORA_TRIAL_BALANCE_NOT_BALANCED: debit % vs credit %', v_total_debit, v_total_credit;
  end if;

  v_rows := (
    select coalesce(jsonb_agg(jsonb_build_object(
      'code', t.account_code, 'title', t.account_title,
      'class', t.class_code, 'balance', t.balance) order by t.account_code), '[]'::jsonb)
    from public.finora_trial_balance(p_company, p_as_of) t
  );

  return jsonb_build_object(
    'ok', true, 'asOf', p_as_of,
    -- علامت: تراز آزمایشی «بدهکار − بستانکار» است. دارایی ماهیت بدهکار دارد، پس
    -- مانده‌اش از قبل مثبت است؛ بدهی/سرمایه/درآمد ماهیت بستانکار دارند و منفی
    -- می‌آیند، پس برای نمایش مثبت، علامتشان برگردانده می‌شود (گیت P09-c).
    'assets', v_assets,
    'liabilities', -v_liabilities,
    'equity', -v_equity,
    'profitLoss', -v_pl,
    'liabilitiesAndEquity', -(v_liabilities + v_equity + v_pl),
    'balanced', round(v_assets, 2) = round(-(v_liabilities + v_equity + v_pl), 2),
    'accounts', v_rows);
end $$;

-- ---------------------------------------------------------------------------
-- ۳) سود و زیان یک دوره
-- ---------------------------------------------------------------------------
create or replace function public.finora_income_statement(p_company text, p_from text, p_to text)
returns jsonb
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_revenue numeric;
  v_cogs numeric;
  v_expense numeric;
  v_rows jsonb;
begin
  if auth.uid() is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  -- تفکیک دوره: تراز تا پایان دوره منهای تراز تا روز قبل شروع دوره.
  -- (نسخهٔ اول یک بلوک اضافی داشت که مقدارش بلافاصله بازنویسی می‌شد و خواننده را
  --  گمراه می‌کرد؛ حذف شد.)
  select coalesce(sum(case when left(t.account_code,1)='4' then -t.balance end),0),
         coalesce(sum(case when left(t.account_code,2)='51' then t.balance end),0),
         coalesce(sum(case when left(t.account_code,1)='6' then t.balance end),0)
    into v_revenue, v_cogs, v_expense
  from (
    select b.account_code, b.balance - coalesce(p.balance, 0) as balance
    from public.finora_trial_balance(p_company, p_to) b
    left join public.finora_trial_balance(p_company, public.finora_prev_day(p_from)) p
           on p.account_code = b.account_code
  ) t;

  v_rows := (
    select coalesce(jsonb_agg(jsonb_build_object('code', account_code, 'title', account_title, 'amount', balance) order by account_code), '[]'::jsonb)
    from (
      select b.account_code, b.account_title, b.balance - coalesce(p.balance,0) as balance
      from public.finora_trial_balance(p_company, p_to) b
      left join public.finora_trial_balance(p_company, public.finora_prev_day(p_from)) p on p.account_code = b.account_code
      where left(b.account_code,1) in ('4','5','6')
    ) x
  );

  return jsonb_build_object('ok', true, 'from', p_from, 'to', p_to,
    'revenue', v_revenue, 'cogs', v_cogs,
    'grossProfit', v_revenue - v_cogs,
    'expenses', v_expense,
    'netProfit', v_revenue - v_cogs - v_expense,
    'accounts', v_rows);
end $$;

-- ---------------------------------------------------------------------------
-- ۴) drill-down: از عدد گزارش به سند
-- ---------------------------------------------------------------------------
create or replace function public.finora_drilldown(p_company text, p_account_code text, p_from text, p_to text)
returns table(voucher_id text, number text, v_date text, description text,
              debit numeric, credit numeric, source_type text, source_id text, status text)
language sql stable security invoker set search_path = public
as $$
  select v.id, coalesce(v.data->>'number',''), coalesce(v.data->>'date',''),
         coalesce(v.data->>'description',''),
         coalesce(nullif(l.data->>'debit','')::numeric,0),
         coalesce(nullif(l.data->>'credit','')::numeric,0),
         coalesce(v.data->>'sourceType',''), coalesce(v.data->>'sourceId',''),
         coalesce(v.data->>'status','')
  from public.records v
  join public.records l on l.owner_id = v.owner_id and l.collection='journalLines'
                       and l.data->>'voucherId' = v.id
  join public.records a on a.owner_id = v.owner_id and a.collection='accounts'
                       and a.id = l.data->>'accountId'
  where v.owner_id = auth.uid() and v.collection='journalVouchers'
    and v.data->>'status' = 'posted'
    and coalesce(v.data->>'companyId','') = p_company
    and coalesce(a.data->>'code','') = p_account_code
    and (p_from is null or coalesce(v.data->>'date','') >= p_from)
    and (p_to is null or coalesce(v.data->>'date','') <= p_to)
  order by coalesce(v.data->>'date',''), coalesce(v.data->>'number','');
$$;

-- ---------------------------------------------------------------------------
-- ۵) تاریخ شمسی قبلی (بدون وابستگی به تقویم)
-- ---------------------------------------------------------------------------
create or replace function public.finora_prev_day(p_date text)
returns text
language plpgsql immutable set search_path = public
as $$
declare
  y int; m int; d int; pm int; pd int;
begin
  if p_date is null then return null; end if;
  y := split_part(p_date,'/',1)::int;
  m := split_part(p_date,'/',2)::int;
  d := split_part(p_date,'/',3)::int;
  if d > 1 then return format('%s/%s/%s', lpad(y::text,4,'0'), lpad(m::text,2,'0'), lpad((d-1)::text,2,'0')); end if;
  pm := case when m = 1 then 12 else m - 1 end;
  pd := case when pm <= 6 then 31 else 30 end;
  return format('%s/%s/%s', lpad((case when m = 1 then y-1 else y end)::text,4,'0'),
                           lpad(pm::text,2,'0'), lpad(pd::text,2,'0'));
end $$;

-- ---------------------------------------------------------------------------
-- ۶) دسترسی
-- ---------------------------------------------------------------------------
grant execute on function public.finora_prev_day(text) to authenticated, service_role;
grant execute on function public.finora_trial_balance(text, text) to authenticated, service_role;
grant execute on function public.finora_balance_sheet(text, text) to authenticated, service_role;
grant execute on function public.finora_income_statement(text, text, text) to authenticated, service_role;
grant execute on function public.finora_drilldown(text, text, text, text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_drilldown(text, text, text, text);
--   drop function if exists public.finora_income_statement(text, text, text);
--   drop function if exists public.finora_balance_sheet(text, text);
--   drop function if exists public.finora_trial_balance(text, text);
--   drop function if exists public.finora_prev_day(text);
-- هیچ داده‌ای تغییر نمی‌کند؛ گزارش‌ها فقط خواندنی‌اند.
-- ============================================================================
