-- ============================================================================
-- F03 (بخش هشتم) — مبلغ منبعِ نامعتبر در مسیر **ویرایش** هم صریح رد می‌شود.
--
-- نقص اثبات‌شده: منبع با grandTotal غیرعددی/خالی، بررسی مرجع مبلغ را دور می‌زد
-- و ویرایش سند draft را با هر مبلغی بازنویسی می‌کرد.
--
-- ⚠️ این فایل بر پایهٔ 20261211070000 (که گارد جهت ویرایش را دارد) ساخته شده
-- است، نه بر پایهٔ 20261211030000. درس همین دور: کپی از بدنهٔ قدیمی، گارد
-- تازه‌تری را که بعد از آن آمده بود بی‌صدا برمی‌گرداند (و گیت F03-EDIT-1 همان
-- لحظه قرمز شد).
--
-- کد: FINORA_SOURCE_AMOUNT_INVALID — پیش از replace_lines و پیش از هر نوشتن.
-- برگشت (rollback): دوباره اعمال 20261211070000_finora_update_event_direction_guard.sql
-- ============================================================================

create or replace function public.finora_update_source_event(p_event jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_company text := coalesce(p_event->>'companyId','');
  v_collection text := coalesce(p_event->>'sourceCollection','');
  v_source_id text := coalesce(p_event->>'sourceId','');
  v_allowed text[] := array['invoices','purchases','payments','expenses'];
  v_source record;
  v_link text;
  v_voucher record;
  v_totals record;
  v_expected int := nullif(p_event->>'sourceVersion','')::int;
  v_actual int;
  v_next_version int;
  v_new_data jsonb;
  v_kind text := coalesce(nullif(p_event->>'postingKind',''), nullif(p_event->>'voucherType',''), '');
  v_profile record;
  v_profiles int := 0;
  v_allowed_acc text[];
  v_amount_text text;
  v_source_amount numeric;
  v_event_debit numeric := 0;
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if not public.has_active_license() then
    raise exception '%', public.finora_ledger_error('FINORA_LICENSE_REQUIRED') using errcode='42501';
  end if;
  if v_source_id = '' then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_REQUIRED') using errcode='22023';
  end if;
  if not (v_collection = any(v_allowed)) then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_TYPE_INVALID', v_collection) using errcode='22023';
  end if;

  -- F03: نوع ثبت، مرجع انتخاب پروفایل.
  if v_kind = '' then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_KIND_REQUIRED') using errcode='22023';
  end if;

  select r.id, r.data into v_source
    from public.records r
   where r.owner_id = v_uid and r.collection = v_collection and r.id = v_source_id
     for update;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_NOT_FOUND', v_collection || '/' || v_source_id) using errcode='22023';
  end if;
  if coalesce(v_source.data->>'companyId','') <> v_company then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_COMPANY_MISMATCH',
      v_source_id || ': source=' || coalesce(v_source.data->>'companyId','<empty>') || ' event=' || v_company) using errcode='22023';
  end if;
  -- F03 (گام ۲): پروفایل ثبت خودکار همان شرکت/نوع — تنها مرجع حساب و جهت.
  select count(*)::int into v_profiles
    from public.records r
   where r.owner_id = v_uid and r.collection = 'postingProfiles'
     and coalesce(r.data->>'companyId','') = v_company
     and coalesce(r.data->>'kind','') = v_kind
     and coalesce((r.data->>'active')::boolean, true);
  if v_profiles = 0 then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_MISSING', v_kind) using errcode='22023';
  end if;
  if v_profiles > 1 then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_AMBIGUOUS', v_kind) using errcode='22023';
  end if;
  select r.data into v_profile
    from public.records r
   where r.owner_id = v_uid and r.collection = 'postingProfiles'
     and coalesce(r.data->>'companyId','') = v_company
     and coalesce(r.data->>'kind','') = v_kind
     and coalesce((r.data->>'active')::boolean, true)
   limit 1;
  v_allowed_acc := array[
    coalesce(v_profile.data->>'debitAccountId',''),
    coalesce(v_profile.data->>'creditAccountId','')];
  if coalesce(v_allowed_acc[1],'') = '' or coalesce(v_allowed_acc[2],'') = '' then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_INCOMPLETE', v_kind) using errcode='22023';
  end if;
  if v_allowed_acc[1] = v_allowed_acc[2] then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_SELF', v_kind) using errcode='22023';
  end if;

  if coalesce(v_source.data->>'accountingStatus','') not in ('', 'draft') then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_NOT_DRAFT',
      v_source_id || ' accountingStatus=' || coalesce(nullif(v_source.data->>'accountingStatus',''),'<empty>')) using errcode='22023';
  end if;

  v_actual := coalesce(nullif(v_source.data->>'accountingVersion','')::int, 1);
  if v_expected is not null and v_expected <> v_actual then
    raise exception '%', public.finora_ledger_error('FINORA_VERSION_CONFLICT',
      v_source_id || ' expected ' || v_expected || ' actual ' || v_actual) using errcode='40001';
  end if;

  v_link := coalesce(v_source.data->>'journalVoucherId','');
  if v_link = '' then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_REQUIRED', v_source_id) using errcode='22023';
  end if;
  if coalesce(p_event->>'voucherId','') <> '' and (p_event->>'voucherId') <> v_link then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_CHANGE', v_link || ' -> ' || (p_event->>'voucherId')) using errcode='22023';
  end if;

  select r.id, r.data into v_voucher
    from public.records r
   where r.owner_id = v_uid and r.collection = 'journalVouchers' and r.id = v_link
     for update;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID', v_link || ' status=<missing>') using errcode='22023';
  end if;
  if coalesce(v_voucher.data->>'status','') <> 'draft' then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_NOT_DRAFT',
      v_link || ' status=' || coalesce(nullif(v_voucher.data->>'status',''),'<empty>')) using errcode='22023';
  end if;
  if coalesce(v_voucher.data->>'companyId','') <> v_company then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_COMPANY_MISMATCH',
      'voucher ' || v_link || ' company=' || coalesce(v_voucher.data->>'companyId','<empty>')) using errcode='22023';
  end if;

  -- F03 (گام ۳): هر آرتیکل ارسالی فقط یکی از دو حساب پروفایل، بدون مبلغ منفی.
  if exists (
    select 1
      from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                     then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x
     where coalesce(x->>'accountId','') <> all (v_allowed_acc)
        or coalesce(public.finora_try_numeric(x->>'debit'),0) < 0
        or coalesce(public.finora_try_numeric(x->>'credit'),0) < 0
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_ACCOUNT_NOT_IN_PROFILE', v_kind) using errcode='22023';
  end if;

  -- F03 (گام ۳ب) — جهت بدهکار/بستانکار در مسیر **ویرایش**.
  -- همان شکاف مسیر ثبت: با هر دو حساب مجاز، جابه‌جا کردن جهت پذیرفته می‌شد و
  -- ویرایش می‌توانست سند موجود را با جهت معکوس پروفایل بازنویسی کند.
  if exists (
    select 1
      from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                     then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x
     where (coalesce(x->>'accountId','') = coalesce(v_allowed_acc[1],'')
            and coalesce(public.finora_try_numeric(x->>'credit'),0) > 0)
        or (coalesce(x->>'accountId','') = coalesce(v_allowed_acc[2],'')
            and coalesce(public.finora_try_numeric(x->>'debit'),0) > 0)
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_DIRECTION_MISMATCH',
      v_kind || ':' || coalesce(v_allowed_acc[1],'') || 'د/' || coalesce(v_allowed_acc[2],'') || 'ب') using errcode='22023';
  end if;
  if not exists (
    select 1
      from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                     then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x
     where coalesce(x->>'accountId','') = coalesce(v_allowed_acc[1],'')
       and coalesce(public.finora_try_numeric(x->>'debit'),0) > 0
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_DIRECTION_MISSING', v_kind) using errcode='22023';
  end if;

  select coalesce(sum(coalesce(public.finora_try_numeric(x->>'debit'),0)),0)
    into v_event_debit
    from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                   then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x;

  -- F03 (گام ۴): مبلغ مرجع، همان مبلغ منبع **پس از** همین ویرایش. ویرایش منبع
  -- اجازه دارد مبلغ منبع را در sourceData تغییر دهد؛ در همان تراکنش سند باید
  -- با مبلغ تازه بخواند، وگرنه دفتر و منبع از هم جدا می‌شوند.
  -- مقدار موجود ولی خالی هم «مبلغ نامعتبر» است، نه نبود مبلغ.
  v_amount_text := coalesce(p_event->'sourceData'->>'grandTotal',
                            p_event->'sourceData'->>'amount',
                            p_event->'sourceData'->>'total',
                            v_source.data->>'grandTotal',
                            v_source.data->>'amount',
                            v_source.data->>'total');
  v_source_amount := public.finora_try_numeric(v_amount_text);
  -- مبلغ موجود ولی نامعتبر/غیرمثبت ⇒ رد صریح، پیش از replace_lines و پیش از نوشتن.
  if v_amount_text is not null and v_source_amount is null then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_AMOUNT_INVALID',
      v_source_id || ': ' || v_amount_text) using errcode='22023';
  end if;
  if v_source_amount is not null and v_source_amount <= 0 then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_AMOUNT_INVALID',
      v_source_id || ': ' || v_source_amount::text) using errcode='22023';
  end if;
  if v_source_amount is not null and v_source_amount <> v_event_debit then
    raise exception '%', public.finora_ledger_error('FINORA_AMOUNT_NOT_AUTHORITATIVE',
      v_source_id || ': source=' || v_source_amount::text || ' event=' || v_event_debit::text) using errcode='22023';
  end if;

  select * into v_totals from public.finora_ledger_replace_lines(v_uid, v_company, v_link, coalesce(p_event->'lines','[]'::jsonb));

  update public.records
     set data = data || jsonb_build_object(
           'date', coalesce(nullif(p_event->>'date',''), v_voucher.data->>'date'),
           'description', coalesce(nullif(p_event->>'description',''), v_voucher.data->>'description'),
           'reference', coalesce(nullif(p_event->>'reference',''), v_voucher.data->>'reference'),
           'sourceVersion', v_actual,
           'totalDebit', v_totals.debit,
           'totalCredit', v_totals.credit,
           'editedAt', now())
   where owner_id = v_uid and collection = 'journalVouchers' and id = v_link;

  v_new_data := coalesce(v_source.data,'{}'::jsonb) || coalesce(p_event->'sourceData','{}'::jsonb);
  v_next_version := v_actual + 1;
  update public.records
     set data = v_new_data || jsonb_build_object('accountingVersion', v_next_version)
   where owner_id = v_uid and collection = v_collection and id = v_source_id;

  return jsonb_build_object(
    'ok', true, 'edited', true,
    'voucherId', v_link,
    'number', v_voucher.data->>'number',
    'status', 'draft',
    'debit', v_totals.debit,
    'credit', v_totals.credit,
    'sourceVersion', v_next_version);
end $$;
