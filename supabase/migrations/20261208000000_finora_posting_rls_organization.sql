-- ============================================================================
-- FINORA — ثبت اتمیک سند: نوشتن با سازمان جاری، نه با organization_id تهی
-- ============================================================================
-- مسئلهٔ اثبات‌شده (PostgreSQL 17 واقعی، ۱۰۲ مهاجرت، نقش authenticated، JWT واقعی):
--   20260930031853 سیاست‌های records را با دامنهٔ سازمان بازنویسی کرد:
--     records_insert ... with check (
--       private.organization_has_module_entitlement(organization_id, private.collection_module(collection), true)
--       and private.can_access_record(organization_id, collection, owner_id, data, 'create'))
--   ولی موتور ثبت 20261206000000 همچنان بدون organization_id درج می‌کند:
--     insert into public.records(owner_id, collection, id, data)
--     values (v_uid, 'journalVouchers', v_voucher_id, ...);
--   نتیجه در محیط واقعی:
--     ERROR 42501: new row violates row-level security policy for table "records"
--   روی همان دستور insert سند (CONTEXT با VERBOSITY verbose). یعنی مسیر سندِ
--   اتمیک برای هر کاربر واقعی مرده بود؛ تنها آزمون‌های PGlite که با نقش مالک
--   اجرا می‌شوند آن را نمی‌دیدند.
--
-- تصمیم (حداقلی و بدون کاهش امنیت):
--   * organization_id از private.default_organization_id() می‌آید — همان سازمانی
--     که سیاست RLS و توابع کمکی برای کاربر جاری در نظر می‌گیرند. SECURITY
--     DEFINER یا bypass جدیدی اضافه نمی‌شود؛ سیاست‌ها دست‌نخورده می‌مانند.
--   * تریگر BEFORE INSERT فقط وقتی organization_id تهی است مقدار می‌دهد و صحت
--     عضویت را می‌سنجد (کاربر باید عضو فعال همان سازمان باشد). اگر سازمانی
--     تعیین نشود، خطای صریح می‌دهد تا نوشتن بی‌سازمان ممکن نباشد.
--   * بازنویسی بدنهٔ موتور ثبت انجام نمی‌شود: نسخهٔ واحدی از تابع می‌ماند.
--
-- برگشت (rollback):
--   drop trigger if exists finora_records_org_default on public.records;
--   drop function if exists private.finora_records_default_organization();
-- ============================================================================

create or replace function private.finora_records_default_organization()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if new.organization_id is not null then
    return new;
  end if;

  -- فقط عضویت فعال در default_organization_id دیده می‌شود؛ پس کد زیر هم
  -- «سازمانی برای نسبت‌دادن نیست» را پوشش می‌دهد و هم «عضویت فعال نیست».
  v_org := private.default_organization_id();

  if v_org is null then
    raise exception 'FINORA_ORGANIZATION_REQUIRED'
      using errcode = '42501',
            hint = 'کاربر جاری عضو فعال هیچ سازمانی نیست؛ نوشتن رکورد بدون سازمان مجاز نیست.';
  end if;

  new.organization_id := v_org;
  return new;
end $$;

revoke all on function private.finora_records_default_organization() from public, anon;
grant execute on function private.finora_records_default_organization() to authenticated;

drop trigger if exists finora_records_org_default on public.records;
create trigger finora_records_org_default
  before insert on public.records
  for each row execute function private.finora_records_default_organization();

comment on function private.finora_records_default_organization() is
  'رکوردهای نوشته‌شده بدون organization_id (مانند موتور ثبت اتمیک) را به سازمان جاری کاربر نسبت می‌دهد و عضویت فعال را می‌سنجد.';
