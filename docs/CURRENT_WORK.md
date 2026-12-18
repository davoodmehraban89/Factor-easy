# کار جاری — تنها مرجع زنده

## 2026-12-18 — بستهٔ اصلاح تأیید تعدیل

- Trigger سراسری و RPC گردش سند اصلاح شدند: برای تعدیل خارج از دوره، دلیل، بازبین غیرخالی و مستقل از تهیه‌کننده و شناسهٔ تأیید منطبق با بازبین اجباری است؛ خاموش بودن `requireReview` استثنا ایجاد نمی‌کند.
- آزمون PostgreSQL واقعی با `requireReview=false`: نبود بازبینی، خودبازبینی و دور زدن از مسیر Trigger مستقیم را رد کرد. لاگ job مهاجرت: CLI tracker برابر ۱۳۵/۱۳۵؛ Fiscal acceptance موفق؛ rollback واقعی `ROLLBACK_OK` و آزمون نبود artifact موفق.
- Quality run `50371647512` روی SHA `35e363605c3af51bab70d1b4d4c370d64f690cd5`: همه jobهای DB موفق؛ static-quality هنگام آخرین بررسی هنوز در حال اجرا بود. Security run `50371647435` موفق؛ Dependency Review طبق شرط opt-in رد شده است.
- فرم سند دستی اکنون دلیل تعدیل را می‌گیرد و در create/update ذخیره می‌کند؛ این تغییر بعد از SHA آزموده‌شده ثبت شده و باید در CI بعدی تأیید شود.
- کار UI باز: فرم امن تمدید مهلت مالک و تاریخچهٔ تصمیم‌ها؛ نیازمند RPC خواندن محدود به سازمان/شرکت/سال و تست نقش/DOM است.
- شاخهٔ فعال #382؛ Draft/HOLD. Production فقط read-only؛ هیچ merge/deploy/db push انجام نشده.

---

## اجرای جاری — ۲۰۲۶-۱۲-۱۸

- دستور مالک: ادامهٔ بدون توقف همهٔ کارهای لازم روی بستهٔ سال مالی و Phase 1، با اجرای پیاپی اصلاح، آزمون، بازبینی و ثبت شواهد.
- مبنای زنده: PR #382 Draft/Open، head برابر `e7678129be819d3ded4640c15c384d40ee9ae6e6`؛ CI دقیق همین SHA در Quality run `50357609814` و Security run `50357609790` موفق بوده است. متن PR هنوز SHA قدیمی `ba7c5c3` را ادعا می‌کند.
- نقص بازتولیدپذیر در کد: کنترل تعدیل خارج از دوره باید بازبین غیرخالی و متفاوت از تهیه‌کننده را حتی با `requireReview=false` الزام کند؛ مسیر Trigger منبع و RPC انتقال هر دو باید همین قاعده را اعمال کنند.
- شاخهٔ اصلاحی ساخته شد: `fix/fiscal-adjustment-independent-review-20261218` از head تأییدشدهٔ #382.
- مرزها: فقط candidate و PostgreSQL/Supabase disposable؛ Production read-only؛ بدون db push/repair، Merge یا Deploy.
- اولین بستهٔ اجرایی: بستن خودبازبینی/بازبین غایب تعدیل، افزودن آزمون منفی، سپس اجرای Quality/Security و بررسی rollback واقعی. پس از آن UI و صف Phase 1 ادامه می‌یابد.

---

> این فایل تنها مرجع صف اجرا و اولین اقدام است. تاریخچهٔ اسناد دیگر صف اجرایی نیست.

**آخرین بازخوانی:** ۲۰۲۶-۱۲-۱۶ · GitHub زنده بازخوانی شد؛ Supabase Production فقط read-only؛ هیچ Production write انجام نشد.

---

## ۱. وضعیت مبنا (بازخوانی‌شده)

| مورد | وضعیت واقعی |
|---|---|
| `main` | `421653e68c6086f54c564d132712c83b10af85b0` — squash merge PR #378 |
| PR #378 | MERGED Commit `421653e`; guard مخرب Migration reset در CI محدود شد |
| CI روی main | در اولین بازخوانی push: ۴ DB job و release safety موفق؛ `static-quality` و `CodeQL` در حال اجرا؛ promotion gate و dependency review و Supabase Preview skipped |
| PR #374 | باز؛ head قدیمی `0d689745c62a0df962658658148cc5fd38d30b3c`؛ Quality/Security روی base قبلی موفق، اما باید روی main فعلی بازپایه/بازساخته و دوباره آزموده شود |
| PR #376 | باز؛ head `fcf478f37f755abe45b2b466e77b5a724eba63fb`؛ Quality/Security قبلی موفق؛ باید diff و RPC/Migration compatibility روی مبنای فعلی بازبینی شود |
| PR #377 | branch قدیمی بعد از ادغام #378 از main عقب است؛ جایگزین مستندات روی branch جدید ساخته می‌شود |
| PR #373 | باز، base قدیمی و Quality قبلی قرمز؛ rebase و تشخیص شکست لازم |
| PR #370 | Draft/WIP؛ Quality قبلی قرمز؛ نامزد ادغام نیست تا اصلاح و گیت جدید |
| PR #352 / #291 | Draft و وابسته به پذیرش/وابستگی‌های قبلی؛ ادغام خودکار ممنوع |
| Supabase Production | آخرین بررسی read-only در ۲۰۲۶-۱۲-۱۶: ۸۳ migration؛ آخرین `20261212120733_finora_working_books`; RPCهای چرخهٔ جدید در schema زنده یافت نشدند |
| Migration drift | آخرین ممیزی: ۱۳۳ فایل، ۱۳۲ نسخه متمایز؛ ۷۵ نسخهٔ مخزن در تاریخچه Production نیست؛ ۲۶ نسخهٔ Production فایل دقیق متناظر ندارد؛ timestamp `20261207000000` تکراری |
| گزارش نهایی ایجنت Phase 1 | Voucher RPC Security = BLOCKED / پذیرفته‌نشده؛ blockerها در `docs/audits/2026-12-16/phase1-agent-final-report.md` |
| Production تغییرکرده | خیر؛ صفر DDL/DML، صفر db push/repair، صفر تغییر Auth/RLS/role/grant یا داده مالی |

### شواهد PR #378 (ادغام‌شده)

- head دقیق `2cfc6eff2138667f5e3be829355ec6b7201c9062`؛ Quality و Security هر دو موفق.
- job `migration-apply-database` روی PostgreSQL 17.12 دورریختنی: ۱۳۳/۱۳۳ فایل raw apply، صفر شکست؛ سه گیت tenant isolation موفق.
- آزمون‌های منفی، حذف GITHUB_ACTIONS/CI/opt-in و host/database/service نامعتبر را رد کردند.
- این نتیجه raw SQL روی DB خالی است؛ Supabase CLI tracker، rollback Migration، حل duplicate version یا Production را ثابت نمی‌کند.

---

## ۲. دستور «ادامه» — تنها صف اجرایی

**قاعده:** بعد از هر checkpoint، SHA و CI را از GitHub دوباره بخوان؛ اولویت مالک را رعایت کن؛ سپس اولین کار قابل اجرا را انجام بده. هیچ مرحله‌ای صرفاً به‌خاطر سبز بودن CI پذیرفته نمی‌شود.

### ۲.۱ اولویت مالک و مرزهای توقف

| مورد | وضعیت | شرط بسته‌شدن |
|---|---|---|
| Phase 1 — Voucher RPC Security | 🔴 فعال و BLOCKED؛ کار باید ادامه یابد | بستن blockerهای گزارش ایجنت: CLI/tracker و duplicate version، rollback واقعی Migration، PostgREST/JWT با snapshot/cleanup، Browser، security caller/tenant/search_path، concurrency و بازبینی مستقل |
| Phase 2 | 🟡 در صف وابسته؛ لغو نشده | پس از پذیرش رسمی Phase 1؛ کارهای مستقل و امن در این فاصله متوقف نمی‌شوند |
| Migration روی Supabase Production | 🔴 ممنوع تا مجوز جداگانه | تطبیق SQL و tracker، حل duplicate بدون rewrite تاریخچه، rollback و disposable evidence، preflight و مجوز صریح همان پروژه/پنجره |
| پذیرش نهایی حسابداری/چندکاربره | 🔴 باز | تطبیق دفتر با اسناد منبع و آزمون چندشرکتی/چندکاربره روی Supabase آزمایشی |
| پذیرش ورود روی دستگاه مالک (R16) | 🔴 باز و مستقل | ورود واقعی مالک، شرکت درست و اولین نمای کاری قابل‌استفاده |

### ۲.۲ اولین کار قابل‌اجرا همین حالا

**اولویت اول — PR #374 را روی main فعلی بازسازی، مستقل بازبینی و با CI دقیق ادغام کن.**

- main فعلی `421653e68c6086f54c564d132712c83b10af85b0` است. #374 روی base قبلی `887c479` ساخته شده؛ تغییر main از آن نقطه تا `f69f8bd` فقط مستندات بود و #378 فقط ابزار CI/Migration را تغییر داد. با این حال، نسخهٔ تازهٔ #374 باید از main فعلی شاخه بگیرد و exact-head CI را بگذراند.
- دامنهٔ #374: `index.html`، `js/drilldown.js` و `scripts/accounting-document-workflow.spec.js`. هدف: اثر چک ثبت‌شده در ماندهٔ عملیاتی و دفتر طرف‌حساب، جداسازی company، رد سند rejected و بُعد غیر COUNTERPARTY. قبل از ادغام، برگشت چک و جلوگیری از دوباره‌شماری پرداخت/چک را هم در مدل واقعی کنترل کن.
- پس از CI و بازبینی مستقل، PR قدیمی فقط وقتی بسته می‌شود که PR جایگزین روی main فعلی موجود و قابل ردیابی باشد.

**سپس — PR #376، تکمیل چرخهٔ سه‌مرحله‌ای server-authoritative.**

- #376 به توابع موجود در Migrationهای main مانند `finora_voucher_transition`، `finora_voucher_return_to_draft`، `finora_voucher_delete` و `finora_voucher_direct_delete` متصل می‌شود؛ وجود فایل Migration در مخزن به معنی نصب آن در Production نیست.
- کل diff و caller contract، sync flush، fail-closed، atomicity حذف/بازگشایی، SoD، company/org scope، snapshot/audit و برگشت سند باید بازبینی شوند. CI باید روی base/head فعلی تکرار شود.
- تا حل drift و مجوز جداگانه، هیچ Migration در Production اعمال و هیچ cutover/فعال‌سازی Production انجام نشود.

**بستهٔ Phase 1 — بستن blockerها با شاهد مستقل.**

- Remote Desktop در این نشست دستگاه متصل در دسترس نداشت؛ worktree و raw evidence package گزارش‌شده بازیابی نشدند. patch ۱۸ فایل tracked و ۱۸ فایل untracked را از روی خلاصه حدس نزن.
- با کد و Migrationهای موجود در main، ابتدا inventory دقیق RPC/overload/grant/SECURITY DEFINER و migration order بساز؛ به‌خصوص caller-bound بودن `finora_period_status` و `finora_official_date_for`، امضاهای قدیمی test-mode/reopen، search_path، org/company scope و owner boundary را بررسی کن.
- سپس CLI/tracker روی DB disposable، rollback واقعی هر Migration روی clone، PostgREST/JWT با command/env/exit و snapshot پیش/پس، Browser، source workflow concurrency و HTTP replay را اجرا کن. raw apply ۱۳۳/۱۳۳ به‌تنهایی جای tracker یا rollback را نمی‌گیرد.
- هر اصلاح schema فقط به‌صورت Migration candidate در branch و با تست disposable؛ Production read-only باقی بماند.

**پس از پذیرش Phase 1 — ادامهٔ Phase 2 تا 5.**

- مطابق `docs/FINORA_FIVE_PHASE_EXECUTION_PLAYBOOK_FA.md`: چرخهٔ مالی و فروش؛ سپس انبار/خزانه/گزارش و F04؛ تجربهٔ ورود/UX/بازیابی؛ پذیرش، ادغام و راستی‌آزمایی. پنج مسئولیت معماری، پیاده‌سازی، UX، QA و امنیت/انتشار پیاپی توسط سرپرست اجرا می‌شوند؛ ادعای زیرایجنت موازی بدون ابزار ممنوع.
- هم‌زمان PRهای مستقل و کم‌ریسک را بررسی کن. تمام PRهای باز باید triage شوند: آمادهٔ ادغام، نیازمند rebase/fix، وابسته به migration، Draft/Expected-RED/DO NOT MERGE، یا superseded. PRهای قدیمی زنجیره‌ای را بدون تطبیق dependency و issue/commit history ادغام یا بستن انبوه نکن.

### ۲.۳ صف بعدی

| # | کار | وضعیت |
|---|---|---|
| ۱ | ساخت PR جایگزین #374 از main فعلی و exact-head CI | اولین اقدام |
| ۲ | بازبینی مستقل #376 و اتصال آن به قراردادهای SQL موجود | باز |
| ۳ | ممیزی caller-bound/search_path و overloadهای قدیمی Phase 1 | باز |
| ۴ | Supabase CLI/tracker و duplicate migration version در disposable | باز |
| ۵ | rollback واقعی Migration و PostgREST/JWT/Browser/concurrency | باز |
| ۶ | triage دسته‌ای همه PRهای باز و بستن موارد superseded با شاهد | باز |
| ۷ | Phase 2–5 و پذیرش نهایی V1 | وابسته به پذیرش Phase 1 |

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
