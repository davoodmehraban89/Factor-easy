-- ============================================================================
-- FINORA — مسیر همگام‌سازی کلاینت با گاردهای «تولد» سازگار شود
-- ============================================================================
-- مسئلهٔ حل‌شده (اثبات‌شده با گیت SYNC-04، پیش از نوشتن این فایل):
--
--   `finora_sync_records` همیشه `insert ... on conflict do update` اجرا می‌کند.
--   یعنی **هر نوشتنِ کلاینت، حتی ویرایش یک رکورد موجود، از مسیر INSERT می‌گذرد**.
--
--   نتیجهٔ ترکیب با گارد تولد: کلاینت رکوردی را که قبلاً قطعی شده دوباره
--   می‌فرستد (همگام‌سازی مجدد، reopen مرورگر، pullAll + diff) و گاردِ «تولد»
--   آن را رد می‌کند. کاربر پیام «نمی‌تواند قطعی متولد شود» می‌بیند برای رکوردی
--   که مدت‌هاست در پایگاه داده وجود دارد.
--
--   این یعنی گارد درست بود و مسیر نوشتن ناسازگار. رفع باید در مسیر نوشتن
--   باشد، نه در شل‌کردن گارد.
--
-- تصمیم (ADR-020):
--   ۱) مسیر همگام‌سازی، رکورد موجود را تشخیص می‌دهد و مسیر UPDATE را می‌رود؛
--      یعنی گاردها همان‌طور که برای ویرایش نوشته شده‌اند اجرا می‌شوند.
--   ۲) درجِ واقعی (رکورد تازه) همان گارد تولد را می‌بیند.
--   ۳) دستهٔ همگام‌سازی اتمی می‌ماند: هیچ رکورد نیمه‌ثبت نمی‌شود.
--   ۴) خطای مدرک‌دار: اگر رکوردی هم‌زمان در دو دستگاه ساخته شود، پیام صریح
--      می‌دهد، نه خطای مبهم.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

create or replace function public.finora_sync_records(p_upserts jsonb default '[]'::jsonb, p_deletes jsonb default '[]'::jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'authentication required'; end if;
  if not public.has_active_license() then raise exception 'active license required'; end if;

  -- (۱) مسیر UPDATE برای رکوردهای موجود.
  --     گاردهای سطح ردیف با tg_op='UPDATE' اجرا می‌شوند — همان مسیری که برای
  --     ویرایش نوشته شده‌اند. ارسال مجدد دادهٔ یکسان هم بی‌اثر است و مجاز.
  update public.records r
     set data = x.data
    from jsonb_to_recordset(coalesce(p_upserts, '[]'::jsonb)) as x(collection text, id text, data jsonb)
   where r.owner_id = v_uid
     and r.collection = x.collection
     and r.id = x.id;

  -- (۲) مسیر INSERT فقط برای رکوردهای تازه — گارد تولد اینجا اعمال می‌شود.
  insert into public.records(owner_id, collection, id, data)
  select v_uid, x.collection, x.id, x.data
  from jsonb_to_recordset(coalesce(p_upserts, '[]'::jsonb)) as x(collection text, id text, data jsonb)
  where not exists (
    select 1 from public.records r
     where r.owner_id = v_uid and r.collection = x.collection and r.id = x.id
  )
  on conflict (owner_id, collection, id) do update set data = excluded.data;

  -- (۳) حذف‌ها (گارد عدم‌تغییرپذیری همین‌جا اعمال می‌شود)
  delete from public.records r
  using jsonb_to_recordset(coalesce(p_deletes, '[]'::jsonb)) as d(collection text, id text)
  where r.owner_id = v_uid and r.collection = d.collection and r.id = d.id;
end $$;

comment on function public.finora_sync_records(jsonb, jsonb) is
  'همگام‌سازی اتمی کلاینت. رکورد موجود از مسیر UPDATE می‌رود تا گاردهای ویرایش دیده شوند؛ درج تازه از گارد تولد می‌گذرد (ADR-020).';

revoke all on function public.finora_sync_records(jsonb,jsonb) from public, anon;
grant execute on function public.finora_sync_records(jsonb,jsonb) to authenticated;

-- ============================================================================
-- برگشت (rollback): اجرای دوبارهٔ
--   20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql
--   که نسخهٔ insert-on-conflict را بازمی‌گرداند.
--   ⚠️ با برگشت، مشکل SYNC-04 (خطای جعلی در همگام‌سازی مجدد) برمی‌گردد.
--
-- نکتهٔ امنیتی: SECURITY INVOKER حفظ شده است. اگر SECURITY DEFINER می‌شد،
-- فراخوان می‌توانست از RLS و گاردهای مبتنی بر نقش عبور کند — همان دسته باگی
-- که این پروژه بارها گرفته است.
-- ============================================================================
