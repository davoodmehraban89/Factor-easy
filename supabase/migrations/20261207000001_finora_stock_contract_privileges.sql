-- ============================================================================
-- FINORA — حق نوشتن قرارداد انبار برای نقش authenticated
-- ============================================================================
-- مسئلهٔ اثبات‌شده (روی PostgreSQL 17 ایزوله با ۱۰۱ مهاجرت مخزن و نقش
-- authenticated واقعی):
--   20261206060000_finora_stock_kardex.sql می‌گوید:
--     revoke all on public.finora_stock_movements from anon;
--     grant select on public.finora_stock_movements to authenticated;
--   ولی هیچ‌جا INSERT نمی‌دهد. تابع finora_stock_move هم SECURITY INVOKER است.
--   پس فراخوانی آن با نقش کاربر همیشه شکست می‌خورد:
--     ERROR: permission denied for table finora_stock_movements
--   نتیجه: قرارداد انبار برای نقش واقعی کاربر غیرقابل استفاده است. همان دستهٔ
--   باگی که 20261206160000 برای توابع کمکی دفتر اصلاح کرد، این‌جا باز مانده بود.
--   آزمون‌های PGlite آن را نمی‌دیدند چون با نقش مالک دیتابیس اجرا می‌شوند.
--
-- تصمیم: حداقل امتیاز لازم، بدون تغییر SECURITY INVOKER و بدون SECURITY DEFINER.
--   * INSERT فقط: حرکت انبار append-only است و تریگر
--     finora_stock_movement_immutable هر UPDATE/DELETE را رد می‌کند.
--   * UPDATE/DELETE عمداً داده نمی‌شود؛ حتی اگر تریگر برداشته شود، نقش کاربر
--     نمی‌تواند تاریخچهٔ موجودی را بازنویسی کند.
--   * چون INVOKER مانده، owner_id از auth.uid() پر می‌شود و سیاست RLS
--     finora_stock_movements_owner همچنان اعمال است.
--   * تبدیل به SECURITY DEFINER رد می‌شود: همان دستهٔ باگ عبور از RLS.
--
-- برگشت (rollback):
--   revoke insert on public.finora_stock_movements from authenticated;
-- ============================================================================

grant insert on public.finora_stock_movements to authenticated;

drop policy if exists finora_stock_movements_insert on public.finora_stock_movements;
create policy finora_stock_movements_insert on public.finora_stock_movements
  for insert to authenticated
  with check (owner_id = auth.uid());

-- UPDATE/DELETE هیچ سیاستی نمی‌گیرند و هیچ grantی هم ندارند: append-only دو لایه.

comment on table public.finora_stock_movements is
  'حرکت انبار (append-only). authenticated فقط INSERT دارد؛ UPDATE/DELETE عمداً داده نشده و تریگر immutable هم آن‌ها را رد می‌کند.';
