# تطبیق گزارش نهایی ایجنت — Phase 1 (Voucher RPC Security)

**منبع:** فایل پیوست مالک `FINAL-REPORT.fa-1.md`، گزارش نهایی تطبیق بستهٔ شواهد.  
**حکم منبع:** Phase 1 = `BLOCKED / پذیرفته‌نشده`؛ Phase 2 = `متوقف`.  
**این سند خلاصه و ثبت وضعیت است؛ جایگزین بستهٔ خام شواهد نیست.**

## هویت و provenance

- Worktree گزارش‌شده: `/home/user/Factor-easy-phase1`
- Branch: `work/phase1-voucher-rpc-security-20261206`
- HEAD: `f69f8bd706977258cf2d922c4248566b240587ed` (همان baseline main که هنگام این تطبیق از GitHub بازخوانی شد).
- ۱۸ فایل tracked تغییرکرده، ۱۸ فایل untracked، staged صفر.
- `git diff --binary --full-index HEAD`: 380,006 bytes؛ SHA-256 `e86af3414721d17677a8b08eb9715d22d0ccee2c322686fcfc2c4e290dea93bc`. Patch قبل/بعد از آزمون‌ها byte-identical (`cmp=0`).
- Patch فقط tracked changes را شامل می‌شود؛ untracked inventory جداست. هیچ commit/push/PR/merge/deploy انجام نشده و در گزارش هیچ کد یا Migration مخزن در جریان تطبیق ویرایش نشده است.
- مسیر evidence package گزارش‌شده: `/home/user/phase1-evidence/phase1-evidence-final-reconciliation/`. این بسته به‌همراه worktree در دسترس GitHub نیست؛ دستگاه Remote Desktop مرتبط هنگام بازبینی آفلاین بود، پس patch و artifactهای خام مستقلاً بازیابی نشدند.
- **تعارض ساعت:** تاریخ authoritative گزارش 2026-12-06 (Asia/Tehran) است، اما host زمان UTC حدود `2026-12-15T19:49:44Z` گزارش کرده؛ اختلاف ۹ روز. timestampهای log فقط host-reported هستند و زمان واقعی نشست را ثابت نمی‌کنند. mtime مبنای زمان اجرا نیست.

## A — شواهد تازه در محدودهٔ محلی

| آزمون | نتیجه | محدودیت |
|---|---:|---|
| Raw apply همهٔ Migrationها | 136/136، PostgreSQL 17.12 تازه | بدون Supabase migration tracker/CLI؛ دو فایل timestamp تکراری |
| Stock regression PG | 19/19 | DB محلی، transaction rollback |
| Linked-source workflow PG | 19/19 | fixture محلی، transaction rollback |
| Voucher RPC security PG | 84/84 | DB/نسخهٔ محلی؛ هم‌پوشانی assertionها |
| Client entrypoint PG | 25/25 | DB محلی |
| Allocator concurrency | دو process مستقل؛ شماره‌های 1 و 2؛ انتظار نشست دوم 2009ms؛ race counter=0 | فقط allocator و company-key مصنوعی |
| Node posting suite | 47 فایل؛ 174 pass، صفر fail/skip/cancel | عمدتاً PGlite/VM/in-memory؛ نه Production |
| Syntax/workflow/parse | 60 JS module، 81 MJS، پنج workflow، migration parse 4/4 | static؛ GitHub CI نیست |
| ACL/catalog محلی | بررسی شد؛ `records` بدون direct ACL برای authenticated؛ `stock_movements` فقط SELECT؛ دو FK جدید NOT VALID | catalog محلی، نه Production |

## B — گزارش‌شده ولی فاقد provenance یا تکرار مستقل کافی

- PostgREST P1 boundary و no-write HTTP هرکدام 9/9 گزارش شده‌اند؛ command/exit و زنجیرهٔ fixture/cleanup کامل نیست.
- Browser/Chromium reviewer/finalizer سه PASS و صفر page error گزارش شده؛ command، نسخه، timestamp و exit مستقل موجود نیست.
- PostgREST linked-source 49/49 شامل writeهای موفق است؛ cleanup/rollback در source اثبات نشده.
- خروجی‌های تاریخی تکراری، اجرای مستقل تازه محسوب نمی‌شوند.
- دو snapshot متنی byte-identical نیستند؛ فقط مقادیر مشترک برابرند.

## C — ناسازگار یا lineage نامطمئن

1. 136 فایل Migration فقط 135 timestamp یکتا دارند؛ دو فایل `20261207000000` مشترک‌اند. Raw apply 136 فایل، معادل 136 version یکتا یا 136 ردیف tracker نیست.
2. artifact قدیمی entrypoint 22/22 و اجرای تازه 25/25 دارد؛ فقط 25/25 با منبع فعلی هم‌خوان است.
3. timestamp نام فایل‌های `20261213190000`، `20261215100000` و `20261215110000` از تاریخ authoritative گزارش جلوترند؛ زمان اجرا را از filename استنباط نکن.
4. snapshot قبل/بعد یکسان نیست؛ probe اضافه شده، ولی این اختلاف به‌تنهایی mutation را ثابت نمی‌کند.
5. PostgREST 49/49 با وضعیت snapshot جاری و run token تطبیق نشده؛ lineage/rollback روشن نیست.

## D — موانع پذیرش Phase 1

1. اجرای Supabase CLI/tracker روی DB disposable انجام نشده؛ رفتار دو فایل هم‌timestamp با CLI نامعلوم است.
2. PostgREST/JWT برای نسخهٔ فعلی با command/environment/exit و snapshot کامل قبل/بعد تکرار نشده است.
3. rollback خود Migrationها روی clone انجام نشده؛ `ROLLBACK` تست SQL جای rollback Migration نیست.
4. دو FK مربوط به voucher events/deletions هنوز `NOT VALID` و `convalidated=false` هستند.
5. بازبینی امنیتی باز: `finora_reopen_all_posted` با `SECURITY DEFINER search_path=public` و EXECUTE برای authenticated؛ UPDATE بدون قید organization/owner؛ duplicate ID در حالت چندسازمانی owner تعیین تکلیف نشده. `finora_period_status`، `finora_official_date_for` و `finora_test_mode_set` نیز نیازمند بازبینی caller-bound و search_path هستند.
6. مسیرهای synchronous legacy هنوز در call-siteها وجود دارند؛ fail-closed engine ممکن است payroll/depreciation/petty cash/contracts را مختل کند. مسیر چک ممکن است بعد از شکست voucher، چک محلی را باقی بگذارد؛ قرارداد status/date کامل نیست.
7. concurrency تازه فقط allocator را پوشش می‌دهد؛ source create/edit/finalize، replay HTTP، stock و browser آزموده نشده‌اند.
8. GitHub CI، بازبینی مستقل، PostgREST/Browser نهایی و Production evidence برای این بسته وجود ندارد.

## تفکیک و تصمیم اجرایی

- 136/136 raw apply، SQL regressionها، Node/PGlite و concurrency allocator انواع شاهد جدا هستند و نباید با هم جمع یا به Production تعمیم داده شوند.
- **Phase 1 پذیرفته نیست و BLOCKED می‌ماند. Phase 2 شروع نمی‌شود.**
- هیچ Supabase Production، دادهٔ مالی، schema، role، grant یا Migration عملیاتی تغییر نکرده است.
- گام بعدی مجاز: بازیابی دقیق worktree و evidence package، سپس بستن blockerها در محیط disposable با provenance کامل و بازبینی مستقل؛ نه شروع Phase 2 و نه اعمال Production.


## تکمیل مستقل read-only در Supabase Production — ۲۰۲۶-۱۲-۱۶

این بخش بررسی جداگانهٔ همین گفتگو است و نباید با شواهد محلی گزارش ایجنت ادغام شود.

- تاریخچهٔ Supabase: ۸۳ ردیف؛ آخرین نسخه `20261212120733_finora_working_books`.
- پرس‌وجوی `pg_proc` برای RPCهای Phase 1 و توابع امنیتی نام‌برده، از میان موارد هدفمند فقط دو overload از `finora_sync_records` را یافت.
- توابع `finora_post_event`، `finora_voucher_transition`، `finora_voucher_return_to_draft`، `finora_voucher_delete`، `finora_voucher_direct_delete`، `finora_voucher_assign_numbers`، `finora_reopen_all_posted`، `finora_period_status`، `finora_official_date_for` و `finora_test_mode_set` در این probe یافت نشدند.
- probe هدفمند constraintهای عمومی مرتبط با voucher، ردیفی برنگرداند.
- فقط SELECT/metadata خوانده شد؛ هیچ DDL/DML، migration repair، db push یا تغییر داده انجام نشد.

**تفسیر:** موارد SECURITY DEFINER و FKهای NOT VALID در گزارش ایجنت به candidate/local DB تعلق دارند؛ در این بررسی Production، توابع/constraintهای هدفمند مربوط مشاهده نشدند. این موضوع candidate code را تأیید نمی‌کند و جای آزمون disposable/rollback را نمی‌گیرد.
