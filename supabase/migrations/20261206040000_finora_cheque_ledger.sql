-- ============================================================================
-- FINORA فاز ۲ — چک به دفترکل: هر رویداد چک، یک سند
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   فاز R3 فقط «وضعیت» چک را کنترل کرد (ADR-009). هنوز هیچ سندی برای
--   صدور/وصول/برگشت/خرج چک ثبت نمی‌شود؛ یعنی پول از دفترکل عبور نمی‌کند و
--   معیار پذیرش R3 («ماندهٔ بانک = دفترکل = صورتحساب») برآورده نیست.
--
-- تصمیم (ADR-010):
--   ۱) هر انتقال چک که «اثر نقدی» دارد، یک سند از **موتور ثبت R1** می‌گیرد.
--      هیچ نوشتن مستقیم در دفترکل انجام نمی‌شود (ADR-002).
--   ۲) ثبت idempotent است: sourceType='cheque_event'، sourceId='<chequeId>:<toStatus>'
--      پس تلاش دوباره سند دوم نمی‌سازد.
--   ۳) نقشهٔ حساب‌ها از **کدینگ خود شرکت** خوانده می‌شود، نه Hardcode.
--   ۴) برگشت، سند جبرانی می‌سازد (ADR-004)؛ حذف ممکن نیست.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) نقشهٔ حساب‌های چک — از تنظیمات شرکت، با پیش‌فرض کدینگ استاندارد
--    (کدها از accounting-foundation.js گرفته شده‌اند، ولی قابل بازنویسی‌اند)
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_account_map(p_owner uuid, p_company text, p_role text)
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(
    (select nullif(s.data->'chequeAccounts'->>p_role,'')
       from public.records s
      where s.owner_id = p_owner and s.collection='settings' and s.id = 'settings'
      limit 1),
    case p_role
      when 'receivable'   then '1114'   -- اسناد دریافتنی
      when 'inTransit'    then '1115'   -- اسناد در جریان وصول
      when 'payable'      then '2111'   -- اسناد پرداختنی
      when 'bank'         then '1102'   -- بانک
      when 'cash'         then '1101'   -- صندوق
      else null
    end);
$$;

comment on function public.finora_cheque_account_map(uuid, text, text) is
  'نقشهٔ نقش→کد حساب برای چک. از تنظیمات شرکت خوانده می‌شود؛ پیش‌فرض فقط کدینگ استاندارد است.';

-- شناسهٔ حساب از کد، در همان شرکت
create or replace function public.finora_account_id_by_code(p_owner uuid, p_company text, p_code text)
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select a.id
  from public.records a
  where a.owner_id = p_owner
    and a.collection = 'accounts'
    and coalesce(a.data->>'companyId','') = p_company
    and coalesce(a.data->>'code','') = p_code
    and coalesce(a.data->>'active','true') <> 'false'
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- ۲) تعریف اثر دفتری هر انتقال
--    خروجی: نقش بدهکار/بستانکار یا null اگر انتقال اثر نقدی ندارد
-- ---------------------------------------------------------------------------
-- جدول ثابت نقشهٔ اثر دفتری (immutable): یک منبع حقیقت، بدون منطق پراکنده
create table if not exists public.finora_cheque_ledger_rules (
  from_status text not null,
  to_status   text not null,
  direction   text not null,
  debit_role  text,
  credit_role text,
  has_effect  boolean not null,
  primary key (from_status, to_status, direction)
);

-- جدول قاعده دادهٔ مرجع است: خواندن برای همهٔ احراز‌شده‌ها، نوشتن هیچ‌کس
-- (RLS روشن + بدون policy نوشتن؛ گیت P10-e نسخهٔ اول را گرفت که RLS خاموش بود).
alter table public.finora_cheque_ledger_rules enable row level security;
drop policy if exists finora_cheque_ledger_rules_read on public.finora_cheque_ledger_rules;
create policy finora_cheque_ledger_rules_read on public.finora_cheque_ledger_rules
  for select using (true);
revoke insert, update, delete on public.finora_cheque_ledger_rules from anon, authenticated;

comment on table public.finora_cheque_ledger_rules is
  'نقشهٔ ثابت انتقال چک → اثر دفتری. اگر ردیفی نباشد، انتقال در این جدول تعریف نشده است.';

insert into public.finora_cheque_ledger_rules(from_status,to_status,direction,debit_role,credit_role,has_effect) values
  ('registered','deposited','received','inTransit','receivable',true),
  ('registered','cleared','received','bank','receivable',true),
  ('deposited','cleared','received','bank','inTransit',true),
  ('redeposited','cleared','received','bank','inTransit',true),
  ('deposited','bounced','received','receivable','inTransit',true),
  ('redeposited','bounced','received','receivable','inTransit',true),
  ('registered','endorsed','received','payable','receivable',true),
  ('registered','cleared','paid','payable','bank',true),
  ('registered','cancelled','received',null,null,false),
  ('deposited','cancelled','received',null,null,false),
  ('registered','cancelled','paid',null,null,false),
  ('bounced','returned','received',null,null,false)
on conflict (from_status,to_status,direction) do nothing;

create or replace function public.finora_cheque_ledger_effect(p_from text, p_to text, p_direction text)
returns table(debit_role text, credit_role text, has_effect boolean)
language sql
stable
security invoker
set search_path = public
as $$
  select r.debit_role, r.credit_role, r.has_effect
  from public.finora_cheque_ledger_rules r
  where r.from_status = p_from and r.to_status = p_to and r.direction = p_direction;
$$;

-- ---------------------------------------------------------------------------
-- ۳) ثبت اثر دفتری یک انتقال (idempotent، از موتور R1)
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_post_effect(
  p_cheque_id text,
  p_from text,
  p_to text,
  p_date text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_owner     uuid;
  v_company   text;
  v_fy        text;
  v_dir       text;
  v_amount    numeric;
  v_effect    record;
  v_dr_id     text;
  v_cr_id     text;
  v_event     jsonb;
  v_result    jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select c.owner_id, coalesce(c.data->>'companyId',''), coalesce(c.data->>'fiscalYearId',''),
         coalesce(c.data->>'direction',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0)
    into v_owner, v_company, v_fy, v_dir, v_amount
  from public.records c
  where c.collection = 'cheques' and c.id = p_cheque_id
  limit 1;

  if v_owner is null then raise exception 'FINORA_CHEQUE_NOT_FOUND: %', p_cheque_id; end if;
  if v_amount <= 0 then raise exception 'FINORA_CHEQUE_AMOUNT_INVALID: %', v_amount; end if;

  -- سال مالی: اگر روی چک نبود، سال باز شرکت
  if v_fy = '' then
    select f.id into v_fy from public.records f
    where f.owner_id = v_owner and f.collection='fiscalYears'
      and coalesce(f.data->>'companyId','') = v_company
      and coalesce(f.data->>'status','open') = 'open'
    order by coalesce(f.data->>'startDate','') desc limit 1;
  end if;
  if v_fy is null or v_fy = '' then
    raise exception 'FINORA_FISCAL_YEAR_REQUIRED';
  end if;

  select * into v_effect from public.finora_cheque_ledger_effect(p_from, p_to, v_dir);
  if not found or not v_effect.has_effect then
    return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'no-ledger-effect');
  end if;

  v_dr_id := public.finora_account_id_by_code(v_owner, v_company, public.finora_cheque_account_map(v_owner, v_company, v_effect.debit_role));
  v_cr_id := public.finora_account_id_by_code(v_owner, v_company, public.finora_cheque_account_map(v_owner, v_company, v_effect.credit_role));

  if v_dr_id is null then
    raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.debit_role;
  end if;
  if v_cr_id is null then
    raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.credit_role;
  end if;

  v_event := jsonb_build_object(
    'eventId', 'CHQ-' || p_cheque_id || '-' || p_to,
    'companyId', v_company,
    'fiscalYearId', v_fy,
    'date', p_date,
    'description', 'چک ' || p_cheque_id || ': ' || p_from || ' → ' || p_to,
    'reference', p_cheque_id,
    'voucherType', 'cheque',
    'sourceType', 'cheque_event',
    'sourceId', p_cheque_id || ':' || p_to,
    'sourceVersion', 1,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_dr_id, 'debit', v_amount, 'credit', 0,
                         'description', p_from || '→' || p_to),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', p_from || '→' || p_to)
    )
  );

  v_result := public.finora_post_event(v_event);

  -- نکته: تاریخچهٔ چک append-only است و هر UPDATE را رد می‌کند (ADR-009)؛
  -- پس پیوند سند از طریق sourceType/sourceId خودِ سند انجام می‌شود، نه با
  -- نوشتن روی تاریخچه. این را گیت P02-x می‌سنجد.

  return jsonb_build_object(
    'ok', true,
    'voucherId', v_result->>'voucherId',
    'number', v_result->>'number',
    'idempotent', coalesce((v_result->>'idempotent')::boolean, false),
    'amount', v_amount,
    'debitRole', v_effect.debit_role,
    'creditRole', v_effect.credit_role
  );
end $$;

-- ---------------------------------------------------------------------------
-- ۴) انتقال چک با اثر دفتری — نسخهٔ فاز ۲
--    ترتیب: اعتبارسنجی انتقال → اثر دفتری → تغییر وضعیت (همه در یک تراکنش)
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_transition_with_ledger(
  p_cheque_id text,
  p_to_status text,
  p_reason text default null,
  p_date text default null)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_from  text;
  v_date  text;
  v_ledger jsonb;
  v_state jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select coalesce(c.data->>'status','') into v_from
  from public.records c
  where c.collection='cheques' and c.id = p_cheque_id
  limit 1;

  if v_from is null then raise exception 'FINORA_CHEQUE_NOT_FOUND: %', p_cheque_id; end if;

  -- تاریخ: صریح، وگرنه تاریخ امروز سیستم
  v_date := coalesce(nullif(btrim(coalesce(p_date,'')),''), to_char(now(), 'YYYY/MM/DD'));
  if v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    -- تاریخ میلادی سیستم را به شکل پذیرفته‌شده تبدیل نمی‌کنیم؛ کاربر باید شمسی بدهد
    raise exception 'FINORA_DATE_FORMAT: %', v_date;
  end if;

  -- ۱) اثر دفتری (idempotent)
  v_ledger := public.finora_cheque_post_effect(p_cheque_id, v_from, p_to_status, v_date);

  -- ۲) تغییر وضعیت با همان ماشین حالت فاز R3
  v_state := public.finora_cheque_transition(p_cheque_id, p_to_status, p_reason);

  return jsonb_build_object(
    'ok', true,
    'chequeId', p_cheque_id,
    'from', v_from,
    'to', p_to_status,
    'ledger', v_ledger
  );
end $$;

-- ---------------------------------------------------------------------------
-- ۵) گزارش: ماندهٔ صندوق/بانک از دفترکل در برابر وضعیت چک‌ها
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_ledger_balance(p_owner uuid, p_company text)
returns table(account_code text, account_title text, ledger_balance numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select a.data->>'code',
         a.data->>'title',
         coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)
                    - coalesce(nullif(l.data->>'credit','')::numeric,0)), 0)
  from public.records v
  join public.records l
    on l.owner_id = v.owner_id and l.collection='journalLines'
   and l.data->>'voucherId' = v.id
  join public.records a
    on a.owner_id = v.owner_id and a.collection='accounts'
   and a.id = l.data->>'accountId'
  where v.owner_id = p_owner
    and v.collection='journalVouchers'
    and v.data->>'status' in ('posted','reversed')
    and coalesce(v.data->>'companyId','') = p_company
    and coalesce(a.data->>'code','') in ('1101','1102','1114','1115','2111')
  group by a.data->>'code', a.data->>'title'
  order by 1;
$$;

-- ---------------------------------------------------------------------------
-- ۶) دسترسی
-- ---------------------------------------------------------------------------
grant execute on function public.finora_cheque_account_map(uuid, text, text) to authenticated, service_role;
grant execute on function public.finora_account_id_by_code(uuid, text, text) to authenticated, service_role;
grant execute on function public.finora_cheque_ledger_effect(text, text, text) to authenticated, service_role;
grant execute on function public.finora_cheque_post_effect(text, text, text, text) to authenticated, service_role;
grant execute on function public.finora_cheque_transition_with_ledger(text, text, text, text) to authenticated, service_role;
grant execute on function public.finora_cheque_ledger_balance(uuid, text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_cheque_ledger_balance(uuid, text);
--   drop function if exists public.finora_cheque_transition_with_ledger(text, text, text, text);
--   drop function if exists public.finora_cheque_post_effect(text, text, text, text);
--   drop table if exists public.finora_cheque_ledger_rules;
--   drop function if exists public.finora_cheque_ledger_effect(text, text, text);
--   drop function if exists public.finora_account_id_by_code(uuid, text, text);
--   drop function if exists public.finora_cheque_account_map(uuid, text, text);
-- توجه: اسناد تولیدشده (sourceType='cheque_event') حذف نمی‌شوند؛ برای برگشت
-- واقعی باید با finora_reverse_voucher برگشت بخورند (ADR-004).
-- ============================================================================
