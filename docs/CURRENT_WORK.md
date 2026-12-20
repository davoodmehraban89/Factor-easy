# کار جاری — تنها مرجع زنده

> تنها صف اجرا؛ تاریخچه در ادامه حفظ شده است.

**آخرین بازخوانی:** ۲۰۲۶-۱۲-۱۹

## ۱. وضعیت مبنا

| مورد | وضعیت واقعی |
|---|---|
| `main` | `552816015e3fb76dc7420f92247cacebb2fd0460` — #369 و #381 ادغام شده‌اند |

- #382 Draft؛ head پیش از ثبت مأموریت `956bcfd435de4f0f54785aa3ed47bb5bc4e32b34`؛ Quality 50400532403 شش job موفق؛ Security 50400532357 دو موفق، dependency review skipped. ثبت مأموریت در 5b30bd58e0002a4eb726e3135410acd7d336ec30؛ CI تازه لازم.
- #370 Draft 40f592a؛ #386 بسته و ادغام‌نشده c0bd7e5؛ تطبیق موردی لازم. #383 باز 26d58dd؛ حفظ شاهد مالک. #385 بسته و ادغام‌نشده.
- Pages run 50402001622 skipped؛ آخرین انتشار موفق 49866316433 روی main فعلی؛ Quality 49864651346، Security 49864651244، Release gate 49866247434 موفق. فایل سروشده نیازمند readback تازه.
- Production: وضعیت زنده نامعلوم؛ هیچ نوشتنی مجاز نیست.

## ۲. دستور «ادامه» — تنها صف اجرایی

### ۲.۱ اولویت مالک و مرزهای توقف

فقط موج صفر؛ موج‌های ۱ تا ۱۰ و ماژول‌های فریزشده خارج از دامنه. ادغام پس از تمام گیت‌های پذیرش مجاز؛ Production فقط خواندنی. تصمیم حسابداری داده واقعی جداگانه متوقف شود؛ کار مستقل ادامه یابد.

### ۲.۲ آخرین ادامه — ۲۰۲۶-۱۲-۲۰ (بازخوانی جدید)

- آخرین #382 head: `cd46d56d99a0250cb835da807542aed90a8655a6`؛ Draft باز، base/main `552816015e3fb76dc7420f92247cacebb2fd0460`.
- Quality run `50665856294` SUCCESS: static-quality، c8-policy-database، sale-ledger-stock-integrity، identity-wave5a-database، migration-apply-database و d1-request-database همگی SUCCESS. Security `50665856217`: Release Safety و CodeQL SUCCESS؛ Dependency Review SKIPPED.
- Playwright در static-quality: `329 passed`; سناریوهای registered received/issued cheque و فرم واقعی ثبت چک (outbound/inbound) در تست اجرا شده‌اند. فرم، سند draft متوازن و replay همان شناسه را بررسی می‌کند. اما سناریوی فرم واقعی هنوز ماندهٔ ۵۰۰/۴۰۰ را به ledger و RPC واقعی قطعی‌سازی وصل نمی‌کند؛ آزمون ماندهٔ ۵۰۰/۴۰۰ فعلی همچنان داده را مستقیماً در datastore می‌سازد و status را دستی عوض می‌کند. مرحله ۲ کامل نیست.
- بازبینی مستقل قدیمی PR دارای ۷ یافته بود. بازخوانی کد head فعلی نشان می‌دهد موارد زیر در نسخهٔ فعلی اصلاح/پوشش دارند: owner-only در return/delete؛ حذف فقط پس از draft؛ source reset با owner/org/company؛ reversal draft number یک‌بار تخصیص؛ queue با organization صریح؛ rollback اجرایی و تست‌شده. آزمون‌های TM-05B، TM-05C، TM-33، TM-34 و تست صف دو سازمان موجودند. pgcompat اکنون کلید اصلی Production-faithful یعنی organization_id/collection/id را دارد. با این حال review مستقل تازه و APPROVE برای SHA فعلی موجود نیست.
- PostgreSQL واقعی CI: ۱۳۵/۱۳۵ migration apply؛ Supabase CLI tracker ۱۳۵/۱۳۵؛ تست fiscal سه‌نقشی/grace/adjustment و rollback موفق. این PostgreSQL دورریختنی CI است، نه Production.
- Production Supabase read-only preflight انجام شد: پروژه `Finora ERP – Production`، شناسه `hcsixhqbyuhpshfwqpjx`، ACTIVE_HEALTHY، PostgreSQL 17.11.0.003. آخرین migration نصب‌شده `20261212120733_finora_working_books`. چهارده migration پس از آخرین نسخهٔ نصب‌شده هنوز روی Production نصب نیستند: `20261212130000_finora_voucher_number_backfill`، `20261212140000_finora_voucher_lifecycle`، `20261213090000_finora_cheque_post_effect_phase3`، `20261213100000_finora_cheque_registration_draft`، `20261213110000_finora_voucher_review_finalize`، `20261213120000_finora_reopen_posted_to_draft`، `20261213130000_finora_company_test_mode`، `20261213140000_finora_company_boundary`، `20261213150000_finora_official_date`، `20261213160000_finora_cheque_zero_sum`، `20261213170000_finora_reopen_org_scope`، `20261213180000_finora_delete_snapshot`، `20261216210000_finora_voucher_workflow_hardening` و `20261218211000_finora_fiscal_year_finalization_guard`. فقط دو فایل rollback برای دو migration آخر وجود دارد؛ برای ۱۲ migration قبلی rollback مستقل در مخزن موجود نیست. بنابراین مسیر Production تا طراحی/آزمون rollback یا forward-recovery برای همهٔ ۱۴ مورد آمادهٔ اجرا نیست. جست‌وجوی pg_proc برای `finora_voucher_transition`, `finora_set_voucher_grace`, `finora_list_voucher_grace`, `finora_official_date_guard`, `finora_voucher_finalize`, `finora_voucher_delete`, `finora_post_reversal_event` نتیجه خالی داد. Production به‌وضوح نیازمند این دو migration است؛ هیچ write انجام نشد.
- ترتیب اجرا فقط پس از تکمیل برنامهٔ rollback/forward-recovery برای ۱۴ migration، backup/restore point، اجرای clone واقعی و پذیرش حسابداری مشخص شود. rollback موجود فقط برای دو migration آخر است؛ اجرای Production فعلاً مسدود است. dry-run باید روی clone انجام شود؛ پس از اجرا migration list و pg_proc/ACL/constraint post-check لازم است. هیچ فرمان اعمال Production در این مأموریت اجرا نشود.
- آخرین Pages/Release gate روی main: runهای `50666682671` و `50666688356` SKIPPED؛ بنابراین فایل سروشدهٔ جدید از این اجراها قابل اثبات نیست. انتشار قبلی موفق 49866316433 است. علت skip هنوز از اجرای موفق مرتبط استخراج نشده؛ قبل از پایان مرحله ۵ باید workflow_run ورودی و شرط exact-SHA بررسی شود.
- مرحله بعد: تکمیل اتصال فرم چک به ledger/RPC و مانده؛ سپس بازبینی تازهٔ مستقل؛ بعد Pages login/retry/served artifact و مراحل ۳ تا ۵. Merge/Production write ممنوع تا همهٔ گیت‌ها.

### ۲.۲ آخرین ادامه — ۲۰۲۶-۱۲-۲۰

- آخرین #382 head: `73337c5e22b8759f9ec3d024dcc03ccec3fb70ed`؛ Draft باز؛ main همچنان `552816015e3fb76dc7420f92247cacebb2fd0460`.
- در `scripts/accounting-document-workflow.spec.js` Fixture پایهٔ fakeServer با `dimensionTypes/COUNTERPARTY` و `dimensionValues/QA_CONTACT` شرکت‌محور تکمیل شد؛ commit `73337c5e22b8759f9ec3d024dcc03ccec3fb70ed`. CI هنوز برای این SHA ایجاد نشده است.
- Quality run قبلی `50665598859`: پنج job دیتابیس موفق؛ static-quality هنوز روی `Migration SQL parse`، ۲۶/۱۱۸ step موفق و بدون failure گزارش‌شده؛ Security run `50665598869`: Release Safety و CodeQL موفق، Dependency Review skipped.
- آزمون‌های موجود ماندهٔ چک (`accounting-document-workflow.spec.js:1223–1329`) هنوز voucher/line را مستقیماً در datastore می‌سازند و status را دستی عوض می‌کنند؛ شاهد مسیر فرم واقعی و RPC قطعی‌سازی نیستند. سناریوی فرم جدید در خطوط انتهایی ثبت/تکرار و توازن سند موقت را می‌سنجد، اما ماندهٔ ۵۰۰/۴۰۰ و finalize server واقعی را ثابت نمی‌کند.
- اقدام بعدی: منتظر/بررسی CI روی SHA جدید؛ سپس افزودن regression فرم-به-ledger با fixture شرکت‌محور و مسیر RPC واقعی (نه دستکاری datastore)، سپس مرحلهٔ ورود Pages با شاهد قبلی #383 و مراحل ۳ تا ۵. هیچ ادغام یا Production write تا تکمیل همهٔ گیت‌ها.

### ۲.۲ اولین کار قابل اجرا

مرحله ۲: اعتبارسنجی آزمون فرم چک db6022d (Quality 50509125850 در AS-03/04/05 به علت قالب SHA متوقف شد؛ پنج DB job و Security موفق). تکمیل قطعی‌سازی RPC؛ سپس ورود Pages و late response. آزمون‌های موجود accounting-document-workflow.spec.js:1223–1329 فقط fixture مستقیم datastore و تغییر دستی status دارند؛ مانده ±۵۰۰/±۴۰۰ را ثابت می‌کنند نه مسیر ثبت/قطعی‌سازی/replay. #383 شاهد مالک و stamp 763dd5f26471 را حفظ کند. بدون احیای خودکار #373/#385.

تطبیق اولیه #370/#386: migration افزایشی 20261218211000 خطوط 123–149 و 315–335 کنترل endDate/grace/adjustment؛ voucher_fiscal_workflow_real_pg.sql خطوط 63–274 آزمون مالک، انقضا، قفل و استقلال بازبین حتی requireReview=false. #386 در #382 جذب شده؛ انتقال wholesale #370 ممنوع. آزمون مستقل کبیسه/مرز timezone و سایر گیت‌های مرحله ۳ باز هستند.

### ۲.۳ صف بعدی

1. مرحله ۲: Pages build، ورود و timeout/retry/late response با اجرای یک‌باره bundle؛ فرم واقعی چک پرداختنی ۵۰۰/۱۰۰، مانده موقت ۴۰۰ و قطعی ۵۰۰، سپس هر دو ۴۰۰؛ replay و چک دریافتی با علامت مستقل.
2. مرحله ۳: همه مسیرهای منبع موقت؛ سه هویت سروری، تاریخ صدور/رسمی/زمان ثبت/شماره و audit؛ endDate و کبیسه، grace مالک، adjustment مستقل، قفل و تغییر بعد از review؛ دو سازمان، owner/member، reopen ۳ سپس ۲، concurrency PostgreSQL، snapshot حذف و حفظ عطف/شماره موقت و وضعیت بانکی چک.
3. مرحله ۴: preflight فقط خواندنی یا نامعلوم؛ فهرست migration/rollback/dry-run/post-check؛ RPC missing fail-closed؛ conversion فقط disposable با شمارش شرکت، توازن، حفظ شماره و audit و idempotency.
4. مرحله ۵: اصلاح کوچک با regression منفی، بازبینی مستقل، Playwright/PGlite/PostgreSQL و exact-head CI؛ ادغام محافظت‌شده، تطبیق شاخه وابسته، #383 فقط با مستند دقیق؛ CI main و Pages served readback. گزارش چهار وضعیت و اقدام واقعی مالک.

---

## ۳. انجام فنی / وضعیت Issue (نه صف اجرا)

| Issue | انجام فنی | وضعیت Issue | شاهد |
|---|---|---|---|
| **#223** — کاردکس دستی: شرکت، `posted`، علامت خروجی/انتقال | ✅ ادغام و منتشر شد: `b41968c` (PR #340) | 🟡 باز — فقط نبود دسترسی `issues:write` | گیت `manual-kardex-scope` ۶/۶؛ روی کد قبلی ۴ شکست |
| **#262** — تطبیق گزارش با دفتر | ✅ از قبل توسط #265 (`3332388`) تحویل شده | 🟡 باز — بدون نیاز به کد | بخش G01 در `scripts/phase6-behavior-check.mjs` سبز |

### ۳.۱ متن‌های آمادهٔ اعمال با دسترسی `issues:write`

```text
# عنوان تازهٔ #223
[QA gap] Kardex manual movements ignore company/status filters and outbound/transfer signs
# بستن #223 (completed)
رفع شد در b41968c (PR #340). گیت supabase/tests/posting/manual-kardex-scope.test.mjs
۶/۶ روی کد اصلاح‌شده و ۴ شکست روی کد پیش از اصلاح.
# بستن #262 (completed)
تحویل‌شده در 3332388 (PR #265)؛ بخش G01 در scripts/phase6-behavior-check.mjs سبز است.
```
| عنوان #223 | عنوان پیشنهادی آماده: «[QA gap] Kardex manual movements ignore company/status filters and outbound/transfer signs» | 🔴 اصلاح نیاز به `issues:write` دارد؛ متن آماده در بخش ۳.۱ | — |

---

## ۴. مرحلهٔ ۴ کتابچه — ورود (اندازه‌گیری بازخوانی‌شده روی `975843e`، ادغام‌شده در `31e5146`)

**شاهد شکاف که اصلاح شد:** معیار «نمای کاری» در آزمون‌های موجود از `offsetWidth`
می‌آمد. سنجش نشان داد پس از یک ورود **ناموفق** (`BOOT_ACCOUNT_ACCESS_DENIED`, `currentUser=null`)
هم `#view-dashboard` ابعاد ۹۰۶×۸۵۸ و `display:block` دارد — در حالی که
`elementFromPoint(center)` = `auth-visual` بود؛ یعنی پوشش ورود روی صفحه است.
آن معیار **کاذب** بود.

### شکاف دوم که در این نشست بسته شد (مهم‌تر)

`L4-3` (کندی ← کلیک زودهنگام ← timeout ← تلاش دوباره) در عمل همیشه به
`BOOT_ACCOUNT_ACCESS_DENIED` می‌رسید، چون فقط `/token` شبیه‌سازی شده بود و مسیرهای
REST (پروفایل/شرکت/records) به شبکهٔ واقعی می‌رفتند. آزمون به‌خاطر معیار **ضعیف**
(«فرم قابل‌تکرار») سبز می‌شد، در حالی که معیار کتابچه «کاربر باید بتواند عمل کند» است.
اکنون کل بک‌اند ساختگی در همان سناریو نصب می‌شود و معیار قوی assert شده است:

| تلاش | نتیجه |
|---|---|
| اول: پاسخ نمی‌رسد | `failed · TIMEOUT_AUTH_REQUEST` — پایان مشخص، نه انتظار بی‌پایان |
| در حین flight: کلیک دوباره | `reqs=1` (درخواست دوم ساخته نشد)، دکمه `در حال ورود…` |
| دوم بدون reload | **`success`** و `operable:true` — مرکز صفحه `card fin-chart-card`، پوشش ورود رفته، `currentUser` ست شده |

### اعداد اندازه‌گیری‌شده (۳۰ نمونه، Chromium headless، `_site`، شبکهٔ محلی، بدون شبیه‌سازی کندی)

| سنجه | هدف کتابچه | p50 | p95 | نتیجه |
|---|---|---|---|---|
| کلیک معتبر → آغاز درخواست ورود | ≤ ۳۰۰ms | ۷ms | ۱۲ms | ✅ |
| فرم ورود قابل‌استفاده | ≤ ۳۰۰۰ms | ۱۳۲ms | ۱۹۱ms | ✅ |
| محیط آماده پس از ورود | ≤ ۵۰۰۰ms | ۸ms | ۱۳ms | ✅ |
| ورود موفق → اولین عمل واقعی (فرم فاکتور) | ≤ ۵۰۰۰ms | — | ۱۲ms | ✅ |

تفکیک مراحل مسیر موفق (`L4-5`): `AUTH_REQUEST=12ms` · `TENANT_READS=52ms` · `ENTER_APP=1ms` · کل `164ms`.

### بازبین مستقل — `scripts/login-stage-budgets.review.mjs` ۱۴/۱۴
شامل سه بررسی تازه که ادعای این نشست را ردپذیر می‌کند:
`RV-12` معیار قوی assert شده (نه فقط فرم قابل‌تکرار) · `RV-13` مسیرهای REST هم پوشش دارند · `RV-14` مسیر موفق ≥۵ assert.

### آزمون منفی (اثبات اینکه گیت واقعی است)
با حذف بک‌اند ساختگی از همان سناریو: **۱ failed** با پیام
«پس از timeout و تلاش دوباره، کاربر باید در نمای کاری عمل کند (نه فقط فرم باز)». نسخهٔ درست: ۵/۵.

### انتشار فایل اصلاح‌شده
تغییر این نشست فقط در `scripts/*.spec.js`/`*.review.mjs` است (در خروجی Pages نیستند).
برای فایل‌های داخل دامنهٔ هش، محتوای سروشده با build محلی مقایسه شد:
`js/core.js` ⇒ `f0ccdc79…` سروشده = `_site` · `js/login-incident.js` ⇒ `21499f0c…` سروشده = `_site`.

### آنچه این بسته ثابت نمی‌کند
- هیچ p95 روی دادهٔ چند‌شرکتی بزرگ یا شبکهٔ کند واقعی اندازه‌گیری نشد.
- پذیرش روی دستگاه مالک **باز** است؛ آزمون موفق با حساب **آزمایشی میزبانی‌شدهٔ مجاز** انجام نشد (حساب در دسترس نبود).

## ۵. بند ۵ کتابچه — چاپ A4/A5 و بازیابی بکاپ (انجام‌شده)

### چاپ: `scripts/print-paper-a4-a5.spec.js` (۳ سناریو)
شکاف واقعی: هیچ آزمونی اندازهٔ کاغذ را در **PDF واقعی** نمی‌سنجید و مسیر A5 غیررسمی هیچ گیتی نداشت.

| قالب | کاغذ در spec | کاغذ در PDF واقعی | رقم لاتین | سرریز افقی |
|---|---|---|---|---|
| رسمی | A4 landscape | **۲۹۷×۲۱۰mm** | ۰ | ندارد |
| غیررسمی | A5 landscape | **۲۱۰×۱۴۸mm** | ۰ | ندارد |

قلم: `"Vazirmatn FD", sans-serif` · مبلغ و واحد «ریال» فارسی · `PRT-NEG` ثابت می‌کند گیت اندازه را واقعاً می‌گیرد.

**یک تلهٔ سنجش که خودم اول در آن افتادم:** `page.pdf()` روی صفحهٔ بیرونی، `@page` خود اپ (A4) را می‌دهد و A5 را پنهان می‌کند. سنجش درست، PDF از **خود سند ایزوله** است.

### بازیابی: `supabase/tests/recovery/backup-restore-roundtrip.test.mjs` (۱۱ سناریو)
شکاف واقعی: آزمون موجود با `pg_dump/age/pg_restore` **ساختگی** کار می‌کند و خودش می‌گوید بازیابی واقعی را ثابت نمی‌کند.

- پایگاه مبدأ و مقصد **دو نمونهٔ جدا** PGlite؛ مقصد پیش از بازیابی واقعاً خالی است.
- تطبیق: شمارش، جمع بدهکار/بستانکار، **اثر انگشت SHA-256 ردیف‌ها** (یکسان) و حفظ `posted`/`draft`.
- دو ناوردایی در مقصد فعال می‌مانند (ردیف بی‌سند و ردیف با بدهکار+بستانکار رد می‌شوند).
- دستکاری یک ردیف، چک‌سام را عوض می‌کند؛ و در آزمون جدا ثابت شد که اثر انگشت اختلاف یک قلم را **می‌گیرد**.

**دامنهٔ صریح:** این شاهد «PGlite محلی» است، نه `pg_dump` تولیدی، نه رمزنگاری age (که در محیط نصب نیست) و نه Supabase عملیاتی.

## ۶. بند ۶ کتابچه — عیب واقعی که پذیرش V1 را می‌بست

`node scripts/phase-gate.mjs` روی `main` **۹/۱۰** بود، در حالی که `docs/ACCEPTANCE-MATRIX.md`
«✅ همهٔ فازها» می‌گفت. فاز ۱۰ با `SIGKILL` شکست می‌خورد.

**علت واقعی (سنجیده‌شده، نه حدس):** `supabase/tests/posting/subsystem-error-codes.test.mjs`
برای هر سناریو یک نمونهٔ PGlite می‌ساخت و هیچ‌کدام را نمی‌بست. هر نمونه ~۱۶۵–۲۲۰MB RSS
می‌گیرد و `close()` حافظهٔ WASM را آزاد **نمی‌کند**. روی میزبان ۲GB، OOM killer فرایند را
وسط فایل می‌کشت: فقط ۴ سناریو از ۱۲ اجرا می‌شد و فایل «قرمز» می‌شد.

| پیش از اصلاح | پس از اصلاح |
|---|---|
| ۴/۱۲ سناریو اجرا، `SIGKILL` | **۱۲/۱۲ PASS** |
| `phase-gate` ۹/۱۰ | **۱۰/۱۰** |
| ماتریس: جمع ۲۳۰ (کهنه) | **۲۴۴** (اندازه‌گیری امروز) |

**اصلاح:** یک نمونهٔ مشترک با `drop schema public cascade` میان سناریوها.
سنجش: ۶ دور بازنشانی ⇒ RSS ثابت (رشد ۱MB). هیچ سنجه‌ای حذف نشد.
**گیت رگرسیون:** `supabase/tests/posting/pglite-memory-budget.test.mjs` (۳/۳) + گام CI.
روی کد قدیمی همان گیت قرمز می‌شود (`PG-01` فایل متخلف را نام می‌برد).

## ۵.۱ محدودیت‌های شناخته‌شدهٔ ابزار

- توکن محلی نه `actions:write` دارد و نه `issues:write` (هر دو ۴۰۳)
  ⇒ retry مستقیم workflow و بستن Issue ممکن نیست؛ commit روی `main` تنها راه است.
- `js/products.js` در دامنهٔ هش شناسهٔ ساخت نیست ⇒ تغییر آن شناسه را عوض نمی‌کند.
- Playwright پس از هر ویرایش `js/` نیاز به `node scripts/build-pages.mjs` دارد.

## ۶. آنچه «نامعلوم» است و نباید ادعا شود

- هزینه/توکن/تعداد واقعی فراخوانی ایجنت‌ها: **لاگ ندارد ⇒ نامعلوم** (R15).
- Production E2E، هم‌زمانی واقعی کاربران، بازیابی پشتیبان: **تأیید نشده**.
- وضعیت لحظه‌ای Supabase عملیاتی: بدون preflight ادعا نمی‌شود (R17).
