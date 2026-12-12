-- =====================================================================
-- اصلاح دامنهٔ گارد حذفِ تخصیص پرداخت
-- =====================================================================
-- نقص اثبات‌شده (محیط آزمایشی واقعی، ۲۰۲۶-۱۲-۰۹): تریگر
-- `trg_finora_guard_payment_allocation` برای **هر** DELETE روی
-- `public.records` اجرا می‌شد و بی‌توجه به collection استثنا می‌داد:
--   «payment records are reversed, not deleted»
-- نتیجه: هیچ رکوردی از هیچ مجموعه‌ای (فاکتور، پیش‌نویس، هزینه، ...) با نقش
-- مجاز هم قابل حذف نبود؛ مسیر «حذف حسابرسی‌شده» (F02) عملاً بسته بود.
--
-- قرارداد: ممنوعیت حذف فقط به رکوردهای **پرداخت** (collection='payments')
-- محدود می‌شود. این همان قاعدهٔ فصل ۱۴ است و هیچ محافظت دیگری را کم نمی‌کند.
--
-- rollback: اجرای دوبارهٔ 20261206010000_finora_payment_allocation_guard.sql
--   (نسخهٔ قبلی، با همان دامنهٔ گسترده) — هیچ داده‌ای تغییر نمی‌کند.
-- =====================================================================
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
  -- حذف فیزیکیِ «سند پرداخت» ممنوع است؛ اصلاح با برگشت انجام می‌شود (فصل ۱۴).
  -- سایر مجموعه‌ها (فاکتور پیش‌نویس، هزینه، ...) از این قاعده مستثنا هستند؛
  -- وگرنه حذف هیچ سند منبعی ممکن نیست.
  if tg_op = 'DELETE' then
    if old.collection = 'payments' then
      raise exception 'FINORA_ALLOCATION_DELETE_FORBIDDEN: payment records are reversed, not deleted'
        using errcode='42501';
    end if;
    return old;
  end if;

  if new.collection <> 'payments' then
    return new;
  end if;

  -- از این‌جا: همان بررسی کامل نسخهٔ قبلی، بدون هیچ تغییری
  v_invoice_type := coalesce(new.data->>'invoiceType','');
  v_invoice_id   := coalesce(new.data->>'invoiceId','');

  if v_invoice_id = '' then
    return new;
  end if;

  if v_invoice_type not in ('sale','purchase') then
    raise exception 'FINORA_INVOICE_TYPE_INVALID: %', v_invoice_type;
  end if;

  v_alloc := public.finora_effective_allocation(new.data);
  if coalesce(nullif(new.data->>'allocatedAmount','')::numeric, 0) < 0 then
    raise exception 'FINORA_ALLOCATION_NEGATIVE: %', new.data->>'allocatedAmount';
  end if;

  if not public.finora_allocation_live(new.data) then
    return new;
  end if;

  v_owner   := new.owner_id;
  v_company := coalesce(new.data->>'companyId','');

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
end $$;

comment on function public.finora_guard_payment_allocation() is
  'F02: ممنوعیت حذف فقط برای سند پرداخت (collection=payments)؛ حذف سایر اسناد منبع به مسیر حسابرسی‌شدهٔ سرور سپرده شده است.';

drop trigger if exists trg_finora_guard_payment_allocation on public.records;
create trigger trg_finora_guard_payment_allocation
before insert or update or delete on public.records
for each row execute function public.finora_guard_payment_allocation();
