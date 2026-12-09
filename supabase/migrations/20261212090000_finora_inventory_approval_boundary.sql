-- ⚠️ اعمال‌نشده — این مهاجرت روی Supabase عملیاتی اجرا نشده است.
-- اجرا فقط با مجوز صریح همان محیط؛ در Production ابتدا rollback پایین فایل آماده شود.
--
-- Issues #245 / #246 — مرز مجوز انبار: نوشتن ≠ قطعی‌سازی.
--
-- قبل از این مهاجرت (وضعیت main):
--   * هیچ‌جا در کلاینت و مهاجرت‌ها مجوزی به نام inventory:approve وجود نداشت.
--   * دکمهٔ «ثبت قطعی گردش» (js/phase5-enterprise.js) حرکت را با status='posted'
--     مستقیم در datastore می‌نوشت و سند را همین‌جا قطعی می‌کرد؛ یعنی هر عضو با
--     فقط inventory:create می‌توانست اثر انبار و سند قطعی بسازد.
--   * مسیر نوشتن ساده (finora_sync_records) رکورد stockMovements/inventoryCounts
--     با status='posted' را بدون هیچ بررسی مجوزی می‌پذیرفت (شاهد: گیت
--     supabase/tests/posting/inventory-posting-authorization.test.mjs).
--
-- بعد از این مهاجرت:
--   ذخیرهٔ عادی (هر عضو با inventory:create) فقط پیش‌نویس می‌سازد؛ ثبت اثر انبار
--   و سند قطعی فقط از اقدام جداگانهٔ member با capability = 'approve' انجام می‌شود.
--
-- ماهیت: افزودنی (additive). هیچ ستون/تابع موجودی تغییر نمی‌کند؛ فقط trigger
-- محافظ و دو RPC جدید اضافه می‌شود.

-- ---------------------------------------------------------------------------
-- ۱) کمکی تشخیص نقش مجاز
-- ---------------------------------------------------------------------------
create or replace function public.finora_inventory_approve_allowed(p_owner uuid)
returns boolean
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_ok boolean := false;
begin
  -- مالک داده (خود صاحب حساب) همیشه مجاز است؛ این همان رفتار امروز است و
  -- رگرسیون نمی‌سازد. غیرمالک فقط با منطق ماژول inventory و capability='approve'.
  if p_owner = auth.uid() then
    return true;
  end if;
  if to_regclass('public.member_module_permissions') is null then
    return false;
  end if;
  execute $q$
    select exists(
      select 1 from public.member_module_permissions p
      where p.owner_id = $1
        and p.module_key in ('inventory','full_suite')
        and 'approve' = any(p.capabilities)
    )
  $q$ into v_ok using p_owner;
  return coalesce(v_ok, false);
exception when undefined_column then
  return false;
end $$;

-- ---------------------------------------------------------------------------
-- ۲) trigger محافظ روی مسیر نوشتن عادی
--    posted/non-draft از این مسیر فقط با مجوز تأیید پذیرفته می‌شود؛
--    ارتقای draft→posted از همین مسیر پذیرفته نمی‌شود (باید از RPC تأیید بگذرد).
-- ---------------------------------------------------------------------------
create or replace function public.finora_guard_inventory_status()
returns trigger
language plpgsql security invoker set search_path = public
as $$
declare
  v_new_status text := coalesce(new.data->>'status','');
  v_locked constant text[] := array['posted','final','approved','confirmed'];
  v_marker text := coalesce(current_setting('finora.inventory_approve', true), '');
begin
  if new.collection not in ('stockMovements','inventoryCounts') then
    return new;
  end if;

  -- پیش‌نویس و سایر وضعیت‌های غیرقطعی آزادند (کنترل مثبت #246).
  if not (v_new_status = any(v_locked)) then
    return new;
  end if;

  -- INSERT قطعی از مسیر نوشتن عادی هرگز پذیرفته نمی‌شود — حتی از نقش مجاز.
  -- قطعی‌سازی فقط با اقدام یکتای approve (که UPDATE می‌زند) ممکن است.
  if tg_op = 'INSERT' then
    raise exception 'FINORA_INVENTORY_APPROVE_REQUIRED: قطعی‌سازی انبار باید از اقدام تأیید انجام شود';
  end if;

  -- UPDATE قطعی فقط داخل همان اقدام تأیید و با علامت تراکنشی همان رکورد.
  if v_marker = '' or v_marker <> new.id then
    raise exception 'FINORA_INVENTORY_APPROVE_REQUIRED: قطعی‌سازی انبار باید از اقدام تأیید انجام شود';
  end if;

  if not public.finora_inventory_approve_allowed(new.owner_id) then
    raise exception 'FINORA_INVENTORY_APPROVE_DENIED: مجوز تأیید انبار لازم است';
  end if;

  return new;
end $$;

drop trigger if exists trg_finora_guard_inventory_status on public.records;
create trigger trg_finora_guard_inventory_status
before insert or update on public.records
for each row execute function public.finora_guard_inventory_status();

-- ---------------------------------------------------------------------------
-- ۳) اقدام یکتای تأیید: حرکت انبار + اثر موجودی اتمیک و idempotent
--    payload: {id, kind, productId|itemCode, warehouseId|warehouseCode, qty,
--              unitCost, date, reference, idempotencyKey}
-- ---------------------------------------------------------------------------
create or replace function public.finora_inventory_approve(p_record_id text, p_payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_rec   public.records;
  v_data  jsonb;
  v_kind  text;
  v_item  text;
  v_wh    text;
  v_qty   numeric;
  v_cost  numeric;
  v_idem  text;
  v_owner uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_record_id is null or p_record_id = '' then
    raise exception 'FINORA_INVENTORY_RECORD_REQUIRED';
  end if;

  select * into v_rec from public.records r
  where r.collection = 'stockMovements' and r.id = p_record_id
  limit 1;
  if v_rec.id is null then
    raise exception 'FINORA_INVENTORY_RECORD_NOT_FOUND: %', p_record_id;
  end if;

  v_owner := v_rec.owner_id;
  if not public.finora_inventory_approve_allowed(v_owner) then
    raise exception 'FINORA_INVENTORY_APPROVE_DENIED: مجوز تأیید انبار لازم است';
  end if;

  v_data := coalesce(v_rec.data, '{}'::jsonb) || coalesce(p_payload, '{}'::jsonb);
  v_kind := coalesce(v_data->>'kind','');
  v_item := coalesce(nullif(v_data->>'productId',''), nullif(v_data->>'itemCode',''));
  v_wh   := coalesce(nullif(v_data->>'warehouseCode',''), nullif(v_data->>'warehouseId',''));
  v_qty  := nullif(v_data->>'qty','')::numeric;
  v_cost := nullif(v_data->>'unitCost','')::numeric;
  v_idem := coalesce(nullif(p_payload->>'idempotencyKey',''),
                     nullif(v_data->>'idempotencyKey',''),
                     'inv-approve:' || p_record_id);

  if v_item is null or v_wh is null then
    raise exception 'FINORA_INVENTORY_PAYLOAD_INVALID: کالا و انبار لازم است';
  end if;

  -- (۱) اثر موجودی — از همان RPC موجود پروژه؛ اتمیک و idempotent.
  --     اگر حرکت قبلاً ثبت شده باشد، duplicate=true و حرکت دوم ساخته نمی‌شود.
  perform public.finora_stock_move(jsonb_build_object(
    'warehouseCode', v_wh,
    'itemCode', v_item,
    'kind', case when v_kind in ('opening','in','adjustment_in','adjustment_out','transfer_in','transfer_out')
                 then v_kind else case when coalesce(v_qty,0) >= 0 then 'adjustment_in' else 'adjustment_out' end end,
    'qty', abs(coalesce(v_qty,0)),
    'unitCost', v_cost,
    'date', nullif(v_data->>'date',''),
    'sourceType', 'stockMovement',
    'sourceId', p_record_id,
    'idempotencyKey', v_idem
  ));

  -- (۲) وضعیت رکورد — همان مسیر RLS/ثبت معمول، نه دور زدن آن.
  --     علامت تراکنشی به trigger می‌گوید این UPDATE از اقدام تأیید آمده است.
  perform set_config('finora.inventory_approve', p_record_id, true);
  update public.records r
  set data = coalesce(r.data,'{}'::jsonb) || jsonb_build_object(
        'status', 'posted',
        'postedAt', to_char(now() at time zone 'Asia/Tehran', 'YYYY-MM-DD"T"HH24:MI:SS'),
        'approvedBy', v_uid::text,
        'idempotencyKey', v_idem),
      updated_at = now()
  where r.collection = 'stockMovements' and r.id = p_record_id;

  return jsonb_build_object('ok', true, 'recordId', p_record_id, 'status', 'posted',
                            'idempotencyKey', v_idem);
end $$;

-- ---------------------------------------------------------------------------
-- ۴) اقدام یکتای تأیید انبارگردانی: اختلاف → حرکت تعدیلی → وضعیت posted
-- ---------------------------------------------------------------------------
create or replace function public.finora_inventory_count_approve(p_record_id text, p_payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_rec   public.records;
  v_data  jsonb;
  v_diff  numeric;
  v_item  text;
  v_wh    text;
  v_idem  text;
  v_move  jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select * into v_rec from public.records r
  where r.collection = 'inventoryCounts' and r.id = p_record_id limit 1;
  if v_rec.id is null then
    raise exception 'FINORA_INVENTORY_COUNT_NOT_FOUND: %', p_record_id;
  end if;

  if not public.finora_inventory_approve_allowed(v_rec.owner_id) then
    raise exception 'FINORA_INVENTORY_APPROVE_DENIED: مجوز تأیید انبار لازم است';
  end if;

  v_data := coalesce(v_rec.data,'{}'::jsonb) || coalesce(p_payload,'{}'::jsonb);
  v_diff := coalesce(nullif(v_data->>'difference','')::numeric, 0);
  v_item := coalesce(nullif(v_data->>'productId',''), nullif(v_data->>'itemCode',''));
  v_wh   := coalesce(nullif(v_data->>'warehouseCode',''), nullif(v_data->>'warehouseId',''));
  v_idem := coalesce(nullif(p_payload->>'idempotencyKey',''), 'inv-count-approve:' || p_record_id);

  if v_item is null or v_wh is null then
    raise exception 'FINORA_INVENTORY_PAYLOAD_INVALID: کالا و انبار لازم است';
  end if;

  -- اختلاف صفر = هیچ حرکت انباری ساخته نمی‌شود (بدون باقی‌مانده).
  if v_diff <> 0 then
    v_move := public.finora_stock_move(jsonb_build_object(
      'warehouseCode', v_wh, 'itemCode', v_item,
      'kind', case when v_diff > 0 then 'adjustment_in' else 'adjustment_out' end,
      'qty', abs(v_diff),
      'unitCost', nullif(v_data->>'unitCost',''),
      'date', nullif(v_data->>'date',''),
      'sourceType', 'inventoryCount', 'sourceId', p_record_id,
      'idempotencyKey', v_idem));
  end if;

  perform set_config('finora.inventory_approve', p_record_id, true);
  update public.records r
  set data = coalesce(r.data,'{}'::jsonb) || jsonb_build_object(
        'status','posted','postedAt',to_char(now() at time zone 'Asia/Tehran','YYYY-MM-DD"T"HH24:MI:SS'),
        'approvedBy', v_uid::text, 'idempotencyKey', v_idem),
      updated_at = now()
  where r.collection = 'inventoryCounts' and r.id = p_record_id;

  return jsonb_build_object('ok', true, 'recordId', p_record_id, 'status', 'posted',
                            'movement', v_move);
end $$;

grant execute on function public.finora_inventory_approve(text, jsonb) to authenticated;
grant execute on function public.finora_inventory_count_approve(text, jsonb) to authenticated;
grant execute on function public.finora_inventory_approve_allowed(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- ROLLBACK (اجرای کامل و بی‌باقی‌مانده)
-- ---------------------------------------------------------------------------
-- drop function if exists public.finora_inventory_count_approve(text, jsonb);
-- drop function if exists public.finora_inventory_approve(text, jsonb);
-- drop trigger if exists trg_finora_guard_inventory_status on public.records;
-- drop function if exists public.finora_guard_inventory_status();
-- drop function if exists public.finora_inventory_approve_allowed(uuid);
