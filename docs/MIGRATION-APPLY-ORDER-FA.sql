-- ============================================================================
-- اجرای مهاجرت‌های اعمال‌نشده روی پایگاه عملیاتی — به ترتیب، یک‌به‌یک
--
-- تاریخ این فهرست: ۲۲ آذر ۱۴۰۵ (13 دسامبر 2026)
-- مبنای شاخه: feat/voucher-hardening @ 6aadb3b  ·  main @ cd790c7
--
-- ⚠️ این فایل را یک‌جا اجرا نکنید. هر بلوک جدا اجرا و بعد سنجیده شود.
--    ترتیب اجباری است: هر مهاجرت به تابع‌ها و جدول‌های مهاجرت‌های پیش از
--    خودش تکیه دارد.
--
-- ⚠️ پیش از شروع: نسخهٔ پشتیبان کامل پایگاه بگیرید. مهاجرت‌های ۱۲ و ۱۳
--    وضعیت سند را عوض می‌کنند و برگشتشان داده را برنمی‌گرداند.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- مرحلهٔ ۰ — کدام‌ها واقعاً اعمال نشده‌اند؟ (اول این را بخوانید، نه حدس بزنید)
--
-- فهرست زیر بر پایهٔ سوابق مخزن است (PROJECT_STATE.md، docs/EXECUTION_STATUS.md):
-- تا ۲۰۲۶۱۲۰۶ چهارده مهاجرت اعمال‌نشده ثبت شده بود، و بعد از آن هر دور
-- مهاجرت تازه اضافه کرده. عدد نهایی را از خود پایگاه بگیرید، از این فایل نه:
-- ----------------------------------------------------------------------------
select t.name as migration_date,
       count(*) as functions_defined
  from pg_proc p
  join (values
    ('20261206170000','finora_post_source_event'),
    ('20261212120000','finora_voucher_next_number'),
    ('20261213120000','finora_reopen_all_posted')
  ) as t(migration_date, name) on p.proname = t.name
 group by 1;
--
-- ساده‌تر و قطعی‌تر: اگر جدولی از مهاجرت‌ها در پایگاه ثبت می‌شود (مثل
-- supabase_migrations.schema_migrations)، همان را بخوانید:
--   select version, name from supabase_migrations.schema_migrations order by version;


-- ----------------------------------------------------------------------------
-- مرحلهٔ ۱ — پیش از هر چیز: شمارهٔ یکتای سند
--   بدون این سه، فاز ۴ صریح رد می‌شود (FINORA_NUMBERING_MIGRATION_REQUIRED).
--   دلیل ترتیب: شماره‌گذاری ستون و نمایه می‌سازد؛ بازگشایی به آن تکیه دارد.
-- ----------------------------------------------------------------------------
-- [۱] 20261212120000_finora_voucher_numbering.sql
--     می‌سازد: finora_voucher_counters، توابع next_number/counter_set،
--              سه نمایهٔ یکتا (عطف/موقت/قطعی)، جدول‌های lifecycle
--     برگشت:   drop function if exists public.finora_voucher_next_number_internal(uuid,text,text,text);
--              drop function if exists public.finora_voucher_next_number(uuid,text,text,text);
--              drop function if exists public.finora_voucher_counter_set(uuid,text,text,text,integer);
--              drop index   if exists public.finora_vouchers_final_unique;
--              drop index   if exists public.finora_vouchers_draft_unique;
--              drop index   if exists public.finora_vouchers_ref_unique;
--              drop table   if exists public.finora_voucher_counters;
--     ⚠️ برگشت، شمارنده‌ها را پاک می‌کند. اگر سندی شماره گرفته، دیگر قابل بازسازی نیست.

-- [۲] 20261212130000_finora_voucher_number_backfill.sql
--     شمارنده را با بالاترین شمارهٔ موجود هم‌تراز می‌کند (greatest؛ هرگز عقب نمی‌رود)
--     برگشت:   update public.finora_voucher_counters set last_value = 0;  -- و بازسازی دستی
--     ⚠️ این فایل داده می‌نویسد. پیش از اجرا مقدار فعلی را ثبت کنید:
--              select * from public.finora_voucher_counters order by owner_id, company_id, kind;

-- [۳] 20261212140000_finora_voucher_lifecycle.sql
--     جدول ممیزی چرخه (finora_voucher_events) و گذارهای مجاز
--     برگشت:   دوباره اعمال نسخهٔ پیش از این فایل؛ جدول events پاک نشود
--              (ممیزی را نمی‌شود دور ریخت).


-- ----------------------------------------------------------------------------
-- مرحلهٔ ۲ — قرارداد ثبت سند (۱۴ مهاجرت قدیمی)
--   ترتیبی که در docs/EXECUTION_STATUS.md ثبت شده بود:
--     20261206170000 → …11110000 → 20261212090000 → 20261212110000
--   همه افزودنی‌اند و rollback هرکدام در پایین همان فایل نوشته شده.
-- ----------------------------------------------------------------------------
-- [۴]  20261206170000_finora_post_source_event.sql
-- [۵]  20261206180000_finora_ledger_integrity_audit.sql
-- [۶]  20261206190000_finora_source_event_draft_lifecycle.sql
-- [۷]  20261207000000_finora_profiles_phone_identity.sql
-- [۸]  20261207000000_finora_stock_contract_privileges.sql
--      ⚠️ دو فایل با یک مهر زمانی. ترتیب الفبایی نام فایل: profiles پیش از stock.
-- [۹]  20261208000000_finora_posting_rls_organization.sql
--      ⚠️ این یکی RLS را روشن می‌کند. اگر سیاست اشتباه باشد، دسترسی کاربران قطع
--         می‌شود. پس از اجرا، یک نشست واقعی غیرمالک را آزمایش کنید.
-- [۱۰] 20261209000000_finora_post_sale_atomic.sql
-- [۱۱] 20261210000000_finora_server_side_posting_lines.sql
-- [۱۲] 20261210010000_finora_post_sale_authoritative_lines.sql
-- [۱۳] 20261211000000_finora_server_audited_source_delete.sql
-- [۱۴] 20261211010000_finora_allocation_guard_delete_scope.sql
-- [۱۵] 20261211020000_finora_post_event_posting_contract.sql
-- [۱۶] 20261211030000_finora_update_event_posting_contract.sql
-- [۱۷] 20261211040000_finora_post_sale_links_source.sql
-- [۱۸] 20261211050000_finora_post_event_direction_guard.sql
-- [۱۹] 20261211060000_finora_source_immutable_code.sql
-- [۲۰] 20261211070000_finora_update_event_direction_guard.sql
-- [۲۱] 20261211080000_finora_post_event_direction_lowest_layer.sql
-- [۲۲] 20261211090000_finora_source_amount_explicit.sql
-- [۲۳] 20261211100000_finora_update_source_amount_explicit.sql
-- [۲۴] 20261211110000_finora_post_event_draft_mode.sql
-- [۲۵] 20261212090000_finora_inventory_approval_boundary.sql
-- [۲۶] 20261212110000_finora_finalize_linked_draft.sql


-- ----------------------------------------------------------------------------
-- مرحلهٔ ۳ — چرخهٔ سند: بازبینی، قطعی‌سازی، چک
-- ----------------------------------------------------------------------------
-- [۲۷] 20261213110000_finora_voucher_review_finalize.sql
--      ظرفیت‌های review/finalize، صف‌ها، حذف ممیزی‌شده
--      برگشت: در پایین همان فایل (۱۹ بلوک)
-- [۲۸] 20261213090000_finora_cheque_post_effect_phase3.sql
--      اثر دفتری انتقال چک؛ تولد موقت
--      برگشت: دوباره اعمال 20261206040000_finora_cheque_ledger.sql
-- [۲۹] 20261213100000_finora_cheque_registration_draft.sql
--      ثبت چک ⇒ سند موقت پیوندی + ماندهٔ طرف‌حساب
--      برگشت: در پایین همان فایل
--      ⚠️ نسخهٔ این فایل بُعد را روی هر دو سطر می‌گذارد؛ ۱۳۱۶۰۰۰۰ اصلاحش می‌کند.
--         اگر هر دو با هم اعمال می‌شوند، این ترتیب اجباری است.


-- ----------------------------------------------------------------------------
-- مرحلهٔ ۴ — فازهای ۴ و ۵ و مرز شرکت و تاریخ رسمی (این دور)
-- ----------------------------------------------------------------------------
-- [۳۰] 20261213120000_finora_reopen_posted_to_draft.sql
--      بازگشایی از قطعی به موقت، از بالاترین شماره به عقب، dry-run پیش‌فرض
--      ⚠️ پیش از اجرا، dry-run را ببینید:
--            select public.finora_reopen_plan('<organization-id>');
--      ⚠️ خود اجرا (پس از ۱۳۱۷۰۰۰۰ که دامنهٔ سازمان را اجباری می‌کند):
--            select public.finora_reopen_all_posted('<organization-id>', false);
--      برگشت: drop چهار تابع؛ **داده برنمی‌گردد** (سندها موقت می‌مانند)
-- [۳۱] 20261213130000_finora_company_test_mode.sql
--      جدول پرچم حالت آزمون per شرکت + دروازه‌ها
-- [۳۲] 20261213140000_finora_company_boundary.sql
--      مرز شرکت در توابع چرخه + تریگر روی هر UPDATE
--      ⚠️ پس از اجرا، یک نشست غیرمالک را در شرکت غیرمجاز آزمایش کنید.
-- [۳۳] 20261213150000_finora_official_date.sql
--      تاریخ رسمی = روز قطعی‌سازی؛ محافظ دورهٔ قفل‌شده؛ نمای دو تاریخی
-- [۳۴] 20261213160000_finora_cheque_zero_sum.sql
--      بُعد COUNTERPARTY فقط روی سطر کنترل طرف‌حساب
--      ⚠️ این فایل ۱۳۱۰۰۰۰۰ را بازنویسی می‌کند. اگر ۱۳۱۰۰۰۰۰ اعمال شده و این
--         نشده، دفتر طرف‌حساب همچنان صفر نشان می‌دهد.
-- [۳۵] 20261213170000_finora_reopen_org_scope.sql
--      دامنهٔ سازمان + فقط مالک + reset با accountingStatus + چک دست‌نخورده
--      ⚠️ امضای توابع را عوض می‌کند. هر کلاینتی که امضای قدیمی را صدا می‌زند
--         پس از این، خطا می‌گیرد. کلاینت همین PR با امضای تازه هم‌سان است.
-- [۳۶] 20261213180000_finora_delete_snapshot.sql
--      snapshot کامل در ممیزی حذف + reset منبع + سازمان صریح در حالت آزمون
--      ⚠️ امضای finora_test_mode_set از سه به چهار آرگومان رفت.


-- ----------------------------------------------------------------------------
-- مرحلهٔ ۵ — پس از اجرا: سنجش (این‌ها را رد نکنید)
-- ----------------------------------------------------------------------------
-- ۱) شماره‌گذاری نصب است؟
--    select public.finora_assert_numbering_installed();      -- باید بی‌خطا برگردد
-- ۲) پیش از بازگشایی، فقط شمارش:
--    select public.finora_reopen_plan('<organization-id>');
-- ۳) بازگشایی (فقط پس از تأیید مالک):
--    select public.finora_reopen_all_posted('<organization-id>', false);
-- ۴) صفر شد؟
--    select public.finora_reopen_verify('<organization-id>');  -- ok=true
-- ۵) دفتر طرف‌حساب دیگر صفر نیست:
--    select * from public.finora_counterparty_balance('<owner-uuid>','<company-id>','<contact-id>', true);
--    select * from public.finora_counterparty_balance('<owner-uuid>','<company-id>','<contact-id>', false);
-- ۶) مرز شرکت:
--    با نشست کاربری که در شرکت مقصد اختیار ندارد، یک تغییر وضعیت بزنید؛
--    باید FINORA_COMPANY_SCOPE_DENIED بگیرد، نه موفقیت.


-- ----------------------------------------------------------------------------
-- اگر چیزی شکست خورد
-- ----------------------------------------------------------------------------
-- * هیچ‌کدام از این فایل‌ها در تراکنش خودشان commit نمی‌کنند؛ هر کدام را با
--   psql -1 (یا begin/commit صریح) اجرا کنید تا شکست، نیمه‌کاره نماند.
-- * برگشت را از **آخر به اول** اجرا کنید، نه به ترتیب فهرست.
-- * مهاجرت‌های ۱۳۱۲۰۰۰۰ و ۱۳۱۷۰۰۰۰۰۰ داده را برنمی‌گردانند؛ اگر بازگشایی
--   انجام شده، بازگشت فقط دروازه‌ها را برمی‌دارد و اسناد موقت می‌مانند.
-- ============================================================================
