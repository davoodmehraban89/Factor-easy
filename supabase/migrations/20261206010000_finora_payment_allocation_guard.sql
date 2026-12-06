-- ============================================================================
-- FINORA R2 / G08 — تضمین سروری تخصیص دریافت/پرداخت به فاکتور
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   تخصیص دریافت/پرداخت به فاکتور امروز فقط در مرورگر اعتبارسنجی می‌شود
--   (js/payments.js). کاربر می‌تواند دو دریافت ۶۰٪ روی یک فاکتور ۱۰۰٪ ثبت کند
--   و ماندهٔ فاکتور منفی شود؛ دفترکل متوازن می‌ماند ولی تسویه دروغ می‌گوید.
--   فصل ۱۳/۱۴/۶۵ سند مادر و gate G08 ماتریس پذیرش ۲۵۹ این را الزام می‌کنند.
--
-- راه‌حل:
--   ثبت مبلغ تخصیص‌یافته روی سند پرداخت (data->>'allocatedAmount') و یک
--   تریگر سروری که جمع تخصیص‌های معتبر همان فاکتور را زیر advisory lock
--   محاسبه و از ماندهٔ فاکتور عبور ندهد.
--
--   این مهاجرت هیچ ستون/سیاست/داده‌ای را تغییر نمی‌دهد. تخصیص‌ها داخل همان
--   ستون JSONB موجود می‌مانند تا مسیر نوشتن فعلی و RLS دست‌نخورده بمانند.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) محدودهٔ فاکتور: مبلغ قابلتسویه
--    مبلغ فاکتور از داده موجود خوانده می‌شود (grandTotal یا total)، بدون
--    Hardcode هیچ نرخ قانونی — فقط جمع‌های خودِ سند.
-- ---------------------------------------------------------------------------
create or replace function public.finora_invoice_settleable(p_owner uuid, p_invoice_type text, p_invoice_id text)
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce((
    select case
      when p_invoice_type = 'purchase'
        then coalesce(nullif(r.data->>'grandTotal','')::numeric, nullif(r.data->>'total','')::numeric, 0)
      else coalesce(nullif(r.data->>'grandTotal','')::numeric, nullif(r.data->>'total','')::numeric, 0)
    end
    from public.records r
    where r.owner_id = p_owner
      and r.collection = case when p_invoice_type = 'purchase' then 'purchases' else 'invoices' end
      and r.id = p_invoice_id
      and coalesce(r.data->>'deleted','false') = 'false'
    limit 1
  ), 0);
$$;

-- برگشت‌شده/ابطال‌شده نباید فضای تخصیص اشغال کند
create or replace function public.finora_allocation_live(p_data jsonb)
returns boolean
language sql
immutable
security invoker
set search_path = public
as $$
  select coalesce(p_data->>'status','posted') not in ('reversed','cancelled','void')
     and coalesce(p_data->>'reversedAt','') = '';
$$;

-- مبلغ مؤثر تخصیص یک سند: allocatedAmount اگر آمده باشد، وگرنه amount.
-- (تریکر و توابع جمع باید از همین یک تعریف استفاده کنند تا واگرایی رخ ندهد.)
create or replace function public.finora_effective_allocation(p_data jsonb)
returns numeric
language sql
immutable
security invoker
set search_path = public
as $$
  select coalesce(
    nullif(p_data->>'allocatedAmount','')::numeric,
    nullif(p_data->>'amount','')::numeric,
    0);
$$;

-- جمع تخصیص‌های زندهٔ یک فاکتور، منهای یک سند (برای ویرایش همان سند)
create or replace function public.finora_allocated_total(
  p_owner uuid, p_company text, p_invoice_type text, p_invoice_id text, p_exclude_id text default null)
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(sum(public.finora_effective_allocation(r.data)), 0)
  from public.records r
  where r.owner_id = p_owner
    and r.collection = 'payments'
    and coalesce(r.data->>'companyId','') = coalesce(p_company,'')
    and coalesce(r.data->>'invoiceType','') = p_invoice_type
    and coalesce(r.data->>'invoiceId','') = p_invoice_id
    and coalesce(r.data->>'invoiceId','') <> ''
    and public.finora_allocation_live(r.data)
    and (p_exclude_id is null or r.id::text <> p_exclude_id);
$$;

-- ---------------------------------------------------------------------------
-- ۲) تریگر: هر نوشتن سند پرداخت با تخصیص، تحت قفل بررسی می‌شود
--    قفل روی (owner|company|invoiceType|invoiceId) تا دو نوشتن موازی نتوانند
--    هر دو مانده را «کافی» ببینند.
-- ---------------------------------------------------------------------------
create or replace function public.finora_guard_payment_allocation()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_owner        uuid;
  v_invoice_type text;
  v_invoice_id   text;
  v_company      text;
  v_alloc        numeric;
  v_settleable   numeric;
  v_others       numeric;
begin
  -- حذف فیزیکی ممنوع است؛ اصلاح با برگشت انجام می‌شود (فصل ۱۴).
  if tg_op = 'DELETE' then
    raise exception 'FINORA_ALLOCATION_DELETE_FORBIDDEN: payment records are reversed, not deleted';
  end if;

  if new.collection <> 'payments' then
    return new;
  end if;

  v_invoice_type := coalesce(new.data->>'invoiceType','');
  v_invoice_id   := coalesce(new.data->>'invoiceId','');

  -- سند بدون تخصیص: چیزی برای بررسی نیست (رفتار قبلی حفظ می‌شود)
  if v_invoice_id = '' then
    return new;
  end if;

  if v_invoice_type not in ('sale','purchase') then
    raise exception 'FINORA_INVOICE_TYPE_INVALID: %', v_invoice_type;
  end if;

  -- allocatedAmount اگر آمده باشد، وگرنه amount (سازگاری با داده فعلی)
  v_alloc := public.finora_effective_allocation(new.data);
  if coalesce(nullif(new.data->>'allocatedAmount','')::numeric, 0) < 0 then
    raise exception 'FINORA_ALLOCATION_NEGATIVE: %', new.data->>'allocatedAmount';
  end if;

  -- سند برگشت‌شده فضای تخصیص اشغال نمی‌کند
  if not public.finora_allocation_live(new.data) then
    return new;
  end if;

  v_owner   := new.owner_id;
  v_company := coalesce(new.data->>'companyId','');

  -- قفل منطقهٔ رقابت: یک فاکتور، یک نویسنده در هر لحظه
  perform pg_advisory_xact_lock(
    hashtextextended('finora:alloc|' || v_owner::text || '|' || v_company || '|' || v_invoice_type || '|' || v_invoice_id, 0));

  v_settleable := public.finora_invoice_settleable(v_owner, v_invoice_type, v_invoice_id);
  if v_settleable <= 0 then
    raise exception 'FINORA_INVOICE_NOT_FOUND: % %', v_invoice_type, v_invoice_id;
  end if;

  v_others := public.finora_allocated_total(v_owner, v_company, v_invoice_type, v_invoice_id, new.id::text);

  if v_others + v_alloc > v_settleable then
    raise exception 'FINORA_ALLOCATION_EXCEEDS_INVOICE: allocated % + existing % exceeds settleable %',
      v_alloc, v_others, v_settleable;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_finora_guard_payment_allocation on public.records;
create trigger trg_finora_guard_payment_allocation
before insert or update or delete on public.records
for each row execute function public.finora_guard_payment_allocation();

-- ---------------------------------------------------------------------------
-- ۳) گیت‌های استقلال: بدون این‌ها، تریگر به‌سادگی دور زده می‌شود
-- ---------------------------------------------------------------------------
-- ۳.۱ هیچ سند پرداختِ تخصیص‌یافته نباید بدون سند دفترکل فعال باشد (G08).
create or replace function public.finora_payment_allocation_consistency(p_owner uuid)
returns table(invoice_type text, invoice_id text, allocated numeric, settleable numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select p.data->>'invoiceType', p.data->>'invoiceId',
         sum(public.finora_effective_allocation(p.data)),
         public.finora_invoice_settleable(p_owner, p.data->>'invoiceType', p.data->>'invoiceId')
  from public.records p
  where p.owner_id = p_owner and p.collection='payments'
    and coalesce(p.data->>'invoiceId','') <> ''
    and public.finora_allocation_live(p.data)
  group by p.data->>'invoiceType', p.data->>'invoiceId'
  having sum(coalesce(nullif(p.data->>'allocatedAmount','')::numeric, nullif(p.data->>'amount','')::numeric, 0))
         > public.finora_invoice_settleable(p_owner, p.data->>'invoiceType', p.data->>'invoiceId');
$$;

-- ---------------------------------------------------------------------------
-- ۳.۲) RPC مرجع برای کلاینت: جمع تخصیص‌ها + سقف، تا UI حدس نزند
-- ---------------------------------------------------------------------------
create or replace function public.finora_allocation_totals(p_invoice_type text, p_invoice_id text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_company text;
  v_settle  numeric;
  v_alloc   numeric;
begin
  if v_uid is null then
    raise exception 'FINORA_AUTH_REQUIRED';
  end if;
  if p_invoice_type not in ('sale','purchase') then
    raise exception 'FINORA_INVOICE_TYPE_INVALID: %', p_invoice_type;
  end if;

  select coalesce(r.data->>'companyId','') into v_company
  from public.records r
  where r.owner_id = v_uid
    and r.collection = case when p_invoice_type='purchase' then 'purchases' else 'invoices' end
    and r.id = p_invoice_id
  limit 1;

  v_settle := public.finora_invoice_settleable(v_uid, p_invoice_type, p_invoice_id);
  if v_settle <= 0 then
    raise exception 'FINORA_INVOICE_NOT_FOUND: % %', p_invoice_type, p_invoice_id;
  end if;

  v_alloc := public.finora_allocated_total(v_uid, v_company, p_invoice_type, p_invoice_id, null);

  return jsonb_build_object(
    'ok', true,
    'invoiceType', p_invoice_type,
    'invoiceId', p_invoice_id,
    'settleable', v_settle,
    'allocated', v_alloc,
    'remaining', v_settle - v_alloc,
    'fullySettled', (v_settle - v_alloc) = 0
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- ۴) دسترسی: توابع تازه برای نقش‌های موجود قابل فراخوانی باشند
--    (همان الگوی مهاجرت R1؛ بدون grant جدید به anon)
-- ---------------------------------------------------------------------------
revoke all on function public.finora_guard_payment_allocation() from public;
revoke all on function public.finora_payment_allocation_consistency(uuid) from public;

grant execute on function public.finora_effective_allocation(jsonb) to authenticated, service_role;
grant execute on function public.finora_invoice_settleable(uuid, text, text) to authenticated, service_role;
grant execute on function public.finora_allocated_total(uuid, text, text, text, text) to authenticated, service_role;
grant execute on function public.finora_payment_allocation_consistency(uuid) to authenticated, service_role;
grant execute on function public.finora_allocation_totals(text, text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback) — فقط اگر این مهاجرت باید برداشته شود:
--   drop trigger if exists trg_finora_guard_payment_allocation on public.records;
--   drop function if exists public.finora_guard_payment_allocation();
--   drop function if exists public.finora_allocation_totals(text, text);
--   drop function if exists public.finora_payment_allocation_consistency(uuid);
--   drop function if exists public.finora_allocated_total(uuid, text, text, text, text);
--   drop function if exists public.finora_allocation_live(jsonb);
--   drop function if exists public.finora_effective_allocation(jsonb);
--   drop function if exists public.finora_invoice_settleable(uuid, text, text);
-- هیچ داده‌ای در این مهاجرت نوشته یا تغییر داده نمی‌شود، پس برگشت بدون
-- از دست رفتن داده ممکن است. اسناد تخصیص‌یافتهٔ موجود دست‌نخورده می‌مانند.
-- ============================================================================
