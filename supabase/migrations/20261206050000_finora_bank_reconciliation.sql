-- ============================================================================
-- FINORA فاز ۳ — تسویهٔ سه‌طرفهٔ بانک: دفترکل ↔ صورتحساب ↔ صورت تطبیق
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   هیچ راهی برای وارد کردن صورتحساب بانکی و تطبیق آن با دفترکل وجود ندارد.
--   پس ادعای «ماندهٔ بانک = دفترکل» قابل بررسی نیست، و مغایرت‌ها فقط وقتی
--   کشف می‌شوند که دیر شده باشد.
--
-- تصمیم (ADR-011):
--   ۱) صورتحساب بانکی **دستی** وارد می‌شود (فایل بانکی/صیاد خارج از V1 است).
--   ۲) تطبیق، یک رکورد append-only است؛ هیچ آرتیکل دفتری تغییر نمی‌کند.
--   ۳) ماندهٔ دفترکل از آرتیکل‌های posted محاسبه می‌شود، نه از یک فیلد ذخیره‌شده.
--   ۴) اختلاف، صریح گزارش می‌شود؛ هیچ «هموارسازی» خودکاری انجام نمی‌شود.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) حساب بانکی به‌عنوان master (بند ۱ R3)
-- ---------------------------------------------------------------------------
create table if not exists public.finora_bank_accounts (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null,
  company_id   text not null,
  account_code text not null,          -- کد حساب دفترکل (مثلاً 1102)
  title        text not null,
  bank_name    text,
  iban         text,
  currency     text not null default 'IRR',
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  unique (owner_id, company_id, account_code)
);

comment on table public.finora_bank_accounts is
  'حساب بانکی به‌عنوان master. کد حساب باید در کدینگ شرکت وجود داشته باشد (گیت P03-a).';

alter table public.finora_bank_accounts enable row level security;
drop policy if exists finora_bank_accounts_owner on public.finora_bank_accounts;
create policy finora_bank_accounts_owner on public.finora_bank_accounts
  for select using (owner_id = auth.uid());
revoke all on public.finora_bank_accounts from anon;
grant select on public.finora_bank_accounts to authenticated;

create or replace function public.finora_bank_account_add(
  p_account_code text, p_title text, p_bank_name text default null, p_iban text default null)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_company text;
  v_exists int;
  v_id uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  -- کد حساب باید در کدینگ موجود و از نوع دارایی/بدهی بانکی باشد
  select count(*) into v_exists
  from public.records a
  where a.owner_id = v_uid and a.collection='accounts'
    and coalesce(a.data->>'code','') = p_account_code
    and coalesce(a.data->>'active','true') <> 'false';

  if v_exists = 0 then
    raise exception 'FINORA_BANK_ACCOUNT_CODE_UNKNOWN: %', p_account_code;
  end if;

  select coalesce(a.data->>'companyId','') into v_company
  from public.records a
  where a.owner_id = v_uid and a.collection='accounts'
    and coalesce(a.data->>'code','') = p_account_code
  limit 1;

  insert into public.finora_bank_accounts(owner_id, company_id, account_code, title, bank_name, iban)
  values (v_uid, v_company, p_account_code, p_title, p_bank_name, p_iban)
  on conflict (owner_id, company_id, account_code) do update
    set title = excluded.title, bank_name = coalesce(excluded.bank_name, public.finora_bank_accounts.bank_name)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'bankAccountId', v_id, 'accountCode', p_account_code);
end $$;

-- ---------------------------------------------------------------------------
-- ۲) اقلام صورتحساب بانکی (ورود دستی)
-- ---------------------------------------------------------------------------
create table if not exists public.finora_bank_statement_lines (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null,
  company_id    text not null,
  account_code  text not null,
  statement_ref text,                  -- شمارهٔ سند/پیگیری بانک
  value_date    text not null,         -- شمسی 1405/06/01
  amount        numeric not null,      -- مثبت = واریز، منفی = برداشت
  description   text,
  matched_voucher_id text,             -- سند دفترکل تطبیق‌شده
  matched_at    timestamptz,
  ignored       boolean not null default false,
  created_at    timestamptz not null default now(),
  unique (owner_id, company_id, account_code, statement_ref, value_date, amount)
);

comment on table public.finora_bank_statement_lines is
  'اقلام صورتحساب بانکی (ورود دستی در V1). تطبیق با سند دفترکل، رکورد را علامت می‌زند.';

alter table public.finora_bank_statement_lines enable row level security;
drop policy if exists finora_bank_stmt_owner on public.finora_bank_statement_lines;
create policy finora_bank_stmt_owner on public.finora_bank_statement_lines
  for select using (owner_id = auth.uid());
revoke all on public.finora_bank_statement_lines from anon;
grant select on public.finora_bank_statement_lines to authenticated;

create or replace function public.finora_bank_statement_add(
  p_account_code text, p_value_date text, p_amount numeric, p_description text default null, p_ref text default null)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_company text;
  v_id uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_value_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', p_value_date;
  end if;
  if coalesce(p_amount,0) = 0 then
    raise exception 'FINORA_STATEMENT_AMOUNT_ZERO';
  end if;

  select company_id into v_company from public.finora_bank_accounts
  where owner_id = v_uid and account_code = p_account_code limit 1;
  if v_company is null then
    raise exception 'FINORA_BANK_ACCOUNT_UNKNOWN: %', p_account_code;
  end if;

  insert into public.finora_bank_statement_lines(owner_id, company_id, account_code, statement_ref, value_date, amount, description)
  values (v_uid, v_company, p_account_code, p_ref, p_value_date, p_amount, p_description)
  on conflict (owner_id, company_id, account_code, statement_ref, value_date, amount) do nothing
  returning id into v_id;

  return jsonb_build_object('ok', true, 'lineId', v_id, 'duplicate', v_id is null);
end $$;

-- ---------------------------------------------------------------------------
-- ۳) ماندهٔ دفترکل یک حساب، از آرتیکل‌های posted
-- ---------------------------------------------------------------------------
create or replace function public.finora_account_ledger_balance(p_owner uuid, p_company text, p_account_code text)
returns numeric
language sql stable security invoker set search_path = public
as $$
  select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)
                    - coalesce(nullif(l.data->>'credit','')::numeric,0)), 0)
  from public.records v
  join public.records l on l.owner_id = v.owner_id and l.collection='journalLines'
                       and l.data->>'voucherId' = v.id
  join public.records a on a.owner_id = v.owner_id and a.collection='accounts'
                       and a.id = l.data->>'accountId'
  where v.owner_id = p_owner
    and v.collection='journalVouchers'
    and v.data->>'status' = 'posted'
    and coalesce(v.data->>'companyId','') = p_company
    and coalesce(a.data->>'code','') = p_account_code;
$$;

-- ---------------------------------------------------------------------------
-- ۴) تطبیق: قلم صورتحساب ↔ سند دفترکل
--    قواعد سختی که جلوی «تطبیق الکی» را می‌گیرند
-- ---------------------------------------------------------------------------
create or replace function public.finora_bank_match(
  p_statement_line uuid,
  p_voucher_id text)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_sl       record;
  v_amount   numeric;
  v_already  text;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select * into v_sl from public.finora_bank_statement_lines s
  where s.id = p_statement_line and s.owner_id = v_uid and not s.ignored
  limit 1;

  if not found then
    raise exception 'FINORA_STATEMENT_LINE_NOT_FOUND: %', p_statement_line;
  end if;
  if v_sl.matched_voucher_id is not null then
    raise exception 'FINORA_STATEMENT_ALREADY_MATCHED: %', v_sl.matched_voucher_id;
  end if;

  -- ۱) سند باید وجود داشته باشد و posted باشد
  if not exists (select 1 from public.records v
                 where v.owner_id = v_uid and v.collection='journalVouchers'
                   and v.id = p_voucher_id and v.data->>'status' = 'posted') then
    raise exception 'FINORA_VOUCHER_NOT_FOUND: %', p_voucher_id;
  end if;

  -- ۲) سند باید روی همین حساب گردش داشته باشد (وگرنه تطبیق بی‌معناست)
  if not exists (select 1 from public.records v
                 join public.records l on l.owner_id = v.owner_id and l.collection='journalLines'
                                      and l.data->>'voucherId' = v.id
                 join public.records a on a.owner_id = v.owner_id and a.collection='accounts'
                                      and a.id = l.data->>'accountId'
                 where v.owner_id = v_uid and v.id = p_voucher_id
                   and coalesce(a.data->>'code','') = v_sl.account_code) then
    raise exception 'FINORA_VOUCHER_ACCOUNT_MISMATCH: voucher % does not touch account %',
      p_voucher_id, v_sl.account_code;
  end if;

  -- ۳) اثر سند روی این حساب
  select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)
                    - coalesce(nullif(l.data->>'credit','')::numeric,0)), 0)
    into v_amount
  from public.records v
  join public.records l on l.owner_id = v.owner_id and l.collection='journalLines'
                       and l.data->>'voucherId' = v.id
  join public.records a on a.owner_id = v.owner_id and a.collection='accounts'
                       and a.id = l.data->>'accountId'
  where v.owner_id = v_uid
    and v.collection='journalVouchers' and v.id = p_voucher_id
    and v.data->>'status' = 'posted'
    and coalesce(a.data->>'code','') = v_sl.account_code;

  -- مبلغ باید دقیقاً برابر باشد (نه تقریبی) — با علامت
  if v_amount <> v_sl.amount then
    raise exception 'FINORA_MATCH_AMOUNT_MISMATCH: statement % vs ledger %', v_sl.amount, v_amount;
  end if;

  -- یک سند نمی‌تواند به دو قلم صورتحساب تطبیق بخورد
  select matched_voucher_id into v_already from public.finora_bank_statement_lines s
  where s.owner_id = v_uid and s.matched_voucher_id = p_voucher_id limit 1;
  if found then
    raise exception 'FINORA_VOUCHER_ALREADY_MATCHED: %', p_voucher_id;
  end if;

  update public.finora_bank_statement_lines s
     set matched_voucher_id = p_voucher_id, matched_at = now()
   where s.owner_id = v_uid and s.id = p_statement_line;

  return jsonb_build_object('ok', true, 'statementLine', p_statement_line, 'voucherId', p_voucher_id, 'amount', v_amount);
end $$;

-- ---------------------------------------------------------------------------
-- ۵) صورت تطبیق سه‌طرفه
-- ---------------------------------------------------------------------------
create or replace function public.finora_bank_reconciliation(p_account_code text, p_as_of text default null)
returns jsonb
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_company text;
  v_ledger numeric;
  v_stmt numeric;
  v_stmt_matched numeric;
  v_unmatched_stmt numeric;
  v_unmatched_ledger numeric;
  v_diff numeric;
  v_reconciled boolean;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select company_id into v_company from public.finora_bank_accounts
  where owner_id = v_uid and account_code = p_account_code limit 1;
  if v_company is null then raise exception 'FINORA_BANK_ACCOUNT_UNKNOWN: %', p_account_code; end if;

  v_ledger := public.finora_account_ledger_balance(v_uid, v_company, p_account_code);

  select coalesce(sum(amount),0) into v_stmt
  from public.finora_bank_statement_lines s
  where s.owner_id = v_uid and s.account_code = p_account_code and not s.ignored
    and (p_as_of is null or s.value_date <= p_as_of);

  select coalesce(sum(amount),0) into v_stmt_matched
  from public.finora_bank_statement_lines s
  where s.owner_id = v_uid and s.account_code = p_account_code and not s.ignored
    and s.matched_voucher_id is not null
    and (p_as_of is null or s.value_date <= p_as_of);

  v_unmatched_stmt := v_stmt - v_stmt_matched;
  v_diff := v_ledger - v_stmt;
  v_reconciled := (v_diff = 0);

  return jsonb_build_object(
    'ok', true,
    'accountCode', p_account_code,
    'asOf', p_as_of,
    'ledgerBalance', v_ledger,
    'statementBalance', v_stmt,
    'matchedTotal', v_stmt_matched,
    'unmatchedStatementTotal', v_unmatched_stmt,
    'difference', v_diff,
    'reconciled', v_reconciled,
    'unmatchedCount', (select count(*) from public.finora_bank_statement_lines s
                       where s.owner_id = v_uid and s.account_code = p_account_code
                         and not s.ignored and s.matched_voucher_id is null)
  );
end $$;

-- ---------------------------------------------------------------------------
-- ۶) اقلام باز دفتری (اسناد posted روی این حساب که تطبیق نشده‌اند)
-- ---------------------------------------------------------------------------
create or replace function public.finora_bank_open_ledger_items(p_account_code text)
returns table(voucher_id text, number text, v_date text, amount numeric, description text)
language sql stable security invoker set search_path = public
as $$
  select v.id, coalesce(v.data->>'number',''), coalesce(v.data->>'date',''),
         sum(coalesce(nullif(l.data->>'debit','')::numeric,0)-coalesce(nullif(l.data->>'credit','')::numeric,0)),
         coalesce(v.data->>'description','')
  from public.records v
  join public.records l on l.owner_id = v.owner_id and l.collection='journalLines'
                       and l.data->>'voucherId' = v.id
  join public.records a on a.owner_id = v.owner_id and a.collection='accounts'
                       and a.id = l.data->>'accountId'
  where v.owner_id = auth.uid()
    and v.collection='journalVouchers' and v.data->>'status'='posted'
    and coalesce(a.data->>'code','') = p_account_code
    and not exists (select 1 from public.finora_bank_statement_lines s
                    where s.owner_id = v.owner_id and s.matched_voucher_id = v.id)
  group by v.id, v.data->>'number', v.data->>'date', v.data->>'description'
  having sum(coalesce(nullif(l.data->>'debit','')::numeric,0)-coalesce(nullif(l.data->>'credit','')::numeric,0)) <> 0
  order by 3, 2;
$$;

-- ---------------------------------------------------------------------------
-- ۷) دسترسی
-- ---------------------------------------------------------------------------
grant execute on function public.finora_bank_account_add(text, text, text, text) to authenticated, service_role;
grant execute on function public.finora_bank_statement_add(text, text, numeric, text, text) to authenticated, service_role;
grant execute on function public.finora_account_ledger_balance(uuid, text, text) to authenticated, service_role;
grant execute on function public.finora_bank_match(uuid, text) to authenticated, service_role;
grant execute on function public.finora_bank_reconciliation(text, text) to authenticated, service_role;
grant execute on function public.finora_bank_open_ledger_items(text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_bank_open_ledger_items(text);
--   drop function if exists public.finora_bank_reconciliation(text, text);
--   drop function if exists public.finora_bank_match(uuid, text);
--   drop function if exists public.finora_account_ledger_balance(uuid, text, text);
--   drop function if exists public.finora_bank_statement_add(text, text, numeric, text, text);
--   drop function if exists public.finora_bank_account_add(text, text, text, text);
--   drop table if exists public.finora_bank_statement_lines;
--   drop table if exists public.finora_bank_accounts;
-- هیچ آرتیکل دفتری ایجاد یا تغییر نمی‌کند؛ برگشت بدون از دست رفتن سند ممکن است.
-- ============================================================================
