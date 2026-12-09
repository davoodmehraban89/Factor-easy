-- ⚠️ اعمال‌نشده — این مهاجرت روی Supabase عملیاتی اجرا نشده است.
-- اجرا فقط با مجوز صریح همان محیط؛ rollback در پایین همان فایل.
--
-- شکاف اثبات‌شده (Issues #229 / #238 — قطعی‌سازی پیش‌نویس متصل):
--   قرارداد پروژه: «ذخیرهٔ عادی = سند موقت مرتبط؛ قطعی‌سازی = همان سند، بدون
--   سند دوم». ولی در عمل، فراخوانی `finora_post_source_event` با شناسهٔ
--   پیش‌نویسِ **موقت**، پیوند را نامعتبر می‌دید و سند **دوم** می‌ساخت؛ شاهد
--   اندازه‌گیری‌شده روی PGlite پیش از این مهاجرت:
--     DRAFT    → JVD85629B0FCDB401592EF  status=draft
--     FINALIZE → JV68AC77E8E0FA41049E71  status=posted   (دو شماره برای یک رخداد)
--   یعنی پیش‌نویس یتیم می‌ماند — همان چیزی که بند ۳ کتابچه ممنوع کرده است.
--
-- بعد از این مهاجرت:
--   * پیوند draft + محتوای یکسان ⇒ همان سند موقت به posted ارتقا می‌یابد
--     (شماره و آرتیکل‌ها حفظ می‌شوند) و منبع در همان تراکنش پیوند می‌خورد.
--   * پیوند draft + محتوای متفاوت ⇒ FINORA_SOURCE_EVENT_CONFLICT پیش از نوشتن.
--   * پیوند posted ⇒ همان رفتار idempotent قبلی، بدون نوشتن.
--   * هیچ اعتبارسنجی دیگری حذف نشده: بدنه از همان 20261206170000 آمده و فقط
--     بخش (۲) شاخه‌بندی شده است. SECURITY INVOKER و RLS دست‌نخورده‌اند.
--
-- rollback:
--   drop function if exists public.finora_finalize_draft_voucher(text,text,text,numeric,numeric,int,text);
--   و سپس اجرای دوبارهٔ فایل 20261206170000_finora_post_source_event.sql
--   برای بازگرداندن نسخهٔ قبلی تابع. هیچ داده‌ای تغییر نمی‌کند.

-- ---------------------------------------------------------------------------
-- کمکی: ارتقای سند موقت به قطعی — فقط اگر تراز، شماره‌دار و درست باشد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_finalize_draft_voucher(
  p_voucher_id text, p_source_type text, p_source_id text, p_expected_debit numeric,
  p_expected_credit numeric, p_expected_lines int, p_date text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_v record;
  v_lines int;
  v_debit numeric;
  v_credit numeric;
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;

  select r.id, r.data into v_v
    from public.records r
   where r.owner_id = v_uid and r.collection = 'journalVouchers' and r.id = p_voucher_id
   for update;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID', p_voucher_id || ' <missing>') using errcode='22023';
  end if;
  if coalesce(v_v.data->>'status','') <> 'draft' then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
      p_voucher_id || ' status=' || coalesce(v_v.data->>'status','<empty>')) using errcode='22023';
  end if;

  -- محتوای درخواست باید با پیش‌نویس یکی باشد؛ وگرنه «قطعی‌سازی» یک سند دیگر است.
  select count(*),
         coalesce(sum(coalesce(public.finora_try_numeric(l.data->>'debit'),0)),0),
         coalesce(sum(coalesce(public.finora_try_numeric(l.data->>'credit'),0)),0)
    into v_lines, v_debit, v_credit
    from public.records l
   where l.owner_id = v_uid and l.collection = 'journalLines' and l.data->>'voucherId' = p_voucher_id;

  if v_lines <> coalesce(p_expected_lines, -1)
     or v_debit <> coalesce(p_expected_debit, -1)
     or v_credit <> coalesce(p_expected_credit, -1)
     or coalesce(p_date,'') <> coalesce(v_v.data->>'date','') then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_EVENT_CONFLICT',
      p_source_id || ' finalize differs from draft voucher ' || p_voucher_id) using errcode='40001';
  end if;

  update public.records r
     set data = coalesce(r.data,'{}'::jsonb) || jsonb_build_object(
           'status','posted',
           'postedAt', to_char(now() at time zone 'Asia/Tehran','YYYY-MM-DD"T"HH24:MI:SS'),
           'finalizedFrom','draft'),
         updated_at = now()
   where r.owner_id = v_uid and r.collection = 'journalVouchers' and r.id = p_voucher_id;

  -- ممیزی: از draft به post، با همان شناسهٔ سند (نه سند تازه).
  insert into public.records(owner_id, collection, id, data)
  values (v_uid, 'enterpriseAudit', 'AUD-FIN-' || p_voucher_id,
          jsonb_build_object('companyId', v_v.data->>'companyId', 'entity','journalVoucher',
            'entityId', p_voucher_id, 'action','post', 'fromStatus','draft', 'toStatus','posted',
            'sourceType', p_source_type, 'sourceId', p_source_id,
            'at', to_char(now() at time zone 'Asia/Tehran','YYYY-MM-DD"T"HH24:MI:SS')))
  on conflict (owner_id, collection, id) do update set data = excluded.data;

  return jsonb_build_object('voucherId', p_voucher_id, 'number', v_v.data->>'number',
    'debit', v_debit, 'credit', v_credit, 'lines', v_lines);
end $$;

grant execute on function public.finora_finalize_draft_voucher(text,text,text,numeric,numeric,int,text) to authenticated;

-- ---------------------------------------------------------------------------
-- محافظ: finora_post_source_event با شاخهٔ ارتقای پیش‌نویس متصل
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
  v_source record;
  v_voucher record;
  v_link text;
  v_source_type text := coalesce(p_event->>'sourceType','');
  v_final jsonb;
  v_amount_text text;
  v_source_amount numeric;
  v_event_debit numeric := 0;
  v_event_credit numeric := 0;
  v_event_lines int := 0;
  v_existing_lines int := 0;
  v_result jsonb;
  v_allowed text[] := array['invoices','purchases','payments','expenses'];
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

  -- (۱) قفل ردیف منبع: تنها نقطهٔ سریال‌سازی. دو نشست هم‌زمان با همین شناسه،
  --     یکی پس از دیگری می‌روند؛ نه دو سند، نه دو شماره.
  select r.id, r.data into v_source
    from public.records r
   where r.owner_id = v_uid
     and r.collection = v_collection
     and r.id = v_source_id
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

  -- جمع آرتیکل‌های درخواست، برای مقایسه با منبع و با سند موجود
  select coalesce(sum(coalesce(public.finora_try_numeric(x->>'debit'), 0)), 0),
         coalesce(sum(coalesce(public.finora_try_numeric(x->>'credit'), 0)), 0),
         count(*)
    into v_event_debit, v_event_credit, v_event_lines
    from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                   then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x;

  -- پیوند از دو جا می‌آید: خود منبع، یا صریحاً از پاکت (voucherId).
  -- پیش‌نویسِ ساخته‌شده با mode='draft' منبع را پیوند نمی‌زند؛ پس بدون این
  -- ترتیب، شناسهٔ پیش‌نویس نادیده گرفته می‌شد و سند دوم ساخته می‌شد.
  v_link := coalesce(nullif(v_source.data->>'journalVoucherId',''), nullif(p_event->>'voucherId',''), '');

  -- (۲) پیوند موجود — سه حالت صریح، هیچ سومی نیست:
  --     الف) سند posted ⇒ همان رفتار idempotent قبلی (بدون هیچ نوشتن).
  --     ب) سند draft با محتوای یکسان ⇒ همین پیش‌نویس «ارتقا» می‌یابد؛ سند
  --        دوم ساخته نمی‌شود (اصلاح شکاف اثبات‌شدهٔ 20261212110000).
  --     ج) هر چیز دیگر ⇒ FINORA_SOURCE_LINK_INVALID، پیش از هر نوشتن.
  if v_link <> '' then
    select r.id, r.data into v_voucher
      from public.records r
     where r.owner_id = v_uid and r.collection = 'journalVouchers' and r.id = v_link
     for update;
    if not found then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID', v_link || ' <missing>') using errcode='22023';
    end if;
    -- اگر پیوند از پاکت آمده، باید واقعاً سند همین منبع باشد؛ وگرنه می‌شد
    -- سند منبع دیگری را «قطعی» کرد.
    if coalesce(v_voucher.data->>'sourceId','') <> ''
       and (coalesce(v_voucher.data->>'sourceId','') <> v_source_id
            or coalesce(v_voucher.data->>'sourceType','') <> coalesce(nullif(v_source_type,''), v_collection)) then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
        v_link || ' belongs to ' || coalesce(v_voucher.data->>'sourceType','?') || '/' || coalesce(v_voucher.data->>'sourceId','?')) using errcode='22023';
    end if;

    if coalesce(v_voucher.data->>'status','') = 'draft' then
      v_final := public.finora_finalize_draft_voucher(
        v_link, v_source_type, v_source_id, v_event_debit, v_event_credit, v_event_lines,
        coalesce(p_event->>'date',''));
      update public.records r
         set data = coalesce(r.data,'{}'::jsonb) || jsonb_build_object(
               'journalVoucherId', v_link,
               'accountingStatus','posted',
               'accountingPostedAt', to_char(now() at time zone 'Asia/Tehran','YYYY-MM-DD"T"HH24:MI:SS')),
             updated_at = now()
       where r.owner_id = v_uid and r.collection = v_collection and r.id = v_source_id;
      return jsonb_build_object(
        'ok', true, 'idempotent', false, 'sourceLinked', true,
        'voucherId', v_link, 'number', v_final->>'number', 'status', 'posted',
        'debit', (v_final->>'debit')::numeric, 'credit', (v_final->>'credit')::numeric,
        'sourceType', v_source_type, 'sourceId', v_source_id, 'sourceVersion', coalesce((public.finora_try_numeric(p_event->>'sourceVersion'))::int, 1),
        'finalizedFrom', 'draft');
    end if;

    if coalesce(v_voucher.data->>'status','') <> 'posted' then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
        v_link || ' status=' || coalesce(nullif(v_voucher.data->>'status',''), '<missing>')) using errcode='22023';
    end if;
    if coalesce(v_source.data->>'accountingStatus','') <> 'posted' then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
        v_source_id || ' linked but accountingStatus=' || coalesce(nullif(v_source.data->>'accountingStatus',''),'<empty>')) using errcode='22023';
    end if;

    select count(*) into v_existing_lines
      from public.records l
     where l.owner_id = v_uid and l.collection = 'journalLines'
       and l.data->>'voucherId' = v_link;

    if v_event_lines <> v_existing_lines
       or v_event_debit <> coalesce((v_voucher.data->>'totalDebit')::numeric, -1)
       or v_event_credit <> coalesce((v_voucher.data->>'totalCredit')::numeric, -1)
       or coalesce(p_event->>'date','') <> coalesce(v_voucher.data->>'date','') then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_EVENT_CONFLICT',
        v_source_id || ' replay differs from posted voucher ' || v_link) using errcode='40001';
    end if;

    return jsonb_build_object(
      'ok', true, 'idempotent', true, 'sourceLinked', true,
      'voucherId', v_voucher.id, 'number', v_voucher.data->>'number', 'status', v_voucher.data->>'status',
      'debit', (v_voucher.data->>'totalDebit')::numeric, 'credit', (v_voucher.data->>'totalCredit')::numeric,
      'sourceType', coalesce(v_voucher.data->>'sourceType',''), 'sourceId', v_source_id,
      'sourceVersion', coalesce(nullif(v_voucher.data->>'sourceVersion','')::int, 1));
  end if;

  -- (۳) منبع بدون پیوند باید قابل قطعی‌شدن باشد
  if coalesce(v_source.data->>'accountingStatus','') not in ('', 'draft') then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_NOT_DRAFT',
      v_source_id || ' accountingStatus=' || coalesce(nullif(v_source.data->>'accountingStatus',''),'<empty>')) using errcode='22023';
  end if;

  -- (۴) ثبت اتمیک از همان دروازهٔ سرور (اعتبارسنجی، شماره، آرتیکل، ممیزی)
  v_result := public.finora_post_event(
    p_event
    || jsonb_build_object(
         'sourceType', coalesce(nullif(p_event->>'sourceType',''), v_collection),
         'sourceId', v_source_id,
         'sourceVersion', coalesce((public.finora_try_numeric(p_event->>'sourceVersion'))::int, 1)));

  -- (۵) اعتبارسنجی مبتنی بر منبع: دفتر باید آینهٔ مبلغ منبع باشد
  v_amount_text := coalesce(nullif(v_source.data->>'grandTotal',''),
                            nullif(v_source.data->>'amount',''),
                            nullif(v_source.data->>'total',''));
  v_source_amount := public.finora_try_numeric(v_amount_text);
  if v_source_amount is not null and v_source_amount <> v_event_debit then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_AMOUNT_MISMATCH',
      v_source_id || ': source=' || v_source_amount::text || ' ledger=' || v_event_debit::text) using errcode='22023';
  end if;

  -- (۶) پیوند منبع در همان تراکنش: تنها فیلدهای مجاز گارد 20261206140000
  update public.records r
     set data = r.data || jsonb_build_object(
           'journalVoucherId', v_result->>'voucherId',
           'accountingStatus', 'posted',
           'accountingVersion', coalesce((public.finora_try_numeric(r.data->>'accountingVersion'))::int, 1),
           'accountingPostedAt', now())
   where r.owner_id = v_uid
     and r.collection = v_collection
     and r.id = v_source_id;

  return v_result || jsonb_build_object('sourceLinked', true);
end $$;
