-- ============================================================================
-- FINORA — چرخهٔ عمر سند پیش‌نویس متصل به منبع (F02)
-- ============================================================================
-- ⚠️ وضعیت: **اعمال‌نشده**. پیش‌نویس قرارداد؛ اجرا روی Supabase واقعی نیازمند
--    مجوز صریح است.
--
-- مسئلهٔ باز (F02): «وجود journalVoucherId به‌تنهایی قطعی نیست». تا پیش از این
-- فایل، دو حالت سالم وجود نداشت:
--   ۱) پیش‌نویس متصل معتبر قابل ویرایش نبود: ویرایش منبع، آرتیکل‌های سند متصل
--      را به‌روزرسانی نمی‌کرد؛ در نتیجه یا سند قدیمی می‌ماند یا کاربر مجبور بود
--      سند تازه بسازد (و همان سند تکراری/بی‌مالک می‌شد).
--   ۲) قطعی‌سازی همان پیش‌نویس متصل، توسط finora_post_event سند **تازه** می‌ساخت
--      و پیوند قبلی را رها می‌کرد.
--
-- قرارداد این فایل:
--   finora_ledger_replace_lines(...)  جایگزینی اتمیک آرتیکل‌های یک سند draft
--   finora_update_source_event(...)   ذخیرهٔ ویرایش: منبع + آرتیکل‌ها در یک تراکنش
--   finora_post_source_event(...)     بازتعریف‌شده: اگر پیوند به draft معتبر باشد،
--                                     همان سند قطعی می‌شود (نه سند تازه)
--
-- تضمین‌ها:
--   * قفل ردیف منبع (FOR UPDATE) در هر دو مسیر ⇒ ویرایش و قطعی‌سازی هم‌زمان
--     سریال می‌شوند؛ نمی‌توان پیش‌نویس را ویرایش کرد و هم‌زمان قطعی کرد.
--   * پیوند به سند posted/reversed در ویرایش ⇒ FINORA_SOURCE_LINK_NOT_DRAFT
--     (تاریخچهٔ قطعی بازنویسی نمی‌شود؛ اصلاح فقط با سند اصلاحی).
--   * پیوند به سند ناموجود/شرکت دیگر ⇒ FINORA_SOURCE_LINK_INVALID.
--   * تغییر پیوند به سند دیگر ⇒ FINORA_SOURCE_LINK_CHANGE (پیوند یک‌بار تعیین می‌شود).
--   * هر نوشتن یا کامل است یا هیچ؛ شمارهٔ سند پیش‌نویس دست نمی‌خورد.
--   * وضعیت منبع پس از ویرایش همچنان draft است (تولد/قطعیت فقط با ثبت).
--
-- SECURITY INVOKER حفظ می‌شود؛ RLS و مالکیت برای فراخوان اعمال می‌شود.
--
-- برگشت (rollback):
--   drop function if exists public.finora_update_source_event(jsonb);
--   drop function if exists public.finora_ledger_replace_lines(uuid,text,text,jsonb);
--   سپس نسخهٔ پیشین finora_post_source_event از فایل 20261206170000 دوباره اعمال شود.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) جایگزینی اتمیک آرتیکل‌ها (+ تفصیلی) برای سندی که هنوز draft است.
--    گاردهای مخزن، حذف/ویرایش آرتیکل سند posted/reversed را رد می‌کنند؛ این
--    تابع همان گاردها را دور نمی‌زند، فقط برای draft مجاز است.
-- ---------------------------------------------------------------------------
create or replace function public.finora_ledger_replace_lines(
  p_owner uuid, p_company text, p_voucher_id text, p_lines jsonb
) returns table (debit numeric, credit numeric)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
  v_totals record;
  v_line jsonb;
  v_line_id text;
  v_ord int := 0;
  v_dims jsonb;
  v_dim jsonb;
begin
  select coalesce(r.data->>'status','') into v_status
    from public.records r
   where r.owner_id = p_owner and r.collection = 'journalVouchers' and r.id = p_voucher_id
     for update;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_VOUCHER_NOT_FOUND', p_voucher_id) using errcode='22023';
  end if;
  if v_status <> 'draft' then
    raise exception '%', public.finora_ledger_error('FINORA_VOUCHER_NOT_DRAFT', p_voucher_id || ' status=' || v_status) using errcode='22023';
  end if;

  -- اعتبارسنجی کامل پیش از هر حذف/درج (تعادل، حساب، تفصیلی واجب/ممنوع)
  select * into v_totals from public.finora_ledger_validate_lines(p_owner, p_company, p_lines);

  delete from public.records d
   where d.owner_id = p_owner and d.collection = 'journalLineDimensions'
     and d.data->>'voucherId' = p_voucher_id;
  delete from public.records l
   where l.owner_id = p_owner and l.collection = 'journalLines'
     and l.data->>'voucherId' = p_voucher_id;

  for v_line in select x from jsonb_array_elements(p_lines) with ordinality as t(x, ord) loop
    v_ord := v_ord + 1;
    v_line_id := 'JL' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20));
    insert into public.records(owner_id, collection, id, data)
    values (p_owner, 'journalLines', v_line_id, jsonb_build_object(
      'companyId', p_company,
      'voucherId', p_voucher_id,
      'lineNo', v_ord,
      'accountId', v_line->>'accountId',
      'debit', coalesce((v_line->>'debit')::numeric, 0),
      'credit', coalesce((v_line->>'credit')::numeric, 0),
      'description', coalesce(v_line->>'description','')));

    v_dims := coalesce(v_line->'dimensions','[]'::jsonb);
    for v_dim in select x from jsonb_array_elements(v_dims) x loop
      insert into public.records(owner_id, collection, id, data)
      values (p_owner, 'journalLineDimensions', 'JLD' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)),
              jsonb_build_object(
                'companyId', p_company,
                'voucherId', p_voucher_id,
                'journalLineId', v_line_id,
                'dimensionTypeId', v_dim->>'dimensionTypeId',
                'dimensionValueId', v_dim->>'dimensionValueId'));
    end loop;
  end loop;

  update public.records
     set data = data || jsonb_build_object('totalDebit', v_totals.debit, 'totalCredit', v_totals.credit)
   where owner_id = p_owner and collection = 'journalVouchers' and id = p_voucher_id;

  debit := v_totals.debit; credit := v_totals.credit;
  return next;
end $$;

-- ---------------------------------------------------------------------------
-- 2) ذخیرهٔ ویرایش منبع + سند متصل، اتمیک.
--    ورودی: همان پاکت رخداد + sourceCollection
--      lines        آرتیکل‌های تازه (اجباری)
--      sourceData   فیلدهای منبع که باید نوشته شود (اختیاری؛ فقط در سطح منبع draft)
--      sourceVersion نسخهٔ مورد انتظار منبع (اختیاری؛ optimistic concurrency)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 3) بازتعریف ثبت: اگر پیوند موجود یک draft معتبر باشد، همان سند قطعی می‌شود.
--    مسیرهای دیگر (بدون پیوند / پیوند posted) مانند پیش conserved می‌مانند.
-- ---------------------------------------------------------------------------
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

  select coalesce(sum(coalesce(public.finora_try_numeric(x->>'debit'),0)),0),
         coalesce(sum(coalesce(public.finora_try_numeric(x->>'credit'),0)),0),
         count(*)
    into v_event_debit, v_event_credit, v_event_lines
    from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                   then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x;

  v_link := coalesce(v_source.data->>'journalVoucherId','');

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

comment on function public.finora_update_source_event(jsonb) is
  'ذخیرهٔ ویرایش منبع و سند پیش‌نویس متصل در یک تراکنش با قفل ردیف منبع؛ وضعیت قطعی بازنویسی نمی‌شود.';

revoke all on function public.finora_update_source_event(jsonb) from public, anon;
revoke all on function public.finora_ledger_replace_lines(uuid,text,text,jsonb) from public, anon;
grant execute on function public.finora_update_source_event(jsonb) to authenticated;
grant execute on function public.finora_ledger_replace_lines(uuid,text,text,jsonb) to authenticated;
