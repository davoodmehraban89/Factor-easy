-- ============================================================================
-- FINORA — فروش اتمیک: سند و گردش انبار در یک تراکنش
-- ============================================================================
-- مسئلهٔ اثبات‌شده (هارنس یکپارچگی، PostgreSQL 17 واقعی، نقش authenticated، JWT واقعی):
--   مسیر فعلی کلاینت (js/invoices.js → finalizeInvoiceDocumentServer) اول سند
--   قطعی را می‌سازد و بعد موجودی را کم می‌کند:
--       result = await engine.postSourceEvent(...)   // سند قطعی
--       await moveSaleStockOnServer(inv)             // کاهش موجودی، بعد از سند
--   اگر ردیف دوم موجودی نداشته باشد، سرور حرکت را رد می‌کند
--   (FINORA_STOCK_INSUFFICIENT) ولی سند قطعی از قبل ثبت شده است:
--       POST_FAILURE_STATE {"vouchers":1,"lines":2,"moves":1}
--   یعنی فروشِ «قطعی‌شده» با گردش انبار ناقص می‌ماند. این دقیقاً معیار پذیرش
--   مالک است: «شکست نباید سند قطعی یا گردش انبار نیمه‌کاره بگذارد».
--
-- تصمیم:
--   یک قرارداد سرور به نام finora_post_sale که کل عملیات را در یک تراکنش
--   انجام می‌دهد: نخست همهٔ حرکت‌های انبار (با idempotency)، بعد سند اتمیک.
--   هیچ استثنایی گرفته نمی‌شود، پس هر خطا کل تراکنش را برمی‌گرداند:
--   نه سند، نه حرکت نیمه‌کاره.
--   * ترتیب انبار→سند عمدی است: حرکت انبار ارزان‌تر و کم‌اثرتر است و
--     اعتبارسنجی موجودی همان‌جا انجام می‌شود.
--   * idempotency در دو لایه: کلید حرکت انبار (unique per owner) و
--     (sourceType/sourceId/sourceVersion) سند. تکرار درخواست، همان نتیجه را
--     برمی‌گرداند: یک سند و یک حرکت به‌ازای هر ردیف.
--   * SECURITY INVOKER می‌ماند: auth.uid() و RLS همچنان حاکم‌اند.
--   * ردیفی که انبار ندارد (بی‌انبار/خدمت) حرکتی نمی‌سازد و کد صریح می‌دهد.
--
-- ورودی (p_payload):
--   { warehouseCode, date, event:{...همان ورودی finora_post_event...},
--     stockLines:[{ itemCode, qty, unitCost }] }
-- خروجی: { ok, voucherId, number, debit, credit, idempotent, txnId,
--          movements:[{itemCode, movementId, duplicate}] }
--
-- برگشت (rollback):
--   drop function if exists public.finora_post_sale(jsonb);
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
  v_moves    jsonb := '[]'::jsonb;
  v_move     jsonb;
  v_result   jsonb;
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

  return v_result || jsonb_build_object(
    'ok', true,
    'movements', v_moves,
    'idempotent', coalesce((v_result->>'idempotent')::boolean,false),
    'stockLines', jsonb_array_length(v_lines));
end $$;

revoke all on function public.finora_post_sale(jsonb) from public, anon;
grant execute on function public.finora_post_sale(jsonb) to authenticated, service_role;

comment on function public.finora_post_sale(jsonb) is
  'فروش اتمیک: گردش انبار هر ردیف و سند حسابداری در یک تراکنش. خطا ⇒ نه سند، نه حرکت. تکرار ⇒ همان یک سند و همان حرکت‌ها (idempotent).';
