-- ============================================================================
-- FINORA — قرارداد اتمیک «رخداد منبع → سند → آرتیکل → ممیزی → پیوند منبع»
-- ============================================================================
-- ⚠️ وضعیت: **اعمال‌نشده**. پیش‌نویس قرارداد برای بازبینی؛ اجرا روی Supabase
--    واقعی نیازمند مجوز صریح، پنجرهٔ انتشار و برنامهٔ بازگشت است.
--
-- شکافی که این تابع می‌بندد (اثبات‌شده روی PostgreSQL ایزوله):
--   1) finora_post_event سند و آرتیکل و ممیزی را اتمیک می‌سازد، ولی سند منبع
--      (invoices/purchases/...) را در همان تراکنش قطعی نمی‌کند. نتیجه: سند
--      دفتری posted با فاکتور accountingStatus='draft' و بدون
--      journalVoucherId — همان ناسازگاری F01.
--   2) idempotency سطح منبع در post_event فقط وجود سند را می‌بیند و محتوای
--      درخواست را مقایسه نمی‌کند: ارسال مجدد با مبلغ دیگر، همان سند قبلی را
--      «موفق و idempotent» برمی‌گرداند.
--   3) همان بازخوانی، فیلتر شرکت ندارد؛ رخداد شرکت B با شناسهٔ منبع شرکت A
--      می‌تواند سند شرکت A را برگرداند.
--   4) سند منبع گمشده Accepted می‌شد: سند دفتری بدون هیچ منبعی ثبت می‌شد.
--
-- قرارداد این تابع:
--   ورودی: همان پاکت finora_post_event + sourceCollection
--   تضمین‌ها (همه در یک تراکنش، یا هیچ‌کدام):
--     * قفل ردیف منبع (SELECT ... FOR UPDATE) پیش از هر نوشتن ⇒ دو نشست
--       هم‌زمان سریال می‌شوند؛ نشست دوم سند موجود را idempotent برمی‌گرداند.
--     * منبع باید وجود داشته، حذف‌نشده، هم‌شرکت با رخداد و draft باشد.
--     * پس از ثبت: journalVoucherId + accountingStatus=posted در همان
--       تراکنش روی منبع می‌نشیند (همان ترتیبی که گارد 20261206140000 مجاز
--       می‌داند: سند posted + فقط فیلدهای مجاز).
--     * تکرار با محتوای متفاوت (مبلغ/تعداد آرتیکل/تاریخ) ⇒
--       FINORA_SOURCE_EVENT_CONFLICT؛ هرگز «موفق» بی‌صدا نیست.
--     * جمع بدهکار رخداد باید با مبلغ منبع (grandTotal/amount/total) برابر
--       باشد، وگرنه FINORA_SOURCE_AMOUNT_MISMATCH — اعتبارسنجی مبتنی بر منبع.
--
-- ⚠️ SECURITY INVOKER حفظ شده است: RLS و مالکیت منبع و سند برای فراخوان
--    اعمال می‌شود. هیچ اعتبارسنجی، شماره‌گذاری یا ممیزی این‌جا دوباره‌نویسی
--    نشده؛ همه از همان finora_post_event می‌آید و ترتیب/اتمی‌بودن یکتاست.
--
-- محدودیت صریح: این تابع هنوز در UI صدا زده نمی‌شود و نگاشت حساب‌ها را
--    سرور انتخاب نمی‌کند (آرتیکل‌ها از دامنه می‌آید). بنابراین F01 را
--    «کامل‌شده» نمی‌کند؛ فقط قرارداد سمت سرور را قابل آزمون و قابل اتکا
--    می‌کند. اتصال UI گام بعدی و جداگانه است.
--
-- برگشت (rollback):
--   drop function if exists public.finora_post_source_event(jsonb);
--   (هیچ داده‌ای تغییر نمی‌کند؛ اسناد موجود بازنویسی نمی‌شوند.)
-- ============================================================================

-- تبدیل امن متن به عدد برای مقایسهٔ محتوای درخواست (بدون استثنای cast)
create or replace function public.finora_try_numeric(p_text text)
returns numeric
language sql immutable
set search_path = public
as $$
  select case when coalesce(p_text,'') ~ '^-?[0-9]{1,15}(\.[0-9]{1,6})?$' then p_text::numeric end
$$;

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

  v_link := coalesce(v_source.data->>'journalVoucherId','');

  -- (۲) پیوند موجود: یا idempotent تأییدشده، یا تناقض صریح. هیچ سومی نیست.
  if v_link <> '' then
    select r.id, r.data into v_voucher
      from public.records r
     where r.owner_id = v_uid and r.collection = 'journalVouchers' and r.id = v_link;
    if not found or coalesce(v_voucher.data->>'status','') <> 'posted' then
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
      'voucherId', v_voucher.id,
      'number', v_voucher.data->>'number',
      'status', v_voucher.data->>'status',
      'debit', (v_voucher.data->>'totalDebit')::numeric,
      'credit', (v_voucher.data->>'totalCredit')::numeric,
      'sourceType', coalesce(v_voucher.data->>'sourceType',''),
      'sourceId', v_source_id,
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

comment on function public.finora_post_source_event(jsonb) is
  'قرارداد اتمیک رخداد منبع: قفل ردیف منبع، ثبت از finora_post_event، پیوند و قطعی‌سازی منبع در یک تراکنش، با idempotency محتوایی و تفکیک شرکت.';

revoke all on function public.finora_post_source_event(jsonb) from public, anon;
revoke all on function public.finora_try_numeric(text) from public, anon;
grant execute on function public.finora_post_source_event(jsonb) to authenticated;
grant execute on function public.finora_try_numeric(text) to authenticated;
