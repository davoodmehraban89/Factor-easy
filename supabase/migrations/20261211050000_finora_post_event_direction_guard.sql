-- ============================================================================
-- F03 (بخش ششم) — گارد **جهت** بدهکار/بستانکار در مسیر ثبت منبع.
--
-- نقص اثبات‌شده (probe روی PGlite، پیش از این فایل): مسیر
-- `finora_post_source_event` فقط «عضویت حساب در پروفایل» را می‌سنجید. نتیجه:
-- با هر دو حساب مجاز، جابه‌جا کردن جهت هم پذیرفته می‌شد و سندی با **جهت معکوس**
-- پروفایل قطعی می‌شد. نمونهٔ اجراشده:
--   swapped-direction  → ok:true (باید رد شود)
--   single-leg         → ok:true (باید رد شود؛ یک حساب هم بدهکار هم بستانکار)
--   amount-inconsistent→ FINORA_AMOUNT_NOT_AUTHORITATIVE (درست، از قبل)
--
-- اصلاح: پیش از هر نوشتن و پیش از قفل ردیف منبع:
--   FINORA_POSTING_DIRECTION_MISMATCH — حساب بدهکارِ پروفایل در سند بستانکار
--     شده یا برعکس.
--   FINORA_POSTING_DIRECTION_MISSING  — هیچ ردیف بدهکاری روی حساب بدهکار
--     پروفایل نیست (سند یک‌طرفه).
-- هیچ داده‌ای در رد شدن نوشته نمی‌شود؛ قفل/ممیزی بعد از این گاردها است.
--
-- برگشت (rollback):
--   دوباره اعمال 20261211020000_finora_post_event_posting_contract.sql
-- ============================================================================

create or replace function public.finora_post_source_event(p_event jsonb)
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
  v_existing_lines int;
  v_event_lines int;
  v_event_debit numeric := 0;
  v_event_credit numeric := 0;
  v_amount_text text;
  v_source_amount numeric;
  v_result jsonb;
  v_kind text := coalesce(nullif(p_event->>'postingKind',''), nullif(p_event->>'voucherType',''), '');
  v_profile record;
  v_profiles int := 0;
  v_allowed_acc text[];
  v_debit text := '';
  v_credit text := '';
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if not public.has_active_license() then
    raise exception '%', public.finora_ledger_error('FINORA_LICENSE_REQUIRED') using errcode='42501';
  end if;
  if v_company = '' then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_REQUIRED') using errcode='22023';
  end if;
  if v_source_id = '' then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_REQUIRED') using errcode='22023';
  end if;
  if not (v_collection = any(v_allowed)) then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_TYPE_INVALID', v_collection) using errcode='22023';
  end if;

  -- F03 (گام ۱): نوع ثبت، مرجع انتخاب پروفایل. پیش از هر نوشتن.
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
  if coalesce(v_source.data->>'deletedAt','') <> ''
     or coalesce((v_source.data->>'deleted')::boolean, false) then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_DELETED', v_source_id) using errcode='22023';
  end if;
  if coalesce(v_source.data->>'companyId','') <> v_company then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_COMPANY_MISMATCH',
      v_source_id || ': source=' || coalesce(v_source.data->>'companyId','<empty>') || ' event=' || v_company) using errcode='22023';
  end if;
  -- F03 (گام ۲): پروفایل ثبت خودکار همان شرکت/نوع — تنها مرجع حساب و جهت.
  -- بعد از احراز هویت/شرکتِ منبع سنجیده می‌شود تا کد خطای دقیق برگردد.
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
  -- جهت مرجع از همان پروفایل واحد (گارد ۳ب به این دو تکیه می‌کند).
  v_debit  := coalesce(v_profile.data->>'debitAccountId','');
  v_credit := coalesce(v_profile.data->>'creditAccountId','');
  if coalesce(v_allowed_acc[1],'') = '' or coalesce(v_allowed_acc[2],'') = '' then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_INCOMPLETE', v_kind) using errcode='22023';
  end if;
  if v_allowed_acc[1] = v_allowed_acc[2] then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_SELF', v_kind) using errcode='22023';
  end if;


  select coalesce(sum(coalesce(public.finora_try_numeric(x->>'debit'),0)),0),
         coalesce(sum(coalesce(public.finora_try_numeric(x->>'credit'),0)),0),
         count(*)
    into v_event_debit, v_event_credit, v_event_lines
    from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                   then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x;

  v_link := coalesce(v_source.data->>'journalVoucherId','');

  -- F03 (گام ۳): هر آرتیکل ارسالی باید به یکی از دو حساب پروفایل همین نوع باشد.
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
  -- F03 (گام ۳ب) — **جهت** بدهکار/بستانکار، نه فقط عضویت حساب.
  -- شکاف اثبات‌شده: هر دو حساب مجاز بودند، پس جابه‌جا کردن جهت هم پذیرفته
  -- می‌شد و سندی با جهت معکوسِ پروفایل «قطعی» می‌شد (کاهش/افزایش معکوس در دفتر).
  -- قرارداد سرور: جهت هر حساب همان است که پروفایل می‌گوید؛ حساب بدهکارِ پروفایل
  -- نمی‌تواند در سند بستانکار شود و برعکس. حداقل یک ردیف در هر طرف هم لازم است.
  if v_debit <> '' and exists (
    select 1
      from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                     then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x
     where (coalesce(x->>'accountId','') = v_debit  and coalesce(public.finora_try_numeric(x->>'credit'),0) > 0)
        or (coalesce(x->>'accountId','') = v_credit and coalesce(public.finora_try_numeric(x->>'debit'),0)  > 0)
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_DIRECTION_MISMATCH',
      v_kind || ':' || v_debit || 'د/' || v_credit || 'ب') using errcode='22023';
  end if;
  if v_debit <> '' and not exists (
    select 1
      from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                     then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x
     where coalesce(x->>'accountId','') = v_debit
       and coalesce(public.finora_try_numeric(x->>'debit'),0) > 0
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_DIRECTION_MISSING', v_kind) using errcode='22023';
  end if;

  -- F03 (گام ۴): مبلغ مرجع سمت سرور، **پیش از هر نوشتن و در همهٔ انشعاب‌ها**.
  -- اگر منبع مبلغ دارد (grandTotal/amount/total) جمع بدهکار سند باید همان باشد؛
  -- وگرنه کلاینت می‌توانست مبلغی جز مبلغ سند خودش را قطعی کند.
  v_amount_text := coalesce(nullif(v_source.data->>'grandTotal',''),
                            nullif(v_source.data->>'amount',''),
                            nullif(v_source.data->>'total',''));
  v_source_amount := public.finora_try_numeric(v_amount_text);
  if v_source_amount is not null and v_source_amount <> v_event_debit then
    raise exception '%', public.finora_ledger_error('FINORA_AMOUNT_NOT_AUTHORITATIVE',
      v_source_id || ': source=' || v_source_amount::text || ' event=' || v_event_debit::text) using errcode='22023';
  end if;

  -- (الف) پیوند موجود
  if v_link <> '' then
    select r.id, r.data into v_voucher
      from public.records r
     where r.owner_id = v_uid and r.collection = 'journalVouchers' and r.id = v_link
       for update;
    if not found then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID', v_link || ' status=<missing>') using errcode='22023';
    end if;
    -- پیوند باید به همان شرکت و همان منبع اشاره کند، حتی اگر draft باشد.
    -- بدون این بررسی، سند draft شرکت دیگر با فاکتور این شرکت قطعی می‌شد
    -- (شکافی که در همین گیت با F02-13 کشف شد).
    if coalesce(v_voucher.data->>'companyId','') <> v_company then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_COMPANY_MISMATCH',
        'voucher ' || v_link || ' company=' || coalesce(v_voucher.data->>'companyId','<empty>') || ' event=' || v_company) using errcode='22023';
    end if;
    if coalesce(v_voucher.data->>'sourceId','') <> v_source_id then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_MISMATCH',
        'voucher ' || v_link || ' sourceId=' || coalesce(v_voucher.data->>'sourceId','<empty>') || ' event=' || v_source_id) using errcode='22023';
    end if;

    if coalesce(v_voucher.data->>'status','') = 'posted' then
      if coalesce(v_source.data->>'accountingStatus','') <> 'posted' then
        raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
          v_source_id || ' linked but accountingStatus=' || coalesce(nullif(v_source.data->>'accountingStatus',''),'<empty>')) using errcode='22023';
      end if;
      select count(*) into v_existing_lines
        from public.records l
       where l.owner_id = v_uid and l.collection = 'journalLines' and l.data->>'voucherId' = v_link;
      if v_event_lines <> v_existing_lines
         or v_event_debit <> coalesce((v_voucher.data->>'totalDebit')::numeric, -1)
         or v_event_credit <> coalesce((v_voucher.data->>'totalCredit')::numeric, -1)
         or coalesce(p_event->>'date','') <> coalesce(v_voucher.data->>'date','') then
        raise exception '%', public.finora_ledger_error('FINORA_SOURCE_EVENT_CONFLICT',
          v_source_id || ' replay differs from posted voucher ' || v_link) using errcode='40001';
      end if;
      return jsonb_build_object(
        'ok', true, 'idempotent', true, 'sourceLinked', true,
        'voucherId', v_voucher.id, 'number', v_voucher.data->>'number', 'status', 'posted',
        'debit', (v_voucher.data->>'totalDebit')::numeric,
        'credit', (v_voucher.data->>'totalCredit')::numeric,
        'sourceType', coalesce(v_voucher.data->>'sourceType',''),
        'sourceId', v_source_id,
        'sourceVersion', coalesce(nullif(v_voucher.data->>'sourceVersion','')::int, 1));
    end if;

    -- (ب) پیوند به draft معتبر: همان سند ویرایش و قطعی می‌شود (نه سند تازه)
    if coalesce(v_voucher.data->>'status','') <> 'draft' then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
        v_link || ' status=' || coalesce(nullif(v_voucher.data->>'status',''),'<empty>')) using errcode='22023';
    end if;
    if coalesce(v_source.data->>'accountingStatus','') not in ('', 'draft') then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_NOT_DRAFT',
        v_source_id || ' accountingStatus=' || coalesce(nullif(v_source.data->>'accountingStatus',''),'<empty>')) using errcode='22023';
    end if;

    select * into v_totals from public.finora_ledger_replace_lines(v_uid, v_company, v_link, coalesce(p_event->'lines','[]'::jsonb));

    update public.records
       set data = data || jsonb_build_object(
             'status', 'posted',
             'date', coalesce(nullif(p_event->>'date',''), data->>'date'),
             'description', coalesce(nullif(p_event->>'description',''), data->>'description'),
             'sourceType', coalesce(nullif(p_event->>'sourceType',''), v_collection),
             'sourceId', v_source_id,
             'sourceVersion', coalesce(nullif(p_event->>'sourceVersion','')::int, 1),
             'totalDebit', v_totals.debit,
             'totalCredit', v_totals.credit,
             'postedAt', now(),
             'postedBy', v_uid,
             'postingEngine', 'finora_post_source_event/v2')
     where owner_id = v_uid and collection = 'journalVouchers' and id = v_link;

    -- ممیزی append-only، مثل مسیر finora_post_event؛ بدون آن حسابرسی
    -- یکپارچگی «سند بدون ممیزی» گزارش می‌دهد (کشف‌شده در Part D).
    insert into public.records(owner_id, collection, id, data)
    values (v_uid, 'enterpriseAudit', 'EA' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)), jsonb_build_object(
      'companyId', v_company,
      'action', 'post',
      'entity', 'journalVoucher',
      'entityId', v_link,
      'voucherNumber', v_voucher.data->>'number',
      'sourceType', coalesce(nullif(p_event->>'sourceType',''), v_collection),
      'sourceId', v_source_id,
      'sourceVersion', coalesce(nullif(p_event->>'sourceVersion','')::int, 1),
      'fromDraft', true,
      'debit', v_totals.debit,
      'credit', v_totals.credit,
      'at', now()));

    v_result := jsonb_build_object(
      'ok', true, 'idempotent', false, 'fromDraft', true, 'sourceLinked', true,
      'voucherId', v_link, 'number', v_voucher.data->>'number', 'status', 'posted',
      'debit', v_totals.debit, 'credit', v_totals.credit,
      'sourceType', coalesce(nullif(p_event->>'sourceType',''), v_collection),
      'sourceId', v_source_id,
      'sourceVersion', coalesce(nullif(p_event->>'sourceVersion','')::int, 1));
  else
    -- (ج) بدون پیوند: مسیر ایجاد سند تازه (همان قرارداد 20261206170000)
    v_result := public.finora_post_event(
      p_event || jsonb_build_object(
        'sourceType', coalesce(nullif(p_event->>'sourceType',''), v_collection),
        'sourceId', v_source_id,
        'sourceVersion', coalesce((public.finora_try_numeric(p_event->>'sourceVersion'))::int, 1)));
  end if;

  v_amount_text := coalesce(nullif(v_source.data->>'grandTotal',''),
                            nullif(v_source.data->>'amount',''),
                            nullif(v_source.data->>'total',''));
  v_source_amount := public.finora_try_numeric(v_amount_text);
  if v_source_amount is not null
     and v_source_amount <> public.finora_try_numeric(v_result->>'debit') then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_AMOUNT_MISMATCH',
      v_source_id || ': source=' || v_source_amount::text || ' ledger=' || (v_result->>'debit')) using errcode='22023';
  end if;

  update public.records r
     set data = r.data || jsonb_build_object(
           'journalVoucherId', v_result->>'voucherId',
           'accountingStatus', 'posted',
           'accountingVersion', coalesce((public.finora_try_numeric(r.data->>'accountingVersion'))::int, 1),
           'accountingPostedAt', now())
   where r.owner_id = v_uid and r.collection = v_collection and r.id = v_source_id;

  return v_result || jsonb_build_object('sourceLinked', true);
end $$;
