# نقشهٔ پوشش V1 — مرحلهٔ ۱ از ۵ (تثبیت مبنا)

مبنا: `main@b8a120e` (به‌روزرسانی ۲۰۲۶-۱۲-۱۱؛ بخش تاریخی زیر برای `ea68f3c` نوشته شده بود). مرجع دامنه: فصل ۲۵۱ سند مادر (مرز V1) و فصل ۲۵۹ (پذیرش) در
`docs/master-spec/Finora_Master_Specification_Final_Chapters_001_260.txt`.
این سند **ادعای پذیرش نیست**؛ نگاشت اجرایی «مسیر واقعی UI → سرویس → داده/مجوز → آزمون» است
با ستون «شکاف» برای آنچه شاهد ندارد. هر سطر فقط با گرپ/اجرای واقعیِ کد در همین SHA پر شده است.

## وضعیت شناسه‌های مالی (به‌روزرسانی‌شده تا `b8a120e`)

| شناسه | وضعیت روی `main@ea68f3c` | شاهد | شکاف باقی‌مانده |
| --- | --- | --- | --- |
| F01 تأیید ثبت | **بسته در دامنهٔ کلاینت+قرارداد** | [#296](https://github.com/davoodmehraban89/Factor-easy/pull/296) + [#297](https://github.com/davoodmehraban89/Factor-easy/pull/297) @`6b4d0e2`: مسیر پیش‌فرض «سرور اول»، هیچ سند محلی پیش از تأیید؛ ۴ مهاجرت با ۲۹ گیت PGlite، ۹۰ مهاجرت روی PostgreSQL 17 واقعی، probe با ۵ نشست هم‌زمان = یک سند | اجرای مهاجرت روی Supabase عملیاتی و آزمون انتها‌به‌انتها با JWT واقعی (نیازمند مجوز جداگانه) |
| F02 پیش‌نویس دارای سند | **بسته** | [#298](https://github.com/davoodmehraban89/Factor-easy/pull/298) @`5aa07f5`: پیوند به سند `draft` دیگر «قطعی» تلقی نمی‌شود؛ ویرایش همان سند از مسیر اتمیک سرور؛ ۳ آزمون مرورگری | حذف حسابرسی‌شده و سنجش دسترسی‌ها از خود UI | — افزوده در #306: سنجش قابلیت `core:delete` و حسابرسی واقعی (`phase5Audit`) برای حذف طرف‌حساب/کالا/شرکت/فاکتور |
| F03 تراکنش ثبت | **کامل‌تر** | `js/posting-engine-client.js` (`postEvent`/`postSourceEvent`/`updateSourceEvent`/`stockMove`) + `posting-engine-client-check` **۳۸ گیت** | تعیین حساب/خط سمت سرور (نگاشت حساب هنوز کلاینتی است) | — افزوده در #307: تعیین آرتیکل سمت سرور (پروفایل ثبت خودکار) + گارد حساب مجاز و مبلغ مرجع سرور |
| F04 انتقال دادهٔ قدیمی | **بسته** | `js/sync.js`: پرچم «انجام شد» فقط پس از تأیید طرف سرور نوشته می‌شود (`settleLegacyMigration`)، انتقال بلافاصله همگام می‌شود، و شکست/خروج انتقال را باز نگه می‌دارد؛ اجرای دوباره رکورد اضافی نمی‌سازد. مسیر `maybeMigrateLegacyData()`+`absorbRecords()` حفظ شد ([#305](https://github.com/davoodmehraban89/Factor-easy/pull/305)) | ۴ آزمون مرورگری `legacy-migration-f04` (تأیید سرور، شکست+تکرار، خروج+ورود بعدی، تکرارپذیری) | — |
| موجودی فروش | **بسته** | [#299](https://github.com/davoodmehraban89/Factor-easy/pull/299) @`73ba7cd`: حرکت `out` از `finora_stock_move` با کلید idempotency؛ رد موجودی فروش را متوقف می‌کند | انبارگردانی و انتقال بین انبارها روی همین قرارداد |
| بودجه‌های UX (p95) | **سنجیده + مسیر ورود تفکیک‌شده** | [#301](https://github.com/davoodmehraban89/Factor-easy/pull/301) @`b8a120e`: فرم ورود ۴۰۵ms، محیط آماده ۱۰ms، فرم فاکتور ۱۲ms (هدف ۳۰۰۰/۵۰۰۰/۳۰۰۰) | p95 روی دستگاه مالک و شبکهٔ واقعی |

**به‌روزرسانی ۲۰۲۶-۱۲-۱۲:** F04 بسته شد (#305)، قرارداد فروش اتمیک اضافه شد (#304)، حذف حسابرسی‌شده/سنجش دسترسی از UI (#306)، تعیین حساب سمت سرور (#307)، و سنجش تفکیکی مسیر ورود (#308)؛ مبنا `b8a120e` بود و main اکنون `c8ed572`. پنج مرحلهٔ کتابچه ادغام شدند: #296، #297، #298، #299، #300، #301. جدول بالا جایگزین وضعیت `ea68f3c` است؛ تاریخچه حفظ شده است.


## ماژول‌های فعال V1

ستون‌ها: UI (نقطهٔ ورود واقعی) · سرویس · داده/مجوز · آزمون · شکاف.

| ماژول | UI → سرویس | داده/مجوز | آزمون | شکاف |
| --- | --- | --- | --- | --- |
| ورود/عضویت شرکت | `index.html` → `js/core.js` (`handleLogin`/`enterApp`) → `js/login-connectivity.js` | Supabase Auth + `organization_members`/`licenses` | `login-startup-readiness` ۱۹، `login-core-load-retry` ۴، `pages-artifact` ۹، `login-connectivity` ۱۳ | p95 واقعی روی دستگاه مالک سنجیده نشده (مرحلهٔ ۴) |
| تنظیمات و شرکت | `view-settings` → `openModule` → `js/companies.js` | `records.companies`, RLS سازمانی | `workspace-access`، `ux-hardening-r2` | پذیرش پس از logout/reload باز است |
| طرف‌حساب / کالا | `view-contacts`/`view-products` | `records.contacts`/`products` | `dom-smoke`، `commerce-route-types` | — |
| فروش (فاکتور) | `view-invoices` → `js/invoices.js` → `finalizeInvoiceDocument` → `jePostSourceRecord` → `runSync` (`finora_sync_records`) | `records.invoices` + `journalVouchers`؛ قفل/یکتایی در مهاجرت‌ها | `accounting-document-workflow` ۱۹ (شامل idempotency و برگشت) | اتصال مستقیم به `finora_post_event` سروری (F01/F03) در main نیست |
| خرید | `view-purchases` → `js/purchases.js` | `records.purchases` | `accounting-document-workflow` | ثبت خودکار خرید بدون پیش‌نویس مستقل (#229 باز) |
| دریافت/پرداخت | `view-payments` → `js/payments.js` | `records.payments` + `finora_allocation_totals` | `allocation-guard` ۲۲ | تخصیص جزئی و تسویه در UI به‌طور کامل سنجیده نشده |
| حسابداری/دفتر | `view-journal`, `view-accounting-foundation` → `js/journal-engine.js`, `js/accounting-foundation.js` | `records.journalVouchers/journalLines`، تریگر عدم‌تغییر قطعی | `posting-engine` ۴۰، `posted-source-immutability` ۲۱، `statements` ۱۴ | — |
| خزانه/چک | `view-cheques` → `js/payments.js` → `finora_cheque_transition` | `finora_cheque_events` + ثبت دفتر | `cheque-lifecycle` ۲۵، `cheque-ledger` ۱۵ | — |
| انبار | `view-inventory` → `js/operations.js` | `finora_stock_movements`, کاردکس | `stock-kardex` ۱۷، `cogs` ۱۵ | فیلتر شرکت/ статуس در حرکات دستی (#223 باز) |
| گزارش‌ها | `view-reports` → `js/phase6-reporting.js`, `js/drilldown.js` | خواندن از دفتر | `statements` ۱۴، `reporting-financial-position` | تطبیق با ماندهٔ افتتاحیه در حالت چندشرکتی (#262 باز) |
| پروژه/پیمان | `view-contracting` → `js/phase4-contracting.js` | `records.contracts*` | `phase4-behavior-check` | — |
| ورود/خروج فایل و پشتیبان | `view-data-center` | `js/backup*` + رمزنگاری离线 | `finora_local_backup_test.py` | بازیابی ایزولهٔ کامل سنجیده نشده |
| چاپ | `js/print.js` (+ `pdf-lib`) | — | `taxpayer-print` ۴، `dom-smoke` (A4/A5) | — |
| اتوماسیون اداری / workflow | `view-*` دفتری → `js/office-*.js` | RPCهای `office_*` + `finora_approval_inbox` | `office-slice-c1..c8` (۲۵ گیت) + **۳ گیت واقعی RLS امروز** | ماژول طبق `PROJECT_STATE` **فریز** است؛ فقط با درخواست جدید مالک توسعه می‌شود |
| دسترسی/RBAC | `finora-org-access-modal` → `js/organization-rbac.js` | `organization_members`, `member_module_permissions`, نقش‌ها | `workspace-access` ۷، `slice-b-rbac-check` | چندنقشی/هم‌زمانی باز |

## قابلیت‌های مشروط (وضعیت واقعی)

| قابلیت | وضعیت | مرز V1 |
| --- | --- | --- |
| دارایی ثابت | پیاده‌سازی هسته + کدینگ | داخل V1 به‌عنوان قابلیت پایه |
| چندارزی | موجود در اسکیمای `currencies`/`exchangeRates` | داخل V1، پذیرش تسعیر باز |
| حقوق و دستمزد | `enterprise-behavior-check` سبز | داخل V1 برای ایران |
| اتوماسیون اداری / OCR / SLA | کامل ولی **فریز** | توسعه ممنوع مگر درخواست جدید مالک |
| مودیان / Industry Cloud / AI تصمیم‌گیر | خارج از V1 | طبق فصل ۲۵۱ خارج از دامنه |

## Issues باز مرتبط (بازخوانی‌شده امروز از API)

`#106` ورود و بارگذاری · `#216` شمارهٔ سند و چرخهٔ پیش‌نویس · `#223` کاردکس دستی · `#229` ثبت خودکار خرید ·
`#238` مهاجرت تولیدکننده‌های قدیمی دفتر · `#245`/`#246` امنیت/دسترسی انبار · `#248` حذف پیش‌نویس ·
`#258` ماتریس قابلیت · `#260` drift مهاجرت · `#262` تطبیق گزارش با دفتر.

## یافتهٔ مبنا (امروز، در PR #294)

اجرای واقعی همهٔ مهاجرت‌ها روی پایگاه‌دادهٔ خالی نشان داد نصب تازه **بازتولیدشدنی نبود**:
کارتابل تأیید روی نصب تازه اجرا نمی‌شد و ثبت‌نام به ستون ناموجود `profiles.phone` می‌نوشت.
این در PR #294 اصلاح و با گیت اجرایی جدید قفل شد. تا سبز شدن آن PR، هیچ ادعای «نصب تازهٔ سالم» پذیرفته نیست.

## گیت مرحلهٔ ۱

- [x] مبنا و CI روی SHA معلوم (`ea68f3c`).
- [x] گیت اجرایی مهاجرت‌ها به‌جای پارس متنی.
- [x] نقشهٔ UI → سرویس → داده/مجوز → آزمون برای ماژول‌های فعال.
- [x] ثبت RED قابل بازتولید (کارتابل/ثبت‌نام) و GREEN آن.
- [ ] زمان‌سنجی مرحله‌ای ورود (۴ پروفایل × ۳۰ نمونه) — به مرحلهٔ ۴ منتقل شد و اینجا به‌عنوان کار باز ثبت است.
