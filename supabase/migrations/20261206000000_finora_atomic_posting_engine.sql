-- =====================================================================
-- Finora R1 / M01 — Atomic Posting Engine (v1)
-- =====================================================================
-- هدف: انتقال اقتدار ثبت سند از مرورگر به یک تراکنش سمت سرور.
-- مرجع: سند مادر فصل ۲۵۲ (Accounting Event Contract) و فصل ۲۵۱ بند ۲۵۱٫۶
--       قاعدهٔ بالادستی ۳: «هیچ سرویس دامنه‌ای مستقیماً دفترکل را تغییر نمی‌دهد».
--
-- دامنهٔ این مهاجرت (فقط افزودنی):
--   * public.finora_ledger_validate_lines(jsonb)      → اعتبارسنجی آرتیکل‌ها
--   * public.finora_ledger_next_number(uuid,uuid)     → شماره‌گذاری تراکنشی
--   * public.finora_sync_records_v2(jsonb,jsonb,jsonb)→ همگامی با optimistic concurrency
--   * public.finora_post_event(jsonb)                 → registrar اتمیک رخداد مالی
--   * public.finora_reverse_voucher(text,text,text)   → برگشت با سند جبرانی
--   * trigger: قفل INSERT فرزندان سند posted
--
-- rollback (کامل و بی‌ریسک، هیچ داده‌ای حذف نمی‌شود):
--   drop function if exists public.finora_post_event(jsonb);
--   drop function if exists public.finora_reverse_voucher(text,text,text);
--   drop function if exists public.finora_sync_records_v2(jsonb,jsonb,jsonb);
--   drop function if exists public.finora_ledger_next_number(uuid,uuid);
--   drop function if exists public.finora_ledger_validate_lines(jsonb);
--   drop trigger if exists trg_finora_guard_posted_journal_children_insert on public.records;
--   drop function if exists public.finora_guard_posted_journal_children_insert();
--
-- سازگاری: اسکیمای records، محدودیت collection، ایندکس‌های ux_finora_* و
-- گاردهای موجود مخزن دست نمی‌خورند؛ هیچ ستونی تغییر نمی‌کند.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0) کد خطاهای پایدار برای مصرف‌کننده (کلاینت/ایجنت) — بدون parse متن
-- ---------------------------------------------------------------------
create or replace function public.finora_ledger_error(p_code text, p_detail text default '')
returns text language sql immutable set search_path = public as $$
  select p_code || case when coalesce(p_detail,'') = '' then '' else ': ' || p_detail end
$$;

-- ---------------------------------------------------------------------
-- 1) اعتبارسنجی آرتیکل‌ها (تعادل، علامت، حساب ثبت‌پذیر، تفصیلی واجب/ممنوع)
--    خروجی: جمع بدهکار و بستانکار. هر نقض → exception با کد FINORA_*
-- ---------------------------------------------------------------------
create or replace function public.finora_ledger_validate_lines(p_owner uuid, p_company text, p_lines jsonb)
returns table (debit numeric, credit numeric)
language plpgsql security invoker set search_path = public as $$
declare
  v_count int;
  v_account record;
  v_debit numeric := 0;
  v_credit numeric := 0;
  v_d numeric;
  v_c numeric;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception '%', public.finora_ledger_error('FINORA_LINES_REQUIRED') using errcode='22023';
  end if;
  v_count := jsonb_array_length(p_lines);
  if v_count < 2 then
    raise exception '%', public.finora_ledger_error('FINORA_MIN_TWO_LINES', v_count::text) using errcode='22023';
  end if;

  for v_account in
    select
      coalesce(x->>'accountId','')                              as account_id,
      coalesce((x->>'debit')::numeric, 0)                        as debit,
      coalesce((x->>'credit')::numeric, 0)                       as credit,
      coalesce(x->'dimensions','[]'::jsonb)                      as dims,
      ord
    from jsonb_array_elements(p_lines) with ordinality as t(x, ord)
  loop
    if v_account.account_id = '' then
      raise exception '%', public.finora_ledger_error('FINORA_ACCOUNT_REQUIRED', 'line '||v_account.ord) using errcode='22023';
    end if;

    -- حساب باید وجود داشته، فعال و postingAllowed باشد و به همان شرکت/مالک تعلق داشته باشد
    if not exists (
      select 1 from public.records r
      where r.owner_id = p_owner and r.collection='accounts' and r.id = v_account.account_id
        and coalesce(r.data->>'companyId','') = p_company
        and coalesce((r.data->>'active')::boolean, true)
        and coalesce((r.data->>'postingAllowed')::boolean, false)
    ) then
      raise exception '%', public.finora_ledger_error('FINORA_INVALID_ACCOUNT', v_account.account_id) using errcode='22023';
    end if;

    v_d := v_account.debit; v_c := v_account.credit;
    if v_d <> trunc(v_d) or v_c <> trunc(v_c) then
      raise exception '%', public.finora_ledger_error('FINORA_NON_INTEGER_AMOUNT', 'line '||v_account.ord) using errcode='22023';
    end if;
    if v_d < 0 or v_c < 0 then
      raise exception '%', public.finora_ledger_error('FINORA_NEGATIVE_AMOUNT', 'line '||v_account.ord) using errcode='22023';
    end if;
    if v_d = 0 and v_c = 0 then
      raise exception '%', public.finora_ledger_error('FINORA_ZERO_LINE', 'line '||v_account.ord) using errcode='22023';
    end if;
    if v_d > 0 and v_c > 0 then
      raise exception '%', public.finora_ledger_error('FINORA_LINE_BOTH_SIDES', 'line '||v_account.ord) using errcode='22023';
    end if;

    -- تفصیلی: نوع باید وجود داشته باشد، ممنوع نباشد، واجب جا نیفتاده باشد، مقدار معتبر باشد
    if jsonb_typeof(v_account.dims) <> 'array' then
      raise exception '%', public.finora_ledger_error('FINORA_DIMENSIONS_SHAPE', 'line '||v_account.ord) using errcode='22023';
    end if;

    if exists (
      select 1
      from jsonb_array_elements(v_account.dims) d
      group by (d->>'dimensionTypeId')
      having count(*) > 1
    ) then
      raise exception '%', public.finora_ledger_error('FINORA_DUPLICATE_DIMENSION_TYPE', 'line '||v_account.ord) using errcode='22023';
    end if;

    if exists (
      select 1 from jsonb_array_elements(v_account.dims) d
      where coalesce(d->>'dimensionTypeId','') = ''
         or coalesce(d->>'dimensionValueId','') = ''
         or not exists (
              select 1 from public.records t
              where t.owner_id = p_owner and t.collection='dimensionTypes' and t.id = d->>'dimensionTypeId'
            )
         or not exists (
              select 1 from public.records vl
              where vl.owner_id = p_owner and vl.collection='dimensionValues'
                and vl.id = d->>'dimensionValueId'
                and coalesce(vl.data->>'dimensionTypeId','') = d->>'dimensionTypeId'
                and coalesce((vl.data->>'active')::boolean, true)
            )
    ) then
      raise exception '%', public.finora_ledger_error('FINORA_INVALID_DIMENSION_VALUE', 'line '||v_account.ord) using errcode='22023';
    end if;

    -- قاعدهٔ حساب×تفصیلی: ممنوع (unavailable) نشود، واجب (required) جا نیفتد
    if exists (
      select 1 from public.records rl
      where rl.owner_id = p_owner and rl.collection='accountDimensionRules'
        and rl.data->>'accountId' = v_account.account_id
        and coalesce((rl.data->>'active')::boolean, true)
        and rl.data->>'applicability' = 'unavailable'
        and exists (select 1 from jsonb_array_elements(v_account.dims) d
                    where d->>'dimensionTypeId' = rl.data->>'dimensionTypeId')
    ) then
      raise exception '%', public.finora_ledger_error('FINORA_DIMENSION_NOT_ALLOWED', 'line '||v_account.ord) using errcode='22023';
    end if;

    if exists (
      select 1 from public.records rl
      where rl.owner_id = p_owner and rl.collection='accountDimensionRules'
        and rl.data->>'accountId' = v_account.account_id
        and coalesce((rl.data->>'active')::boolean, true)
        and rl.data->>'applicability' = 'required'
        and not exists (select 1 from jsonb_array_elements(v_account.dims) d
                        where d->>'dimensionTypeId' = rl.data->>'dimensionTypeId')
    ) then
      raise exception '%', public.finora_ledger_error('FINORA_DIMENSION_REQUIRED', 'line '||v_account.ord) using errcode='22023';
    end if;

    v_debit := v_debit + v_d;
    v_credit := v_credit + v_c;
  end loop;

  if v_debit <> v_credit then
    raise exception '%', public.finora_ledger_error('FINORA_UNBALANCED', v_debit::text||' vs '||v_credit::text) using errcode='22023';
  end if;
  if v_debit <= 0 then
    raise exception '%', public.finora_ledger_error('FINORA_ZERO_TOTAL') using errcode='22023';
  end if;

  debit := v_debit; credit := v_credit;
  return next;
end $$;

-- ---------------------------------------------------------------------
-- 2) شماره‌گذاری تراکنشی — قفل advisory به‌ازای (مالک، شرکت، سال مالی)
--    بدون قفل، دو نشست هم‌زمان می‌توانند یک شماره بگیرند.
-- ---------------------------------------------------------------------
create or replace function public.finora_ledger_next_number(p_owner uuid, p_company text, p_fiscal uuid)
returns text
language plpgsql security invoker set search_path = public as $$
declare v_lock bigint; v_next int;
begin
  v_lock := hashtextextended(coalesce(p_owner::text,'')||'|'||coalesce(p_company,'')||'|'||coalesce(p_fiscal::text,''), 0);
  perform pg_advisory_xact_lock(v_lock);

  select coalesce(max(case when coalesce(r.data->>'number','') ~ '^[0-9]{1,9}$'
                           then (r.data->>'number')::int end), 0) + 1
    into v_next
  from public.records r
  where r.owner_id = p_owner
    and r.collection = 'journalVouchers'
    and coalesce(r.data->>'companyId','') = p_company
    and coalesce(r.data->>'fiscalYearId','') = coalesce(p_fiscal::text,'');

  return greatest(v_next, 1)::text;
end $$;

-- ---------------------------------------------------------------------
-- 3) همگامی با optimistic concurrency (نسخهٔ قبلی overwrite کور بود)
--    p_expected_versions: {"<collection>::<id>": <version>}
--    رفتار: تعارض → FINORA_VERSION_CONFLICT و هیچ نوشتنی انجام نمی‌شود.
-- ---------------------------------------------------------------------
create or replace function public.finora_sync_records_v2(
  p_upserts jsonb,
  p_deletes jsonb,
  p_expected_versions jsonb
) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_item record;
  v_key text;
  v_expected int;
  v_actual int;
  v_result jsonb := '[]'::jsonb;
  v_new_version int;
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if not public.has_active_license() then
    raise exception '%', public.finora_ledger_error('FINORA_LICENSE_REQUIRED') using errcode='42501';
  end if;
  if p_expected_versions is not null and jsonb_typeof(p_expected_versions) <> 'object' then
    raise exception '%', public.finora_ledger_error('FINORA_VERSION_MAP_SHAPE') using errcode='22023';
  end if;

  -- 1) کل تعارض‌ها قبل از اولین نوشتن بررسی می‌شوند (fail-before-write)
  for v_item in
    select x.collection, x.id
    from jsonb_to_recordset(coalesce(p_upserts,'[]'::jsonb)) as x(collection text, id text, data jsonb)
  loop
    v_key := v_item.collection || '::' || v_item.id;
    if p_expected_versions ? v_key then
      v_expected := (p_expected_versions->>v_key)::int;
      select coalesce((r.data->>'version')::int, 1) into v_actual
      from public.records r
      where r.owner_id = v_uid and r.collection = v_item.collection and r.id = v_item.id;
      if found and v_actual <> v_expected then
        raise exception '%', public.finora_ledger_error('FINORA_VERSION_CONFLICT',
          v_key||' expected '||v_expected||' actual '||v_actual) using errcode='40001';
      end if;
    end if;
  end loop;

  -- 2) نوشتن با افزایش خودکار نسخه
  for v_item in
    select x.collection, x.id, x.data
    from jsonb_to_recordset(coalesce(p_upserts,'[]'::jsonb)) as x(collection text, id text, data jsonb)
  loop
    insert into public.records(owner_id, collection, id, data)
    values (v_uid, v_item.collection, v_item.id, jsonb_set(coalesce(v_item.data,'{}'::jsonb), '{version}', '1'::jsonb, true))
    on conflict (owner_id, collection, id) do update
      set data = jsonb_set(
                   excluded.data,
                   '{version}',
                   to_jsonb(coalesce((public.records.data->>'version')::int, 1) + 1),
                   true)
    returning coalesce((data->>'version')::int, 1) into v_new_version;

    v_result := v_result || jsonb_build_object(
      'collection', v_item.collection, 'id', v_item.id, 'version', v_new_version);
  end loop;

  -- 3) حذف‌ها فقط با نسخهٔ منطبق
  for v_item in
    select d.collection, d.id
    from jsonb_to_recordset(coalesce(p_deletes,'[]'::jsonb)) as d(collection text, id text)
  loop
    v_key := v_item.collection || '::' || v_item.id;
    if p_expected_versions ? v_key then
      select coalesce((r.data->>'version')::int,1) into v_actual
      from public.records r
      where r.owner_id=v_uid and r.collection=v_item.collection and r.id=v_item.id;
      if found and v_actual <> (p_expected_versions->>v_key)::int then
        raise exception '%', public.finora_ledger_error('FINORA_VERSION_CONFLICT', v_key) using errcode='40001';
      end if;
    end if;
    delete from public.records
    where owner_id=v_uid and collection=v_item.collection and id=v_item.id;
  end loop;

  return jsonb_build_object('ok', true, 'written', v_result);
end $$;

-- ---------------------------------------------------------------------
-- 4) ثبت اتمیک رخداد مالی — قلب R1
--    ورودی (همه اجباری مگر ذکر شود):
--      eventId        شناسهٔ رخداد (idempotency سطح رخداد)  [اختیاری]
--      companyId      شناسهٔ شرکت
--      fiscalYearId   شناسهٔ سال مالی
--      date           تاریخ سند (متن جلالی، مانند کلاینت)
--      description    شرح
--      reference      [اختیاری]
--      voucherType    manual|sale|purchase|receipt|payment|expense|income|...
--      sourceType     نوع منبع (sale, purchase, ... , manual)
--      sourceId       شناسهٔ سند منبع [برای manual خالی]
--      sourceVersion  نسخهٔ منبع [پیش‌فرض 1]
--      number         [اختیاری] اگر نباشد سرور شماره می‌دهد
--      lines[]        آرتیکل‌ها {accountId, debit, credit, description, dimensions[]}
--    خروجی: voucherId، number، debit، credit، idempotent، txnId
-- ---------------------------------------------------------------------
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
begin
  -- 4.1 پیش‌شرط‌ها
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if not public.has_active_license() then
    raise exception '%', public.finora_ledger_error('FINORA_LICENSE_REQUIRED') using errcode='42501';
  end if;
  perform set_config('finora.txn', v_txn, true);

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
      and r.data->>'status' in ('posted','reversed')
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

  -- 4.7 تبدیل اتمیک draft→posted در همان تراکنش (آخرین قدم نوشتن سند)
  update public.records
     set data = data || jsonb_build_object(
       'status','posted',
       'postedAt', now(),
       'postedBy', v_uid,
       'totalDebit', v_totals.debit,
       'totalCredit', v_totals.credit)
   where owner_id=v_uid and collection='journalVouchers' and id=v_voucher_id;

  -- 4.8 ممیزی append-only (شاهد تغییرناپذیر رخداد)
  insert into public.records(owner_id, collection, id, data)
  values (v_uid, 'enterpriseAudit', 'EA' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)), jsonb_build_object(
    'companyId', v_company,
    'action', 'post',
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
    'status', 'posted',
    'debit', v_totals.debit,
    'credit', v_totals.credit,
    'lineCount', v_lineno,
    'sourceType', v_source_type, 'sourceId', v_source_id, 'sourceVersion', v_source_version,
    'txnId', v_txn);
end $$;

-- ---------------------------------------------------------------------
-- 5) برگشت: سند جبرانی posted + تغییر وضعیت اصل به reversed (مجاز طبق گارد)
-- ---------------------------------------------------------------------
create or replace function public.finora_reverse_voucher(p_voucher_id text, p_date text, p_reason text)
returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_orig record;
  v_lines jsonb;
  v_new text;
  v_number text;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if coalesce(trim(p_reason),'') = '' then
    raise exception '%', public.finora_ledger_error('FINORA_REVERSAL_REASON_REQUIRED') using errcode='22023';
  end if;

  select r.data into v_orig
  from public.records r
  where r.owner_id=v_uid and r.collection='journalVouchers' and r.id=p_voucher_id
  for update;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_VOUCHER_NOT_FOUND', p_voucher_id) using errcode='22023';
  end if;
  if coalesce(v_orig.data->>'status','') <> 'posted' then
    raise exception '%', public.finora_ledger_error('FINORA_ONLY_POSTED_REVERSIBLE', coalesce(v_orig.data->>'status','')) using errcode='22023';
  end if;
  if coalesce(v_orig.data->>'reversalVoucherId','') <> '' then
    raise exception '%', public.finora_ledger_error('FINORA_ALREADY_REVERSED', v_orig.data->>'reversalVoucherId') using errcode='22023';
  end if;

  select jsonb_agg(jsonb_build_object(
           'accountId', l.data->>'accountId',
           'debit', coalesce((l.data->>'credit')::numeric,0),
           'credit', coalesce((l.data->>'debit')::numeric,0),
           'description', 'برگشت: '||coalesce(l.data->>'description',''),
           'dimensions', coalesce((
              select jsonb_agg(jsonb_build_object('dimensionTypeId', d.data->>'dimensionTypeId',
                                                  'dimensionValueId', d.data->>'dimensionValueId'))
              from public.records d
              where d.owner_id=v_uid and d.collection='journalLineDimensions'
                and d.data->>'journalLineId' = l.id), '[]'::jsonb)
         ) order by (l.data->>'lineNo')::int)
    into v_lines
  from public.records l
  where l.owner_id=v_uid and l.collection='journalLines'
    and l.data->>'voucherId' = p_voucher_id;

  if v_lines is null then
    raise exception '%', public.finora_ledger_error('FINORA_VOUCHER_HAS_NO_LINES', p_voucher_id) using errcode='22023';
  end if;

  v_result := public.finora_post_event(jsonb_build_object(
    'companyId', v_orig.data->>'companyId',
    'fiscalYearId', v_orig.data->>'fiscalYearId',
    'date', coalesce(nullif(p_date,''), v_orig.data->>'date'),
    'description', 'برگشت سند '||coalesce(v_orig.data->>'number',''),
    'reference', coalesce(v_orig.data->>'reference',''),
    'voucherType', 'reversal',
    'sourceType', 'reversal',
    'sourceId', p_voucher_id,
    'sourceVersion', 1,
    'lines', v_lines));

  v_new := v_result->>'voucherId';
  v_number := v_result->>'number';

  update public.records
     -- توجه: گارد موجود مخزن (finora_guard_posted_journal) فقط و فقط کلیدهای
     -- status/reversalVoucherId/reversedAt را در گذار posted→reversed می‌پذیرد.
     -- دلیل برگشت در شرح سند جبرانی و رکورد ممیزی نگه داشته می‌شود، نه اینجا.
     set data = data || jsonb_build_object(
       'status','reversed',
       'reversalVoucherId', v_new,
       'reversedAt', now())
   where owner_id=v_uid and collection='journalVouchers' and id=p_voucher_id;

  insert into public.records(owner_id, collection, id, data)
  values (v_uid, 'enterpriseAudit', 'EA' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)), jsonb_build_object(
    'companyId', v_orig.data->>'companyId',
    'action', 'reverse',
    'entity', 'journalVoucher',
    'entityId', p_voucher_id,
    'reversalVoucherId', v_new,
    'reason', trim(p_reason),
    'at', now()
  ));

  return jsonb_build_object(
    'ok', true,
    'reversalVoucherId', v_new,
    'reversalNumber', v_number,
    'originalVoucherId', p_voucher_id,
    'originalStatus', 'reversed',
    'debit', (v_result->>'debit')::numeric,
    'credit', (v_result->>'credit')::numeric,
    'txnId', v_result->>'txnId');
end $$;

-- ---------------------------------------------------------------------
-- 6) بستن شکاف P0 شناخته‌شده: درج فرزند زیر سند posted
--    گارد موجود فقط UPDATE/DELETE را می‌بست؛ INSERT باز بود.
-- ---------------------------------------------------------------------
create or replace function public.finora_guard_posted_journal_children_insert()
returns trigger language plpgsql security invoker set search_path = public as $$
declare v_vid text; v_status text;
begin
  if new.collection not in ('journalLines','journalLineDimensions') then
    return new;
  end if;
  v_vid := new.data->>'voucherId';
  if coalesce(v_vid,'') = '' then
    raise exception '%', public.finora_ledger_error('FINORA_LINE_WITHOUT_VOUCHER') using errcode='22023';
  end if;

  select r.data->>'status' into v_status
  from public.records r
  where r.owner_id=new.owner_id and r.collection='journalVouchers' and r.id=v_vid;

  if v_status in ('posted','reversed') then
    raise exception '%', public.finora_ledger_error('FINORA_POSTED_CHILDREN_IMMUTABLE', v_vid) using errcode='22023';
  end if;
  return new;
end $$;

drop trigger if exists trg_finora_guard_posted_journal_children_insert on public.records;
create trigger trg_finora_guard_posted_journal_children_insert
before insert on public.records
for each row execute function public.finora_guard_posted_journal_children_insert();

-- ---------------------------------------------------------------------
-- 7) دسترسی‌ها: فقط کاربر احرازهویت‌شده؛ هیچ anon/public
-- ---------------------------------------------------------------------
revoke all on function public.finora_post_event(jsonb) from public, anon;
revoke all on function public.finora_reverse_voucher(text,text,text) from public, anon;
revoke all on function public.finora_sync_records_v2(jsonb,jsonb,jsonb) from public, anon;
revoke all on function public.finora_ledger_next_number(uuid,text,uuid) from public, anon;
revoke all on function public.finora_ledger_validate_lines(uuid,text,jsonb) from public, anon;

grant execute on function public.finora_post_event(jsonb) to authenticated;
grant execute on function public.finora_reverse_voucher(text,text,text) to authenticated;
grant execute on function public.finora_sync_records_v2(jsonb,jsonb,jsonb) to authenticated;

comment on function public.finora_post_event(jsonb) is
  'Finora R1/M01: تنها دروازهٔ مجاز ثبت سند مالی. اتمیک، idempotent، با شماره‌گذاری تراکنشی و ممیزی append-only.';
