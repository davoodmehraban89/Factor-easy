-- ============================================================================
-- F03 (بخش پنجم) — فروش اتمیک: پیوند منبع در همان تراکنش.
--
-- نقص اثبات‌شده (از نشست مستقل سرور، روی استک واقعی): پس از فروش اتمیک،
-- سند posted و حرکت‌های انبار ثبت می‌شدند، ولی فاکتور **در draft می‌ماند** و
-- journalVoucherId نداشت. نتیجه: «سند قطعی برای منبعی که پیش‌نویس است»؛ و
-- تکرار همان فروش می‌توانست وضعیت متناقض بسازد.
--
-- اصلاح: بعد از ثبت سند، همان تراکنش منبع را به سند قطعی پیوند می‌دهد و
-- accountingStatus را posted می‌کند (فقط اگر هنوز پیوندی ندارد ⇒ idempotent).
-- پاسخ سرور «sourceLinked» را هم برمی‌گرداند تا کلاینت بداند پیوند انجام شد.
--
-- نکتهٔ قرارداد (کشف‌شده در همین دور): تریگر 20261206140000 هنگام «قطعی‌شدن»
-- فقط مجموعهٔ مشخصی از فیلدها را می‌پذیرد (accountingStatus، accountingVersion،
-- accountingPostedAt، documentStatus، journalVoucherId، ...). افزودن هر فیلد
-- دیگر در همان UPDATE با FINORA_POST_WITH_EDITS رد می‌شود؛ پس این پیوند
-- فقط همان فیلدهای مجاز را می‌نویسد و sourceVersion را دست نمی‌زند.
-- بقیهٔ بدنه (گاردهای پروفایل/مبلغ/انبار) عیناً حفظ شده است.
--
-- برگشت (rollback):
--   دوباره اعمال 20261210010000_finora_post_sale_authoritative_lines.sql
-- ============================================================================

create or replace function public.finora_post_sale(p_payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_event    jsonb := coalesce(p_payload->'event','{}'::jsonb);
  v_wh       text := nullif(p_payload->>'warehouseCode','');
  v_date     text := coalesce(nullif(p_payload->>'date',''), nullif(v_event->>'date',''));
  v_lines    jsonb := coalesce(p_payload->'stockLines','[]'::jsonb);
  v_source   text := coalesce(nullif(v_event->>'sourceId',''),'');
  v_srctype  text := coalesce(nullif(v_event->>'sourceType',''),'sale');
  v_version  int  := coalesce(nullif(v_event->>'sourceVersion','')::int, 1);
  v_line     record;
  v_idx      int := 0;
  v_allowed  text[];
  v_acl      jsonb;
  v_linesum  numeric := 0;
  v_source_amt numeric;
  v_moves    jsonb := '[]'::jsonb;
  v_move     jsonb;
  v_result   jsonb;
  v_linked   int := 0;
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if v_source = '' then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_REQUIRED') using errcode='22023';
  end if;
  if v_date is null or v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception '%', public.finora_ledger_error('FINORA_DATE_FORMAT', coalesce(v_date,'null')) using errcode='22023';
  end if;
  if v_event->>'companyId' is null or v_event->>'companyId' = '' then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_REQUIRED') using errcode='22023';
  end if;
  if v_event->>'fiscalYearId' is null or v_event->>'fiscalYearId' = '' then
    raise exception '%', public.finora_ledger_error('FINORA_FISCAL_YEAR_REQUIRED') using errcode='22023';
  end if;
  if jsonb_typeof(coalesce(v_event->'lines','[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(v_event->'lines','[]'::jsonb)) < 2 then
    raise exception '%', public.finora_ledger_error('FINORA_MIN_TWO_LINES') using errcode='22023';
  end if;
  if jsonb_typeof(v_lines) <> 'array' then
    raise exception '%', public.finora_ledger_error('FINORA_STOCK_LINES_SHAPE') using errcode='22023';
  end if;
  if v_wh is null and jsonb_array_length(v_lines) > 0 then
    raise exception '%', public.finora_ledger_error('FINORA_WAREHOUSE_REQUIRED') using errcode='22023';
  end if;

  -- ۰) F03 — تعیین حساب سمت سرور، پیش از هر نوشتن.
  --    اگر پروفایل ثبت خودکار برای این شرکت/نوع ثبت تعریف شده باشد، هر حساب
  --    سند باید همان حسابی باشد که سرور تعیین کرده است. پیش از این گارد،
  --    مرجع تعیین حساب مرورگر بود و سرور فقط وجود حساب را می‌سنجید.
  v_allowed := public.finora_posting_accounts_allowed(v_event);
  if array_length(v_allowed, 1) is not null then
    for v_acl in select x from jsonb_array_elements(v_event->'lines') x loop
      if not (coalesce(v_acl->>'accountId','') = any (v_allowed)) then
        raise exception '%', public.finora_ledger_error('FINORA_ACCOUNT_NOT_IN_PROFILE', coalesce(v_acl->>'accountId','')) using errcode='22023';
      end if;
    end loop;
  end if;

  --    و مبلغ سند باید همان مبلغ ثبت‌شدهٔ فاکتور روی سرور باشد، نه ادعای کلاینت.
  select coalesce(sum(coalesce((x->>'debit')::numeric,0)),0) into v_linesum
  from jsonb_array_elements(v_event->'lines') x;

  select coalesce(nullif(r.data->>'grandTotal','')::numeric, null)
    into v_source_amt
  from public.records r
  where r.owner_id = v_uid and r.collection = 'invoices' and r.id = v_source;

  if v_source_amt is not null and v_source_amt <> v_linesum then
    raise exception '%', public.finora_ledger_error('FINORA_AMOUNT_NOT_AUTHORITATIVE', v_linesum::text || '/' || v_source_amt::text) using errcode='22023';
  end if;

  -- ۱) گردش انبار: هر ردیف در همین تراکنش؛ خطای موجودی کل کار را برمی‌گرداند.
  --    ترتیب ردیف‌ها همان ترتیب سند است تا کلید idempotency پایدار بماند.
  for v_line in
    select x from jsonb_array_elements(v_lines) with ordinality as t(x, ord) order by t.ord
  loop
    if coalesce((v_line.x->>'qty')::numeric,0) <= 0 then
      raise exception '%', public.finora_ledger_error('FINORA_STOCK_QTY_INVALID', coalesce(v_line.x->>'itemCode','')) using errcode='22023';
    end if;
    if coalesce(v_line.x->>'itemCode','') = '' then
      raise exception '%', public.finora_ledger_error('FINORA_STOCK_ITEM_REQUIRED') using errcode='22023';
    end if;

    v_move := public.finora_stock_move(jsonb_build_object(
      'warehouseCode', v_wh,
      'itemCode', v_line.x->>'itemCode',
      'kind', 'out',
      'qty', (v_line.x->>'qty')::numeric,
      'unitCost', nullif(v_line.x->>'unitCost',''),
      'date', v_date,
      'sourceType', v_srctype,
      'sourceId', v_source,
      'idempotencyKey', v_srctype || '|' || v_source || '|' || v_wh || '|' || (v_line.x->>'itemCode') || '|' || v_idx
    ));
    v_moves := v_moves || jsonb_build_array(jsonb_build_object(
      'itemCode', v_line.x->>'itemCode',
      'movementId', v_move->>'movementId',
      'duplicate', coalesce((v_move->>'duplicate')::boolean,false)));
    v_idx := v_idx + 1;
  end loop;

  -- ۲) سند اتمیک: فقط اگر گردش انبار کامل شد.
  --    finora_post_event هر رد را با استثنا برمی‌گرداند؛ پس رسیدن به این خط
  --    یعنی سند ساخته شده است. هیچ شاخهٔ «ok=false» این‌جا لازم نیست.
  v_result := public.finora_post_event(v_event);

  -- ۳) F03 — پیوند منبع، در **همان تراکنش**. پیش از این، سند ساخته و قطعی
  --    می‌شد ولی فاکتور همچنان draft می‌ماند و پیوندی به سند نداشت؛ یعنی
  --    «سند هست، منبع قطعی نشده» و تکرار فروش می‌توانست وضعیت متناقض بسازد.
  --    حالا همان‌جا منبع به سند قطعی پیوند می‌خورد (فقط اگر هنوز پیوندی ندارد).
  update public.records r
     set data = r.data || jsonb_build_object(
           'journalVoucherId', v_result->>'voucherId',
           'accountingStatus', 'posted',
           'accountingVersion', coalesce((public.finora_try_numeric(r.data->>'accountingVersion'))::int, 1),
           'accountingPostedAt', now())
   where r.owner_id = v_uid and r.collection = 'invoices' and r.id = v_source
     and coalesce(r.data->>'journalVoucherId','') = '';
  get diagnostics v_linked = row_count;

  return v_result || jsonb_build_object(
    'ok', true,
    'sourceLinked', v_linked > 0,
    'movements', v_moves,
    'idempotent', coalesce((v_result->>'idempotent')::boolean,false),
    'stockLines', jsonb_array_length(v_lines));
end $$;
