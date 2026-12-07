-- ============================================================================
-- FINORA — حق اجرای توابع کمکی موتور ثبت برای نقش authenticated
-- ============================================================================
-- ⚠️ وضعیت: **اعمال‌نشده**. این فایل فقط قرارداد پیشنهادی است؛ اجرای آن روی
--    Supabase واقعی نیازمند مجوز جداگانه و برنامهٔ بازگشت است.
--
-- مسئلهٔ اثبات‌شده (روی PostgreSQL 17 ایزوله، با همان مهاجرت‌های مخزن):
--   20261206000000_finora_atomic_posting_engine.sql برای توابع کمکی
--   «revoke all ... from public, anon» می‌زند ولی هیچ‌جا به authenticated
--   grant نمی‌دهد. توابع هم SECURITY INVOKER هستند؛ پس فراخوانی
--   public.finora_post_event(jsonb) توسط کاربر authenticated در همان اولین
--   گام (finora_ledger_validate_lines) با
--      ERROR: permission denied for function finora_ledger_validate_lines
--   شکست می‌خورد. یعنی مسیر «ثبت اتمیک» برای نقش کاربر در قرارداد مخزن
--   غیرقابل استفاده است؛ آزمون‌های PGlite این را نمی‌دیدند چون با نقش
--   مالک دیتابیس اجرا می‌شوند، نه با نقش authenticated.
--
-- تصمیم: حداقل امتیاز لازم، بدون تغییر SECURITY INVOKER.
--   * هر دو تابع فقط‌خواندنی‌اند: validate_lines چیزی نمی‌نویسد و فقط جمع
--     آرتیکل‌ها را برمی‌گرداند؛ next_number فقط max شماره را می‌خواند.
--   * چون INVOKER مانده‌اند، RLS و مالکیت رکوردها همچنان اعمال می‌شود؛
--     کاربر نمی‌تواند دادهٔ کاربر دیگر را با آن‌ها بخواند.
--   * تبدیل به SECURITY DEFINER رد می‌شود: همان دستهٔ باگی که این پروژه
--     بارها گرفته (عبور از RLS/نقش).
--
-- برگشت (rollback):
--   revoke execute on function public.finora_ledger_validate_lines(uuid,text,jsonb) from authenticated;
--   revoke execute on function public.finora_ledger_next_number(uuid,text,uuid) from authenticated;
-- ============================================================================

grant execute on function public.finora_ledger_validate_lines(uuid, text, jsonb) to authenticated;
grant execute on function public.finora_ledger_next_number(uuid, text, uuid) to authenticated;

comment on function public.finora_ledger_validate_lines(uuid, text, jsonb) is
  'اعتبارسنجی آرتیکل‌ها (فقط‌خواندنی، SECURITY INVOKER). نیازمند EXECUTE برای authenticated است، وگرنه finora_post_event قابل فراخوانی نیست.';
