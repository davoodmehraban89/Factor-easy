-- ============================================================================
-- فاز ۳ — ثبت چک سند موقتِ پیوندی می‌سازد، و دفتر طرف‌حساب از بُعد ساخته می‌شود.
--
-- دو کمبود که آزمون فاز ۳ نشان داد:
--   ۱) ثبت چک هیچ سندی نمی‌ساخت؛ اولین اثر دفتری فقط در «خواباندن» زاده می‌شد.
--      نتیجه: تا آن لحظه هیچ‌جا معلوم نبود این چک وجود دارد — نه در دفتر
--      طرف‌حساب، نه در مانده.
--   ۲) هیچ تابعی ماندهٔ طرف‌حساب را از بُعد COUNTERPARTY حساب نمی‌کرد، پس
--      «دفتر طرف‌حساب» نمی‌توانست عدد بدهد.
--
-- قرارداد ثبت (تصمیم مالک):
--   دریافتنی: بدهکار اسناد دریافتنی / بستانکار طرف‌حساب
--   پرداختنی: بدهکار طرف‌حساب / بستانکار اسناد پرداختنی
--   * سند **موقت** است و موقت می‌ماند (فاز ۳: قطعی‌سازی با انسان).
--   * idempotent است: یک چک هرگز دو سند ثبت نمی‌سازد. شناسهٔ رویداد
--     CHQ-<id>-registration است و موتور ثبت خودش تکرار را برمی‌گرداند.
--   * نبودِ نوع بُعد/مقدار یا نبودِ حساب، خطای صریح است، نه سقوط خاموش.
--
-- اعمال‌نشده روی Supabase عملیاتی. rollback: drop function های همین فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) نقش حساب‌های ثبت چک (جدا از نقشهٔ انتقال‌ها، قابل بازنویسی در تنظیمات)
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_registration_roles(p_direction text)
returns table(debit_role text, credit_role text)
language sql
immutable
security invoker
set search_path = public
as $$
  select case when p_direction in ('received','inbound') then 'receivable'
              when p_direction in ('paid','outbound')    then 'counterpartyPayable'
              else null end,
         case when p_direction in ('received','inbound') then 'counterpartyReceivable'
              when p_direction in ('paid','outbound')    then 'payable'
              else null end;
$$;

comment on function public.finora_cheque_registration_roles(text) is
  'نقش دو سطر سند ثبت چک. جهت ناشناخته ⇒ null تا صریح رد شود، نه سقوط خاموش.';

-- ---------------------------------------------------------------------------
-- ۰) یافتهٔ تازه: نگاشت فعلی چهک با چارت واقعی نمی‌خواند.
--    چارت (AF_BASE_ACCOUNTS در js/accounting-foundation.js):
--      1101 = «صندوق و بانک»، 1102 = «حساب‌های دریافتنی» (کنترل دریافتنی)،
--      1114 = «اسناد دریافتنی»، 2101 = «حساب‌های پرداختنی» (کنترل پرداختنی).
--    ولی نگاشت نسخهٔ 20261206040000: bank→1102، cash→1101، receivable→1114.
--    نتیجه: «وصول چک» به حساب دریافتنی می‌خورد (نه بانک) و نقش کنترل
--    دریافتنی/پرداختنی روی هیچ چکی استفاده نمی‌شد. این اصلاح می‌شود:
--      1114/1115 اسناد دریافتنی و در جریان وصول، 1102 بانک (کنترل دریافتنی)،
--      1101 صندوق (کنترل نقدی)، 2101 کنترل پرداختنی.
--    نگاشت تنظیمات‌پذیر (chequeAccounts) همچنان مقدم است، پس هر شرکت که
--    حساب‌های خودش را ست کرده باشد رفتارش عوض نمی‌شود.
-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- ۲) نگاشت حساب: نقش طرف‌حساب به نگاشت موجود اضافه می‌شود.
--    نسخهٔ 20261206040000 فقط نقش‌های انتقال (receivable/inTransit/payable/bank/cash)
--    را می‌شناخت و برای هر نقش دیگری null می‌داد؛ ثبت چک به دو نقش تازه نیاز
--    دارد. نگاشت تنظیمات‌پذیر (chequeAccounts) دست‌نخورده می‌ماند و فقط کلید
--    پیش‌فرض اضافه می‌شود.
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
      when 'payable'      then '2111'   -- اسناد پرداختنی (نه کنترل پرداختنی)
      when 'bank'         then '1102'   -- حساب‌های دریافتنی/بانک (کنترل)
      when 'cash'         then '1101'   -- صندوق و بانک
      -- فاز ۳: ثبت چک. طرف‌حساب در چک دریافتنی بستانکار و در چک پرداختنی
      -- بدهکار می‌شود؛ هر دو روی حساب کنترل همان سمت می‌نشینند تا ماندهٔ
      -- کنترل با جمع دفتر طرف‌حساب‌ها بخواند.
      when 'counterpartyReceivable' then '1102'   -- کنترل دریافتنی
      when 'counterpartyPayable'    then '2101'   -- حساب‌های پرداختنی (کنترل)
      else null
    end);
$$;

comment on function public.finora_cheque_account_map(uuid,text,text) is
  'نگاشت نقش حساب چک. فاز ۳ دو نقش ثبت (counterpartyReceivable/counterpartyPayable) را اضافه کرد.';

-- ---------------------------------------------------------------------------
-- ۳) ثبت چک ⇒ سند موقت پیوندی (idempotent)
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_register_draft(p_cheque_id text, p_date text default null)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_owner   uuid;
  v_org     uuid;
  v_company text;
  v_fy      text;
  v_dir     text;
  v_contact text;
  v_amount  numeric;
  v_date    text;
  v_roles   record;
  v_dr_id   text;
  v_cr_id   text;
  v_dims    jsonb := '[]'::jsonb;
  v_result  jsonb;
  v_voucher_status text;
  v_source_data jsonb;
  v_rows    integer := 0;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select c.owner_id, c.organization_id, coalesce(c.data->>'companyId',''), coalesce(c.data->>'fiscalYearId',''),
         coalesce(c.data->>'direction',''), coalesce(c.data->>'contactId',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0)
    into v_owner, v_org, v_company, v_fy, v_dir, v_contact, v_amount
  from public.records c
  where c.collection='cheques' and c.id = p_cheque_id
  limit 1
  for update;

  if v_owner is null then raise exception 'FINORA_CHEQUE_NOT_FOUND: %', p_cheque_id; end if;
  if v_amount <= 0 then raise exception 'FINORA_CHEQUE_AMOUNT_INVALID: %', v_amount; end if;

  if v_fy = '' then
    select f.id into v_fy from public.records f
    where f.owner_id = v_owner and f.collection='fiscalYears'
      and coalesce(f.data->>'companyId','') = v_company
      and coalesce(f.data->>'status','open') = 'open'
    order by coalesce(f.data->>'startDate','') desc limit 1;
  end if;
  if v_fy is null or v_fy = '' then raise exception 'FINORA_FISCAL_YEAR_REQUIRED'; end if;

  v_date := coalesce(nullif(btrim(coalesce(p_date,'')),''), to_char(now(),'YYYY/MM/DD'));
  if v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', v_date;
  end if;

  select * into v_roles from public.finora_cheque_registration_roles(v_dir);
  if v_roles.debit_role is null or v_roles.credit_role is null then
    raise exception 'FINORA_CHEQUE_DIRECTION_INVALID: %', coalesce(nullif(v_dir,''),'(empty)');
  end if;

  v_dr_id := public.finora_account_id_by_code(v_owner, v_company,
             public.finora_cheque_account_map(v_owner, v_company, v_roles.debit_role));
  v_cr_id := public.finora_account_id_by_code(v_owner, v_company,
             public.finora_cheque_account_map(v_owner, v_company, v_roles.credit_role));
  if v_dr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_roles.debit_role; end if;
  if v_cr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_roles.credit_role; end if;

  -- بُعد طرف‌حساب فقط روی سطر حساب کنترل قرار می‌گیرد؛ سطر اسناد دریافتنی/پرداختنی نباید در دفتر طرف‌حساب خنثی‌سازی ایجاد کند. بدون بُعد کنترل، ثبت چک مجاز نیست چون هدف همین است
  -- که چک در دفتر طرف‌حساب دیده شود.
  if v_contact = '' then
    raise exception 'FINORA_CHEQUE_CONTACT_REQUIRED: ثبت چک بدون طرف‌حساب مجاز نیست';
  end if;
  select jsonb_build_array(jsonb_build_object(
           'dimensionTypeId', t.id, 'dimensionValueId', vl.id))
    into v_dims
  from public.records t
  join public.records vl
    on vl.owner_id = t.owner_id
   and vl.collection = 'dimensionValues'
   and coalesce(vl.data->>'active','true')::boolean
  where t.owner_id = v_owner
    and t.collection = 'dimensionTypes'
    and coalesce(t.data->>'code','') = 'COUNTERPARTY'
    and coalesce(t.data->>'companyId','') = v_company
    and vl.id = v_contact
    and coalesce(vl.data->>'dimensionTypeId','') = t.id
  limit 1;
  if v_dims is null then
    raise exception 'FINORA_CHEQUE_CONTACT_DIMENSION_MISSING: %', v_contact;
  end if;

  v_result := public.finora_post_event(jsonb_build_object(
    'eventId', 'CHQ-' || p_cheque_id || '-registration',
    'companyId', v_company,
    'fiscalYearId', v_fy,
    'date', v_date,
    'description', 'ثبت چک ' || p_cheque_id || ' (' || v_dir || ')',
    'reference', p_cheque_id,
    'voucherType', 'cheque',
    'sourceType', 'cheque_event',
    'sourceId', p_cheque_id || ':registration',
    'sourceVersion', 1,
    'mode', 'draft',
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_dr_id, 'debit', v_amount, 'credit', 0,
                         'description', 'ثبت چک — بدهکار',
                         'dimensions', case when v_roles.debit_role in ('counterpartyReceivable','counterpartyPayable')
                                            then v_dims else '[]'::jsonb end),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', 'ثبت چک — بستانکار',
                         'dimensions', case when v_roles.credit_role in ('counterpartyReceivable','counterpartyPayable')
                                            then v_dims else '[]'::jsonb end)
    )
  ));

  -- پیوند منبع و سند در همان تراکنش؛ در retry وضعیت موجود سند حفظ می‌شود.
  select coalesce(r.data->>'status','')
    into v_voucher_status
    from public.records r
   where r.owner_id=v_owner and r.organization_id=v_org
     and r.collection='journalVouchers' and r.id=v_result->>'voucherId'
   for update;
  if coalesce(v_voucher_status,'') not in ('draft','submitted','reviewed','posted','reversed') then
    raise exception 'FINORA_CHEQUE_VOUCHER_LINK_INVALID';
  end if;
  update public.records
     set data=(data-'accountingPostedAt')||jsonb_build_object(
       'journalVoucherId',v_result->>'voucherId',
       'accountingStatus',case when v_voucher_status in ('posted','reversed') then 'posted' else 'draft' end,
       'documentStatus',case when v_voucher_status in ('posted','reversed') then 'posted' else 'draft' end)
       ||case when v_voucher_status in ('posted','reversed')
          then jsonb_build_object('accountingPostedAt',coalesce(
            (select r.data->>'postedAt' from public.records r
              where r.owner_id=v_owner and r.organization_id=v_org
                and r.collection='journalVouchers' and r.id=v_result->>'voucherId'),
            now()::text))
          else '{}'::jsonb end
   where owner_id=v_owner and organization_id=v_org
     and collection='cheques' and id=p_cheque_id
     and coalesce(data->>'companyId','')=v_company
   returning data into v_source_data;
  if not found or v_source_data->>'journalVoucherId' is distinct from v_result->>'voucherId'
     or v_source_data->>'accountingStatus' is distinct from
        case when v_voucher_status in ('posted','reversed') then 'posted' else 'draft' end
     or v_source_data->>'documentStatus' is distinct from
        case when v_voucher_status in ('posted','reversed') then 'posted' else 'draft' end then
    raise exception 'FINORA_CHEQUE_SOURCE_LINK_CONFLICT';
  end if;

  return jsonb_build_object(
    'ok', true,
    'voucherId', v_result->>'voucherId',
    'status', v_voucher_status,
    'idempotent', coalesce((v_result->>'idempotent')::boolean, false),
    'direction', v_dir,
    'debitRole', v_roles.debit_role,
    'creditRole', v_roles.credit_role,
    'amount', v_amount
  );
end $$;

comment on function public.finora_cheque_register_draft(text,text) is
  'ثبت چک یک سند موقت پیوندی می‌سازد (idempotent) و بُعد طرف‌حساب روی هر دو سطر می‌گذارد. فاز ۳.';

-- ---------------------------------------------------------------------------
-- ۴) ماندهٔ طرف‌حساب از بُعد — با تفکیک «فقط قطعی» و «شامل موقت»
--    p_include_drafts = true  ⇒ سندهای draft هم شمرده می‌شوند (بازبینی حساب)
--    p_include_drafts = false ⇒ فقط posted/reversed (گزارش رسمی)
-- ---------------------------------------------------------------------------
create or replace function public.finora_counterparty_balance(
  p_owner uuid, p_company text, p_contact_id text, p_include_drafts boolean default false)
returns table(total_debit numeric, total_credit numeric, balance numeric, line_count int)
language sql
stable
security invoker
set search_path = public
as $$
  with scope as (
    select case when coalesce(p_include_drafts,false)
                then array['draft','submitted','reviewed','posted','reversed']
                else array['posted','reversed'] end as statuses
  )
  select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)),0),
         coalesce(sum(coalesce(nullif(l.data->>'credit','')::numeric,0)),0),
         coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)
                    - coalesce(nullif(l.data->>'credit','')::numeric,0)),0),
         count(*)::int
  from public.records v
  join public.records l
    on l.owner_id = v.owner_id and l.collection='journalLines'
   and l.data->>'voucherId' = v.id
  join scope s on true
  where v.owner_id = p_owner
    and v.collection='journalVouchers'
    and v.data->>'status' = any(s.statuses)
    and coalesce(v.data->>'companyId','') = p_company
    and exists (
      select 1 from public.records d
      where d.owner_id = v.owner_id
        and d.collection='journalLineDimensions'
        and d.data->>'journalLineId' = l.id
        and d.data->>'dimensionValueId' = p_contact_id
    );
$$;

comment on function public.finora_counterparty_balance(uuid,text,text,boolean) is
  'ماندهٔ یک طرف‌حساب از آرتیکل‌های دارای بُعد COUNTERPARTY. include_drafts=true شمارش غیررسمی است.';

-- تعداد سندهای موقتِ منتظر قطعی‌سازی (برای نشانگر UI)
create or replace function public.finora_pending_draft_count(p_owner uuid, p_company text)
returns int
language sql
stable
security invoker
set search_path = public
as $$
  select count(*)::int from public.records v
  where v.owner_id = p_owner
    and v.collection='journalVouchers'
    and v.data->>'status' in ('draft','submitted','reviewed')
    and coalesce(v.data->>'companyId','') = p_company;
$$;

comment on function public.finora_pending_draft_count(uuid,text) is
  'شمردن سندهای منتظر قطعی‌سازی؛ تا این عدد صفر نشود ماندهٔ «فقط قطعی» حرکت نمی‌کند.';

grant execute on function public.finora_cheque_registration_roles(text) to authenticated;
grant execute on function public.finora_cheque_register_draft(text,text) to authenticated;
grant execute on function public.finora_counterparty_balance(uuid,text,text,boolean) to authenticated;
grant execute on function public.finora_pending_draft_count(uuid,text) to authenticated;

-- برگشت (rollback):
--   drop function if exists public.finora_cheque_register_draft(text,text);
--   drop function if exists public.finora_counterparty_balance(uuid,text,text,boolean);
--   drop function if exists public.finora_pending_draft_count(uuid,text);
--   drop function if exists public.finora_cheque_registration_roles(text);
--   (finora_cheque_account_map به نسخهٔ 20261206040000_finora_cheque_ledger.sql برگردد)
