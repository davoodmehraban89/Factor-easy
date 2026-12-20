-- ============================================================================
-- چک جمع‌صفر — بُعد COUNTERPARTY فقط روی **سطر کنترل طرف‌حساب**، هرگز روی سطر
-- اسناد دریافتنی/پرداختنی.
--
-- نقص اصلی، به‌دقت: **ماندهٔ خالص طرف‌حساب صفر بود.**
--   در نسخهٔ پیشین بُعد COUNTERPARTY روی **هر دو سطر** سند چک نوشته می‌شد،
--   یعنی یک بدهکار و یک بستانکار مساوی روی همان طرف‌حساب. جمعشان صفر است،
--   پس دفتر طرف‌حساب برای هر چک ثبت‌شده «بی‌اثر» نشان می‌داد — درست وقتی که
--   باید مبلغ چک را نشان دهد. طرف‌حساب در دفتر حاضر بود ولی مانده‌اش همیشه
--   صفر می‌ماند.
--
--   آنچه در نسخهٔ پیشین این فایل نوشته بودم «دو برابر شدن مانده» بود. غلط بود:
--   دو سطر متوازن یکدیگر را خنثی می‌کنند و جمع صفر می‌شود، نه دو برابر. آن
--   جمله را خودم نوشته بودم و خوانندهٔ بعدی را گمراه می‌کرد؛ اصلاح شد.
--
--   خطای دوم، که از اول درست توصیف شده بود: جمع ابعاد در سطح سطر کنترل صفر
--   نمی‌شد، چون هر سطر برچسب طرف‌حساب داشت ولی فقط یک سطر باید کنترل شود.
--
-- قاعده: یک بُعد یعنی «این مبلغ به این طرف‌حساب مربوط است». روی دو سطرِ
-- متوازن، دو ادعای مساوی می‌سازد که هم را باطل می‌کنند.
--
-- قاعدهٔ درست (و همان چیزی که در آزمون اثبات می‌شود):
--   ثبت چک دریافتنی:          بدهکار اسناد دریافتنی / بستانکار کنترل دریافتنی + بُعد
--   ثبت چک پرداختنی:          بدهکار کنترل پرداختنی + بُعد / بستانکار اسناد پرداختنی
--   انتقال‌هایی که طرف‌حساب را لمس می‌کنند (مثل «برگشت‌خوردن به طرف‌حساب»):
--                             بُعد روی سطری که به حساب کنترل طرف‌حساب می‌خورد.
--   انتقال‌های نقدی (وصول، خواباندن، وصول دوباره): هیچ سطری طرف‌حساب نیست،
--                             پس هیچ بُعدی نوشته نمی‌شود — نه اینکه روی هر دو
--                             نوشته شود تا «حتماً جایی باشد».
--
-- این فایل سه چیز را می‌آورد:
--   ۱) finora_cheque_counterparty_side  — کدام سمت بُعد می‌گیرد (یک منبع حقیقت)
--   ۲) finora_cheque_register_draft     — بازنویسی با بُعد یک‌سمته
--   ۳) finora_cheque_post_effect        — بازنویسی با بُعد یک‌سمته
--
-- اعمال‌نشده روی Supabase عملیاتی. برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) کدام سمت بُعد می‌گیرد؟
--
-- ورودی: نقش‌های دو سطر (debit_role / credit_role) و جهت چک.
-- خروجی: 'debit' یا 'credit' یا null (یعنی این انتقال طرف‌حساب را لمس نمی‌کند).
--
-- قاعده بر اساس **نقش حساب** است، نه بر اساس جهت چک. دلیل: نقش حساب چیزی است
-- که واقعاً بُعد را معنا می‌کند؛ اگر فردا نگاشت حساب‌ها عوض شود، این تابع
-- همچنان درست می‌ماند. جهت چک فقط برای تشخیص «کنترل دریافتنی» از «کنترل
-- پرداختنی» لازم است.
-- ---------------------------------------------------------------------------
-- تعداد سطرهایی که واقعاً بُعد گرفتند. یک منبع حقیقت برای گزارش، تا عدد
-- خروجی هرگز از رفتار واقعی جدا نشود.
create or replace function public.finora_cheque_dimension_line_count(
  p_side text, p_dims jsonb)
returns integer
language sql
immutable
security invoker
set search_path = public
as $$
  select case
    when p_side is null then 0
    when jsonb_array_length(coalesce(p_dims,'[]'::jsonb)) = 0 then 0
    else 1 end;
$$;

comment on function public.finora_cheque_dimension_line_count(text,jsonb) is
  '۱ اگر بُعد واقعاً روی یک سطر نشسته باشد، ۰ اگر سمت هست ولی بُعد ساخته نشده.';

create or replace function public.finora_cheque_counterparty_side(
  p_direction   text,
  p_debit_role  text,
  p_credit_role text)
returns text
language sql
immutable
security invoker
set search_path = public
as $$
  select case
    -- ثبت چک دریافتنی: بستانکار = کنترل دریافتنی ⇒ بُعد روی سطر بستانکار
    when p_direction in ('received','inbound')
         and p_credit_role = 'counterpartyReceivable' then 'credit'
    -- ثبت چک پرداختنی: بدهکار = کنترل پرداختنی ⇒ بُعد روی سطر بدهکار
    when p_direction in ('paid','outbound')
         and p_debit_role = 'counterpartyPayable' then 'debit'
    -- انتقال‌هایی که به حساب کنترل طرف‌حساب می‌خورند (مثل برگشت به دریافتنی)
    when p_credit_role = 'counterpartyReceivable' then 'credit'
    when p_debit_role  = 'counterpartyPayable'    then 'debit'
    -- انتقال نقدی خالص: هیچ سمت طرف‌حساب نیست
    else null
  end;
$$;

comment on function public.finora_cheque_counterparty_side(text,text,text) is
  'سمت بُعد COUNTERPARTY در سند چک: دقیقاً یک سمت، یا هیچ (انتقال نقدی). هرگز هر دو سمت.';

-- ---------------------------------------------------------------------------
-- ۲) ثبت چک — بازنویسی با بُعد یک‌سمته
--    بقیهٔ قرارداد دست‌نخورده است: idempotent، تولد موقت، حساب‌ها از نگاشت شرکت،
--    و خطای صریح اگر طرف‌حساب/بُعد نباشد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_cheque_register_draft(p_cheque_id text, p_date text default null)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $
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
  v_side    text;
  v_dims    jsonb := '[]'::jsonb;
  v_nodims  jsonb := '[]'::jsonb;
  v_result  jsonb;
  v_voucher_status text;
  v_source_data jsonb;
  v_expected_accounting_status text;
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
  if v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}

comment on function public.finora_cheque_post_effect(text, text, text, text) is
  'اثر دفتری انتقال چک؛ سند موقت. بُعد COUNTERPARTY حداکثر روی یک سطر (کنترل طرف‌حساب).';

revoke all on function public.finora_cheque_counterparty_side(text,text,text) from public, anon;
revoke all on function public.finora_cheque_dimension_line_count(text,jsonb) from public, anon;
grant execute on function public.finora_cheque_counterparty_side(text,text,text) to authenticated;
grant execute on function public.finora_cheque_dimension_line_count(text,jsonb) to authenticated, service_role;
grant execute on function public.finora_cheque_register_draft(text,text) to authenticated;
grant execute on function public.finora_cheque_post_effect(text,text,text,text) to authenticated, service_role;

-- برگشت (rollback):
--   دوباره اعمال 20261213100000_finora_cheque_registration_draft.sql و
--   20261213090000_finora_cheque_post_effect_phase3.sql (رفتار «بُعد روی هر دو سطر»)
--   drop function if exists public.finora_cheque_counterparty_side(text,text,text);
 then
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
  v_side := public.finora_cheque_counterparty_side(v_dir, v_roles.debit_role, v_roles.credit_role);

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
                         'dimensions', case when v_side = 'debit' then v_dims else v_nodims end),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', 'ثبت چک — بستانکار',
                         'dimensions', case when v_side = 'credit' then v_dims else v_nodims end)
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
  v_expected_accounting_status := case
    when v_voucher_status in ('posted','reversed') then 'posted' else 'draft' end;
  update public.records
     set data=(data-'accountingPostedAt')||jsonb_build_object(
       'journalVoucherId',v_result->>'voucherId',
       'accountingStatus',v_expected_accounting_status,
       'documentStatus',v_expected_accounting_status)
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
     or v_source_data->>'accountingStatus' is distinct from v_expected_accounting_status
     or v_source_data->>'documentStatus' is distinct from v_expected_accounting_status then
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
    'counterpartySide', v_side,
    'counterpartyDimensionLines', public.finora_cheque_dimension_line_count(v_side, v_dims),
    'amount', v_amount
  );
end $;

comment on function public.finora_cheque_register_draft(text,text) is
  'ثبت چک: سند موقت پیوندی (idempotent)؛ بُعد COUNTERPARTY فقط روی سطر کنترل طرف‌حساب.';

-- ---------------------------------------------------------------------------
-- ۳) اثر دفتری انتقال چک — بازنویسی با بُعد یک‌سمته
--    بقیهٔ قرارداد: idempotent، تولد موقت، نگاشت شرکت، و «انتقال بی‌اثر» با
--    skipped برمی‌گردد.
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
  v_contact   text;
  v_amount    numeric;
  v_effect    record;
  v_dr_id     text;
  v_cr_id     text;
  v_side      text;
  v_dims      jsonb := '[]'::jsonb;
  v_nodims    jsonb := '[]'::jsonb;
  v_event     jsonb;
  v_result    jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select c.owner_id, coalesce(c.data->>'companyId',''), coalesce(c.data->>'fiscalYearId',''),
         coalesce(c.data->>'direction',''), coalesce(c.data->>'contactId',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0)
    into v_owner, v_company, v_fy, v_dir, v_contact, v_amount
  from public.records c
  where c.collection = 'cheques' and c.id = p_cheque_id
  limit 1;

  if v_owner is null then raise exception 'FINORA_CHEQUE_NOT_FOUND: %', p_cheque_id; end if;
  if v_amount <= 0 then raise exception 'FINORA_CHEQUE_AMOUNT_INVALID: %', v_amount; end if;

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

  v_dr_id := public.finora_account_id_by_code(v_owner, v_company,
             public.finora_cheque_account_map(v_owner, v_company, v_effect.debit_role));
  v_cr_id := public.finora_account_id_by_code(v_owner, v_company,
             public.finora_cheque_account_map(v_owner, v_company, v_effect.credit_role));

  if v_dr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.debit_role; end if;
  if v_cr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.credit_role; end if;

  -- سمت بُعد از نقش حساب‌ها. انتقال نقدی خالص (وصول، خواباندن) هیچ سمت
  -- طرف‌حساب ندارد و بی‌بُعد می‌ماند — درست است، چون آن انتقال طرف‌حساب را
  -- عوض نمی‌کند؛ فقط بین حساب‌های کنترل حرکت می‌کند.
  v_side := public.finora_cheque_counterparty_side(v_dir, v_effect.debit_role, v_effect.credit_role);

  if v_side is not null and v_contact <> '' then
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
    v_dims := coalesce(v_dims, '[]'::jsonb);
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
    'mode', 'draft',
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_dr_id, 'debit', v_amount, 'credit', 0,
                         'description', p_from || '→' || p_to,
                         'dimensions', case when v_side = 'debit' then v_dims else v_nodims end),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', p_from || '→' || p_to,
                         'dimensions', case when v_side = 'credit' then v_dims else v_nodims end)
    )
  );

  v_result := public.finora_post_event(v_event);

  return jsonb_build_object(
    'ok', true,
    'voucherId', v_result->>'voucherId',
    'number', v_result->>'number',
    'status', 'draft',
    'idempotent', coalesce((v_result->>'idempotent')::boolean, false),
    'amount', v_amount,
    'debitRole', v_effect.debit_role,
    'creditRole', v_effect.credit_role,
    'counterpartySide', v_side,
    -- اگر سمت درست باشد ولی نوع/مقدار بُعد در پایگاه نباشد، v_dims خالی است و
    -- این عدد باید ۰ باشد. عدد ثابت ۱ این حالت را پنهان می‌کرد.
    'counterpartyDimensionLines', public.finora_cheque_dimension_line_count(v_side, v_dims)
  );
end $$;

comment on function public.finora_cheque_post_effect(text, text, text, text) is
  'اثر دفتری انتقال چک؛ سند موقت. بُعد COUNTERPARTY حداکثر روی یک سطر (کنترل طرف‌حساب).';

revoke all on function public.finora_cheque_counterparty_side(text,text,text) from public, anon;
revoke all on function public.finora_cheque_dimension_line_count(text,jsonb) from public, anon;
grant execute on function public.finora_cheque_counterparty_side(text,text,text) to authenticated;
grant execute on function public.finora_cheque_dimension_line_count(text,jsonb) to authenticated, service_role;
grant execute on function public.finora_cheque_register_draft(text,text) to authenticated;
grant execute on function public.finora_cheque_post_effect(text,text,text,text) to authenticated, service_role;

-- برگشت (rollback):
--   دوباره اعمال 20261213100000_finora_cheque_registration_draft.sql و
--   20261213090000_finora_cheque_post_effect_phase3.sql (رفتار «بُعد روی هر دو سطر»)
--   drop function if exists public.finora_cheque_counterparty_side(text,text,text); then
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

  -- بُعد فقط روی سمت کنترل قرار می‌گیرد؛ هرگز هر دو سمت.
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
  v_side := public.finora_cheque_counterparty_side(v_dir, v_roles.debit_role, v_roles.credit_role);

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
                         'dimensions', case when v_side = 'debit' then v_dims else v_nodims end),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', 'ثبت چک — بستانکار',
                         'dimensions', case when v_side = 'credit' then v_dims else v_nodims end)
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
  v_expected_accounting_status := case
    when v_voucher_status in ('posted','reversed') then 'posted' else 'draft' end;
  update public.records
     set data=(data-'accountingPostedAt')||jsonb_build_object(
       'journalVoucherId',v_result->>'voucherId',
       'accountingStatus',v_expected_accounting_status,
       'documentStatus',v_expected_accounting_status)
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
     or v_source_data->>'accountingStatus' is distinct from v_expected_accounting_status
     or v_source_data->>'documentStatus' is distinct from v_expected_accounting_status then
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
    'counterpartySide', v_side,
    'counterpartyDimensionLines', public.finora_cheque_dimension_line_count(v_side, v_dims),
    'amount', v_amount
  );
end $;

comment on function public.finora_cheque_post_effect(text, text, text, text) is
  'اثر دفتری انتقال چک؛ سند موقت. بُعد COUNTERPARTY حداکثر روی یک سطر (کنترل طرف‌حساب).';

revoke all on function public.finora_cheque_counterparty_side(text,text,text) from public, anon;
revoke all on function public.finora_cheque_dimension_line_count(text,jsonb) from public, anon;
grant execute on function public.finora_cheque_counterparty_side(text,text,text) to authenticated;
grant execute on function public.finora_cheque_dimension_line_count(text,jsonb) to authenticated, service_role;
grant execute on function public.finora_cheque_register_draft(text,text) to authenticated;
grant execute on function public.finora_cheque_post_effect(text,text,text,text) to authenticated, service_role;

-- برگشت (rollback):
--   دوباره اعمال 20261213100000_finora_cheque_registration_draft.sql و
--   20261213090000_finora_cheque_post_effect_phase3.sql (رفتار «بُعد روی هر دو سطر»)
--   drop function if exists public.finora_cheque_counterparty_side(text,text,text);
 then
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
  v_side := public.finora_cheque_counterparty_side(v_dir, v_roles.debit_role, v_roles.credit_role);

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
                         'dimensions', case when v_side = 'debit' then v_dims else v_nodims end),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', 'ثبت چک — بستانکار',
                         'dimensions', case when v_side = 'credit' then v_dims else v_nodims end)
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
  v_expected_accounting_status := case
    when v_voucher_status in ('posted','reversed') then 'posted' else 'draft' end;
  update public.records
     set data=(data-'accountingPostedAt')||jsonb_build_object(
       'journalVoucherId',v_result->>'voucherId',
       'accountingStatus',v_expected_accounting_status,
       'documentStatus',v_expected_accounting_status)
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
     or v_source_data->>'accountingStatus' is distinct from v_expected_accounting_status
     or v_source_data->>'documentStatus' is distinct from v_expected_accounting_status then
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
    'counterpartySide', v_side,
    'counterpartyDimensionLines', public.finora_cheque_dimension_line_count(v_side, v_dims),
    'amount', v_amount
  );
end $;

comment on function public.finora_cheque_register_draft(text,text) is
  'ثبت چک: سند موقت پیوندی (idempotent)؛ بُعد COUNTERPARTY فقط روی سطر کنترل طرف‌حساب.';

-- ---------------------------------------------------------------------------
-- ۳) اثر دفتری انتقال چک — بازنویسی با بُعد یک‌سمته
--    بقیهٔ قرارداد: idempotent، تولد موقت، نگاشت شرکت، و «انتقال بی‌اثر» با
--    skipped برمی‌گردد.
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
  v_contact   text;
  v_amount    numeric;
  v_effect    record;
  v_dr_id     text;
  v_cr_id     text;
  v_side      text;
  v_dims      jsonb := '[]'::jsonb;
  v_nodims    jsonb := '[]'::jsonb;
  v_event     jsonb;
  v_result    jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select c.owner_id, coalesce(c.data->>'companyId',''), coalesce(c.data->>'fiscalYearId',''),
         coalesce(c.data->>'direction',''), coalesce(c.data->>'contactId',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0)
    into v_owner, v_company, v_fy, v_dir, v_contact, v_amount
  from public.records c
  where c.collection = 'cheques' and c.id = p_cheque_id
  limit 1;

  if v_owner is null then raise exception 'FINORA_CHEQUE_NOT_FOUND: %', p_cheque_id; end if;
  if v_amount <= 0 then raise exception 'FINORA_CHEQUE_AMOUNT_INVALID: %', v_amount; end if;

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

  v_dr_id := public.finora_account_id_by_code(v_owner, v_company,
             public.finora_cheque_account_map(v_owner, v_company, v_effect.debit_role));
  v_cr_id := public.finora_account_id_by_code(v_owner, v_company,
             public.finora_cheque_account_map(v_owner, v_company, v_effect.credit_role));

  if v_dr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.debit_role; end if;
  if v_cr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.credit_role; end if;

  -- سمت بُعد از نقش حساب‌ها. انتقال نقدی خالص (وصول، خواباندن) هیچ سمت
  -- طرف‌حساب ندارد و بی‌بُعد می‌ماند — درست است، چون آن انتقال طرف‌حساب را
  -- عوض نمی‌کند؛ فقط بین حساب‌های کنترل حرکت می‌کند.
  v_side := public.finora_cheque_counterparty_side(v_dir, v_effect.debit_role, v_effect.credit_role);

  if v_side is not null and v_contact <> '' then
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
    v_dims := coalesce(v_dims, '[]'::jsonb);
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
    'mode', 'draft',
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_dr_id, 'debit', v_amount, 'credit', 0,
                         'description', p_from || '→' || p_to,
                         'dimensions', case when v_side = 'debit' then v_dims else v_nodims end),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', p_from || '→' || p_to,
                         'dimensions', case when v_side = 'credit' then v_dims else v_nodims end)
    )
  );

  v_result := public.finora_post_event(v_event);

  return jsonb_build_object(
    'ok', true,
    'voucherId', v_result->>'voucherId',
    'number', v_result->>'number',
    'status', 'draft',
    'idempotent', coalesce((v_result->>'idempotent')::boolean, false),
    'amount', v_amount,
    'debitRole', v_effect.debit_role,
    'creditRole', v_effect.credit_role,
    'counterpartySide', v_side,
    -- اگر سمت درست باشد ولی نوع/مقدار بُعد در پایگاه نباشد، v_dims خالی است و
    -- این عدد باید ۰ باشد. عدد ثابت ۱ این حالت را پنهان می‌کرد.
    'counterpartyDimensionLines', public.finora_cheque_dimension_line_count(v_side, v_dims)
  );
end $$;

comment on function public.finora_cheque_post_effect(text, text, text, text) is
  'اثر دفتری انتقال چک؛ سند موقت. بُعد COUNTERPARTY حداکثر روی یک سطر (کنترل طرف‌حساب).';

revoke all on function public.finora_cheque_counterparty_side(text,text,text) from public, anon;
revoke all on function public.finora_cheque_dimension_line_count(text,jsonb) from public, anon;
grant execute on function public.finora_cheque_counterparty_side(text,text,text) to authenticated;
grant execute on function public.finora_cheque_dimension_line_count(text,jsonb) to authenticated, service_role;
grant execute on function public.finora_cheque_register_draft(text,text) to authenticated;
grant execute on function public.finora_cheque_post_effect(text,text,text,text) to authenticated, service_role;

-- برگشت (rollback):
--   دوباره اعمال 20261213100000_finora_cheque_registration_draft.sql و
--   20261213090000_finora_cheque_post_effect_phase3.sql (رفتار «بُعد روی هر دو سطر»)
--   drop function if exists public.finora_cheque_counterparty_side(text,text,text);