-- ============================================================================
-- مرحلهٔ ۳ کتابچه (خرید) — حالت **پیش‌نویس** سند در قرارداد ثبت.
--
-- نقص اثبات‌شده: «ذخیرهٔ عادی» خرید باید خرید + سند **موقت** بسازد و قطعی‌سازی
-- اقدام جدا باشد. ولی `finora_post_event` همیشه سند را posted می‌کرد؛ پس کلاینت
-- برای اینکه پیش‌نویس بسازد، سند را **در مرورگر** می‌ساخت و بی‌تأیید سرور
-- «سند حسابداری ثبت شد» می‌گفت (گیت purchase-save-server-first).
--
-- اصلاح (افزودنی، بدون تغییر رفتار پیش‌فرض):
--   p_event.mode = 'draft'  ⇒ سند در وضعیت draft می‌ماند، ممیزی action='draft'
--   p_event.mode غایب/posted ⇒ دقیقاً رفتار قبلی (تبدیل اتمیک draft→posted)
--   mode نامعتبر ⇒ FINORA_MODE_INVALID پیش از هر نوشتن
-- idempotency هر حالت جدا حساب می‌شود تا پیش‌نویس، سند قطعی همان منبع را
-- برنگرداند و برعکس.
--
-- برگشت (rollback): دوباره اعمال 20261211080000_finora_post_event_direction_lowest_layer.sql
-- ============================================================================

create or replace function public.finora_post_event(p_event jsonb)
returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_company text := coalesce(p_event->>'companyId','');
  v_fy text := coalesce(p_event->>'fiscalYearId','');
  v_date text := coalesce(p_event->>'date','');
  v_source_type text := coalesce(nullif(p_event->>'sourceType',''), 'manual');
  v_source_id text := coalesce(p_event->>'sourceId','');
  v_source_version int := coalesce(nullif(p_event->>'sourceVersion','')::int, 1);
  v_voucher_type text := coalesce(nullif(p_event->>'voucherType',''), v_source_type);
  v_event_id text := coalesce(p_event->>'eventId','');
  v_number text;
  v_lines jsonb := coalesce(p_event->'lines','[]'::jsonb);
  v_totals record;
  v_voucher_id text;
  v_txn text := coalesce(nullif(current_setting('finora.txn', true),''), gen_random_uuid()::text);
  v_existing record;
  v_lock bigint;
  v_lineno int := 0;
  v_line record;
  v_dims jsonb;
  v_dir_kind text := coalesce(nullif(p_event->>'postingKind',''), nullif(p_event->>'voucherType',''), '');
  v_dir_debit text := '';
  v_dir_credit text := '';
  v_dir_profile record;
  v_mode text := lower(coalesce(nullif(p_event->>'mode',''), 'posted'));
begin
  -- 4.1 پیش‌شرط‌ها
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if not public.has_active_license() then
    raise exception '%', public.finora_ledger_error('FINORA_LICENSE_REQUIRED') using errcode='42501';
  end if;
  perform set_config('finora.txn', v_txn, true);

  if v_mode not in ('posted','draft') then
    raise exception '%', public.finora_ledger_error('FINORA_MODE_INVALID', v_mode) using errcode='22023';
  end if;
  if v_company = '' then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_REQUIRED') using errcode='22023';
  end if;
  if v_fy = '' then
    raise exception '%', public.finora_ledger_error('FINORA_FISCAL_YEAR_REQUIRED') using errcode='22023';
  end if;
  if v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception '%', public.finora_ledger_error('FINORA_DATE_FORMAT', v_date) using errcode='22023';
  end if;

  if not exists (
    select 1 from public.records r
    where r.owner_id=v_uid and r.collection='companies' and r.id=v_company
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_NOT_FOUND', v_company) using errcode='22023';
  end if;

  -- 4.2 سال مالی: وجود، باز بودن، و قرار گرفتن تاریخ در بازه
  select r.data into v_existing
  from public.records r
  where r.owner_id=v_uid and r.collection='fiscalYears' and r.id=v_fy;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_FISCAL_YEAR_NOT_FOUND', v_fy) using errcode='22023';
  end if;
  if coalesce(v_existing.data->>'status','open') = 'locked' then
    raise exception '%', public.finora_ledger_error('FINORA_PERIOD_LOCKED', v_fy) using errcode='22023';
  end if;
  if coalesce(v_existing.data->>'startDate','') <> '' and v_date < (v_existing.data->>'startDate') then
    raise exception '%', public.finora_ledger_error('FINORA_DATE_OUT_OF_PERIOD', v_date) using errcode='22023';
  end if;
  if coalesce(v_existing.data->>'endDate','') <> '' and v_date > (v_existing.data->>'endDate') then
    raise exception '%', public.finora_ledger_error('FINORA_DATE_OUT_OF_PERIOD', v_date) using errcode='22023';
  end if;

  -- 4.3 idempotency سطح منبع: قفل + بازخوانی (کلید یکتا هم لایهٔ دوم است)
  if v_source_id <> '' then
    v_lock := hashtextextended(v_uid::text||'|'||v_company||'|'||v_source_type||'|'||v_source_id||'|'||v_source_version::text, 0);
    perform pg_advisory_xact_lock(v_lock);

    select r.id, r.data into v_existing
    from public.records r
    where r.owner_id=v_uid and r.collection='journalVouchers'
      and r.data->>'status' in (case when v_mode = 'draft' then 'draft' else 'posted' end, 'reversed')
      and coalesce(r.data->>'sourceType','')=v_source_type
      and coalesce(r.data->>'sourceId','')=v_source_id
      and coalesce(nullif(r.data->>'sourceVersion','')::int,1)=v_source_version
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', true, 'idempotent', true,
        'voucherId', v_existing.id,
        'number', v_existing.data->>'number',
        'status', v_existing.data->>'status',
        'debit', (v_existing.data->>'totalDebit')::numeric,
        'credit', (v_existing.data->>'totalCredit')::numeric,
        'sourceType', v_source_type, 'sourceId', v_source_id, 'sourceVersion', v_source_version,
        'txnId', v_txn);
    end if;
  end if;

  -- 4.3ب — F03: جهت بدهکار/بستانکار طبق پروفایل ثبت خودکار، **پیش از هر نوشتن**.
  -- نقص اثبات‌شده: مسیر فروش (`finora_post_sale`) در نهایت به همین تابع می‌رسد و
  -- این تابع هیچ سنجش جهتی نداشت؛ پس فروش با جهت معکوس پروفایل قطعی می‌شد
  -- (سند با اثر معکوس در دفتر). گارد در پایین‌ترین لایه گذاشته می‌شود تا هر
  -- مسیری که به `finora_post_event` می‌رسد، همین قاعده را داشته باشد.
  -- اگر پروفایلی تعریف نشده باشد، رفتار قبلی حفظ می‌شود (بدون تغییر دامنه).
  if v_dir_kind <> '' then
    select * into v_dir_profile
    from public.records r
    where r.owner_id = v_uid and r.collection = 'postingProfiles'
      and coalesce(r.data->>'companyId','') = v_company
      and coalesce(r.data->>'kind','') = v_dir_kind
      and coalesce((r.data->>'active')::boolean, true)
    limit 1;
    if found then
      v_dir_debit  := coalesce(v_dir_profile.data->>'debitAccountId','');
      v_dir_credit := coalesce(v_dir_profile.data->>'creditAccountId','');
      if v_dir_debit <> '' and v_dir_credit <> '' then
        if exists (
          select 1 from jsonb_array_elements(
            case when jsonb_typeof(v_lines) = 'array' then v_lines else '[]'::jsonb end) x
           where (coalesce(x->>'accountId','') = v_dir_debit  and coalesce(public.finora_try_numeric(x->>'credit'),0) > 0)
              or (coalesce(x->>'accountId','') = v_dir_credit and coalesce(public.finora_try_numeric(x->>'debit'),0)  > 0)
        ) then
          raise exception '%', public.finora_ledger_error('FINORA_POSTING_DIRECTION_MISMATCH',
            v_dir_kind || ':' || v_dir_debit || '/' || v_dir_credit) using errcode='22023';
        end if;
        if not exists (
          select 1 from jsonb_array_elements(
            case when jsonb_typeof(v_lines) = 'array' then v_lines else '[]'::jsonb end) x
           where coalesce(x->>'accountId','') = v_dir_debit
             and coalesce(public.finora_try_numeric(x->>'debit'),0) > 0
        ) then
          raise exception '%', public.finora_ledger_error('FINORA_POSTING_DIRECTION_MISSING', v_dir_kind) using errcode='22023';
        end if;
      end if;
    end if;
  end if;

  -- 4.4 اعتبارسنجی کامل آرتیکل‌ها (قبل از هر نوشتن)
  select * into v_totals from public.finora_ledger_validate_lines(v_uid, v_company, v_lines);

  -- 4.5 شماره
  v_number := nullif(p_event->>'number','');
  if v_number is null then
    v_number := public.finora_ledger_next_number(v_uid, v_company, v_fy::uuid);
  elsif exists (
    select 1 from public.records r
    where r.owner_id=v_uid and r.collection='journalVouchers'
      and r.data->>'companyId'=v_company and r.data->>'fiscalYearId'=v_fy
      and r.data->>'number'=v_number
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_DUPLICATE_NUMBER', v_number) using errcode='23505';
  end if;

  -- 4.6 نوشتن سند (posted، نه draft: دروازهٔ اتمیک)، آرتیکل‌ها و تفصیلی‌ها
  v_voucher_id := 'JV' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20));

  insert into public.records(owner_id, collection, id, data)
  values (v_uid, 'journalVouchers', v_voucher_id, jsonb_build_object(
    'id', v_voucher_id,
    'companyId', v_company,
    'fiscalYearId', v_fy,
    'number', v_number,
    'date', v_date,
    'description', coalesce(p_event->>'description',''),
    'reference', coalesce(p_event->>'reference',''),
    'voucherType', v_voucher_type,
    -- سند ابتدا draft درج می‌شود تا گارد «فرزند زیر سند قطعی» آرتیکل‌های خودِ همین
    -- تراکنش را مسدود نکند؛ در پایان همین تراکنش به posted تبدیل می‌شود.
    'status', 'draft',
    'sourceType', v_source_type,
    'sourceId', v_source_id,
    'sourceVersion', v_source_version,
    'totalDebit', v_totals.debit,
    'totalCredit', v_totals.credit,
    'createdAt', now(),
    'createdBy', v_uid,
    'postedAt', now(),
    'postedBy', v_uid,
    'postingTxnId', v_txn,
    'postingEngine', 'finora_post_event/v1',
    'eventId', nullif(v_event_id,'')
  ));

  for v_line in
    select x, ord from jsonb_array_elements(v_lines) with ordinality as t(x, ord)
  loop
    v_lineno := v_lineno + 1;
    insert into public.records(owner_id, collection, id, data)
    values (v_uid, 'journalLines', 'JL' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)), jsonb_build_object(
      'companyId', v_company,
      'voucherId', v_voucher_id,
      'lineNo', v_lineno,
      'accountId', v_line.x->>'accountId',
      'debit', coalesce((v_line.x->>'debit')::numeric, 0),
      'credit', coalesce((v_line.x->>'credit')::numeric, 0),
      'description', coalesce(v_line.x->>'description','')
    ));

    v_dims := coalesce(v_line.x->'dimensions','[]'::jsonb);
    if jsonb_array_length(v_dims) > 0 then
      insert into public.records(owner_id, collection, id, data)
      select v_uid, 'journalLineDimensions',
             'JLD' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)),
             jsonb_build_object(
               'companyId', v_company,
               'voucherId', v_voucher_id,
               'journalLineId', (select l.id from public.records l
                                 where l.owner_id=v_uid and l.collection='journalLines'
                                   and l.data->>'voucherId'=v_voucher_id
                                   and (l.data->>'lineNo')::int = v_lineno),
               'dimensionTypeId', d->>'dimensionTypeId',
               'dimensionValueId', d->>'dimensionValueId')
      from jsonb_array_elements(v_dims) d;
    end if;
  end loop;

  -- 4.7 وضعیت نهایی. حالت draft (ذخیرهٔ عادی سند منبع، مثل خرید) سند را
  -- **موقت** می‌گذارد؛ تبدیل draft→posted اقدام جداست. در حالت posted همان
  -- تبدیل اتمیک قبلی در همین تراکنش انجام می‌شود (بدون تغییر رفتار).
  if v_mode = 'posted' then
    update public.records
       set data = data || jsonb_build_object(
         'status','posted',
         'postedAt', now(),
         'postedBy', v_uid,
         'totalDebit', v_totals.debit,
         'totalCredit', v_totals.credit)
     where owner_id=v_uid and collection='journalVouchers' and id=v_voucher_id;
  end if;

  -- 4.8 ممیزی append-only (شاهد تغییرناپذیر رخداد)
  insert into public.records(owner_id, collection, id, data)
  values (v_uid, 'enterpriseAudit', 'EA' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)), jsonb_build_object(
    'companyId', v_company,
    'action', case when v_mode = 'draft' then 'draft' else 'post' end,
    'entity', 'journalVoucher',
    'entityId', v_voucher_id,
    'voucherNumber', v_number,
    'sourceType', v_source_type,
    'sourceId', v_source_id,
    'sourceVersion', v_source_version,
    'eventId', nullif(v_event_id,''),
    'debit', v_totals.debit,
    'credit', v_totals.credit,
    'at', now()
  ));

  return jsonb_build_object(
    'ok', true, 'idempotent', false,
    'voucherId', v_voucher_id,
    'number', v_number,
    'status', case when v_mode = 'draft' then 'draft' else 'posted' end,
    'debit', v_totals.debit,
    'credit', v_totals.credit,
    'lineCount', v_lineno,
    'sourceType', v_source_type, 'sourceId', v_source_id, 'sourceVersion', v_source_version,
    'txnId', v_txn);
end $$;
