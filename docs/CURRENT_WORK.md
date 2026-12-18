# کار جاری — تنها مرجع زنده

> این فایل تنها مرجع صف اجرا و اولین اقدام است. تاریخچهٔ اسناد دیگر صف اجرایی نیست.

**آخرین بازخوانی:** ۲۰۲۶-۱۲-۱۸ · GitHub و Supabase Production فقط read-only؛ تغییر کد فقط روی شاخهٔ PR #382؛ هیچ Production/DNS write انجام نشد.

---

## ۱. وضعیت مبنا (بازخوانی‌شده در ۲۰۲۶-۱۲-۱۷)

| مورد | وضعیت واقعی |
|---|---|
| `main` | `552816015e3fb76dc7420f92247cacebb2fd0460` |
| CI روی main | Quality run `49864651346`: هر ۶ job موفق؛ Security run `49864651244`: Release/QA safety و CodeQL موفق، Dependency review به‌صورت skipped |
| Release و Pages | Release gate `49866247434` موفق؛ Deploy gated Pages `49866316433` موفق روی همین SHA؛ build stamp خروجی `763dd5f26471` |
| سایت عمومی | `factoreasy.ir`، stamp خوانده‌شده `763dd5f26471`؛ با خروجی Pages همان SHA منطبق |
| PR #382 | باز و Draft/HOLD؛ head `c374724486a985ccebf35193b4537e7b1c758603`؛ Quality `50314290354` هر ۶ job موفق (DOM ۳۲۴، login ۱۵، F02 ۹، About ۵)؛ Security `50314290347` موفق (CodeQL و release/QA safety؛ dependency review skipped) |
| PR #373 | بسته‌شده بدون merge در ۲۰۲۶-۱۲-۱۷؛ هیچ تغییری وارد main نشد |
| PR #370 | Draft/WIP و CI قبلی قرمز؛ نامزد ادغام نیست |
| PR #352 / #291 و زنجیره‌های قدیمی | Draft/وابسته؛ بدون تطبیق dependency ادغام نشوند |
| PR #374 / #376 | هر دو در ۲۰۲۶-۱۲-۱۶ بسته‌شده بدون merge؛ اصلاحاتشان وارد main نشده‌اند و در صف بازسازی مستقل قرار می‌گیرند |
| Supabase Production | آخرین بررسی read-only: ۸۳ migration؛ آخرین `20261212120733_finora_working_books`؛ RPCهای جدید voucher در Production یافت نشدند |
| Migration drift | ۱۳۳ فایل مخزن؛ ۷۵ نسخهٔ مخزن در تاریخچه Production نیست؛ ۲۶ نسخهٔ Production فایل دقیق ندارند؛ نسخهٔ `20261207000000` تکراری |
| Production/DNS writes | هیچ‌کدام؛ صفر DDL/DML، db push/repair، Auth/RLS/role/grant، داده مالی یا تغییر DNS |

### P0 — گزارش ورود مالک و شواهد شبکه

- گزارش دستگاه مالک در ۲۰۲۶-۱۲-۱۷: `LOGIN_BOOTSTRAP_TIMEOUT`، stamp `763dd5f26471`، `SITE_JS_TIMEOUT` و `MANIFEST_TIMEOUT` هر دو در ۱۲٬۰۰۳ms؛ `AUTH_OK` در ۱٬۶۴۰ms؛ `REST_HTTP_401` در ۱٬۲۶۸ms؛ `SIMPLE_HTTP_200` در ۱٬۶۳۲ms.
- کد `js/login-connectivity.js` صریحاً می‌گوید پاسخ ۴۰۱ از ریشهٔ REST فقط دسترسی به gateway را ثابت می‌کند؛ این probe بدون JWT و بدون خواندن جدول است و خطای احراز هویت کاربر محسوب نمی‌شود.
- درخواست‌های دقیق `core.js` و `manifest.json`، با همان query تشخیصی تصویر، از شبکهٔ مستقل پاسخ موفق گرفتند: حدود ۵۰۶ms و ۷۱۹ms. فایل‌ها موجود و از آن مسیر قابل دریافت‌اند؛ این آزمون، شبکهٔ گوشی مالک را تأیید نمی‌کند.
- Cloudflare DNS: چهار رکورد A دامنه به IPهای استاندارد GitHub Pages اشاره می‌کنند و `proxied=false` هستند؛ رکورد AAAA برای apex وجود ندارد؛ `www` به GitHub Pages اشاره می‌کند اما در عمل به apex برمی‌گردد. در مخزن، service worker/registration یافت نشد.
- جمع‌بندی: stamp و deploy صحیح‌اند؛ شواهد فعلی بیشتر به اختلال مسیر دستگاه/شبکه یا محدودیت مرورگر در دریافت منابع GitHub Pages اشاره می‌کنند، اما علت نهایی روی همان دستگاه هنوز اثبات نشده است.
- R16 / پذیرش ورود روی دستگاه مالک در ۲۰۲۶-۱۲-۱۷ با تأیید صریح مالک بسته شد: مالک اعلام کرد «درست شد ورود انجام شد». گیت ورود **PASS / OWNER-CONFIRMED** است؛ نمایش شرکت/نمای کاری نیز در همین تأیید ورود مبنا قرار گرفت. اگر پس از ورود، داده یا شرکت نادرست مشاهده شود، آن موضوع یک پذیرش مستقل داده/tenant است و نباید با گیت ورود مخلوط شود.

---

## ۲. دستور «ادامه» — تنها صف اجرایی

**قاعده:** بعد از هر checkpoint، SHA، CI و PRها را از GitHub دوباره بخوان؛ سپس اولین کار قابل‌اجرا را انجام بده. CI سبز به‌تنهایی پذیرش نیست.

### ۲.۱ اولویت مالک و مرزهای توقف

| اولویت | کار | وضعیت و شرط بسته‌شدن |
|---|---|---|
| P0 — LOGIN | ورود در دستگاه مالک | تشخیص فنی تا حد شبکه محدود شده؛ R16 در ۲۰۲۶-۱۲-۱۷ با تأیید صریح مالک بسته شد؛ هیچ تغییر DNS/میزبانی بدون اجازه جداگانه. |
| P1 — PR #382 | Voucher RPC Security و صحت گردش دفتر | بازبینی مستقل روی head `8053f7f546b666587cad1f539a62e22037b09615` انجام و ۷ finding به‌صورت review در GitHub ثبت شد؛ علاوه بر آن دو blocker قدیمی Phase 1 در reopen/source mapping باز هستند. PR همچنان Draft/HOLD؛ تا اصلاح، آزمون منفی، rollback واقعی و مجوز مستقل rollout، merge/deploy ممنوع. |
| P2 — Phase 1 | CLI/tracker، duplicate migration، rollback، PostgREST/JWT، Browser، concurrency/replay و security review | BLOCKED؛ هر آزمون روی محیط دورریختنی/clone؛ Production فقط read-only. raw SQL apply یا PGlite جای این شواهد را نمی‌گیرد. |
| P3 — PR triage | دسته‌بندی ۷۴ PR باز | MERGE-READY / NEEDS-REBASE / DEPENDS-ON-MIGRATION / DRAFT-DO-NOT-MERGE / SUPERSEDED؛ فقط بستن superseded با شاهد و comment پیوندی؛ بدون bulk merge. |
| P4 — پذیرش مالی | چک‌لیست مالک | backup، ترتیب Migration، dry-run، تست چک ۵۰۰/۱۰۰، و demo سه‌نفرهٔ draft→review→final. |

### ۲.۲ وضعیت P1 — بازبینی و اصلاح PR #382

**بازبینی فنی مالک و اصلاحات کاندیدا روی شاخهٔ PR #382 ثبت شده‌اند؛ بازبینی مستقل شخص ثالث هنوز لازم است.** وضعیت دقیق head `b3e7bb1798b47783cceb4d460469749a825977b6` است. موارد زیر از یافته‌ها به تغییر کد/آزمون تبدیل شده‌اند:

1. قرارداد wrapper سازمانی `runSync()` اکنون `true/false` برمی‌گرداند و `syncLastError` را مدیریت می‌کند؛ آزمون Playwright برای flush موفق سازمانی اضافه شد.
2. RPCهای destructive حالت آزمون به مالک فعال سازمان محدود شدند؛ حذف مستقیم فقط برای سند `draft` مجاز است؛ آزمون منفی عضو غیرمالک دارای `configure/finalize` اضافه شد.
3. helper reset منبع اکنون با `organization_id`، `owner_id` و `companyId` دقیق ردیف سند تطبیق می‌کند؛ بازگشایی گروهی نیز هر سه scope را رعایت می‌کند. آزمون‌های منفی TM-33، TM-33B، TM-34A و TM-34E مرز مالک/شرکت را می‌سنجند.
4. شمارهٔ draft برگشت یک‌بار تخصیص می‌یابد و در هر دو فیلد سازگاری استفاده می‌شود؛ آزمون برابری اضافه شد.
5. صف گردش اکنون organization صریح می‌گیرد؛ فراخوانی‌ها و آزمون جداسازی صف بین دو سازمان به‌روزرسانی شد.
6. بازگشایی گروهی برای `sourceType=reversal` mapper سند عملیاتی را صدا نمی‌زند؛ UPDATE به organization و owner همان ردیف محدود و تعداد ردیف تغییرکرده بررسی می‌شود.
7. rollback اجرایی در `supabase/rollback/20261216210000_finora_voucher_workflow_hardening.rollback.sql` وجود دارد؛ job جدید روی DB دورریختنی `rollback_checks=1` را PASS کرده و Supabase CLI tracker نیز `134/134` را پذیرفته است.
8. آزمون PGlite برای schema واقعی tenant به کلید `organization_id` برگشت؛ تست‌های تاریخی migration/sync قدیمی با fixture تاریخی owner-key اجرا می‌شوند، نه با جعل schema Production.

**وضعیت CI head فعلی:** Quality run `50310275276`؛ پنج job پایگاه‌داده موفق و `static-quality` در حال اجراست. Security run `50310275342`؛ CodeQL و release/QA safety موفق، Dependency Review به‌علت شرط opt-in skipped است. در head قبلی `a2109eb`، migration apply و tracker 134/134، rollback و PostgREST/JWT 2/2 روی سرویس دورریختنی موفق بودند. آزمون exact-head جدید برای helper شش‌آرگومانی و scope شرکت هنوز نهایی نشده است. PR #382 تا پایان CI، بازبینی شخص ثالث، concurrency/replay و پذیرش حسابداری Draft/HOLD و غیرقابل merge/deploy می‌ماند.

### ۲.۳ وضعیت P0 — ورود مالک

**PASS — OWNER CONFIRMED**

مالک در ۲۰۲۶-۱۲-۱۷ صریحاً تأیید کرد: «درست شد ورود انجام شد». گیت R16 بسته شد. هیچ تغییر DNS، Cloudflare proxy، میزبانی یا Production برای این نتیجه انجام نشد. صحت شرکت/دادهٔ نمایش‌داده‌شده پس از ورود، در صورت بروز اختلاف، پذیرش مستقل tenant/data خواهد بود.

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
- پذیرش ورود روی دستگاه مالک **PASS / OWNER-CONFIRMED** در ۲۰۲۶-۱۲-۱۷ است؛ این تأیید، صحت تمام داده‌های مالی یا جداسازی tenant را به‌تنهایی ثابت نمی‌کند.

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


## ۷. آخرین checkpoint — ۲۰۲۶-۱۲-۱۸ / PR #382 exact head

- main ثابت و protected: `552816015e3fb76dc7420f92247cacebb2fd0460`. PR #382 باز و Draft/HOLD؛ head فعلی `c374724486a985ccebf35193b4537e7b1c758603`.
- یافتهٔ واقعی هم‌زمانی: دو فروش هم‌زمان با یک source گاهی روی unique key حرکت انبار به 23505 می‌رسیدند. تابع `finora_stock_move` در candidate migration با advisory transaction lock سطح warehouse، payload-aware idempotency و conflict reconciliation اصلاح شد.
- آزمون واقعی PostgreSQL/PostgREST با JWT روی head فعلی: sale/ledger/stock `28/28`؛ PostgREST/JWT `5/5`. دو درخواست هم‌زمان فروش فقط یک voucher و یک stock movement ساختند؛ دو خروج هم‌زمان نتوانستند موجودی را منفی کنند؛ idempotency key با payload متفاوت با `FINORA_VERSION_CONFLICT` رد شد.
- Migration apply: `134/134`؛ rollback snapshot `rollback_checks=1`؛ Supabase CLI tracker `134/134`. Snapshot rollback اکنون تعریف و ACL تابع `finora_stock_move(jsonb)` را نیز بررسی می‌کند.
- Quality run `50314290354`: هر ۶ job موفق؛ DOM/Playwright ۳۲۴، login روی Pages واقعی ۱۵، F02 ۹ و About/support ۵ آزمون موفق. Migration SQL parse و همهٔ گیت‌های فاز موفق‌اند.
- Security run `50314290347`: CodeQL و Release/QA safety موفق؛ Dependency Review طبق شرط opt-in skipped.
- برای سازگاری PGlite، وابستگی کامپایل‌زمانی `%rowtype` به جدول stock از تابع candidate حذف شد؛ PGlite نیازی به شبیه‌سازی جدول انبار ندارد، در حالی که SQL واقعی در PostgreSQL اجرا می‌شود.
- PR body #382 با این شواهد به‌روزرسانی شد. PR همچنان Draft/HOLD؛ بازبینی شخص ثالث، تکمیل exact-head browser CI و پذیرش حسابداری لازم است.
- هیچ تغییری روی main، Production Supabase، DNS، Auth/RLS/role/grant یا دادهٔ مالی انجام نشده است.


## ۸. تکمیل exact-head CI — ۲۰۲۶-۱۲-۱۸

- PR #382 head `c374724486a985ccebf35193b4537e7b1c758603`؛ Quality `50314290354`: هر ۶ job موفق.
- static-quality: Playwright DOM `324 passed`؛ login روی Pages واقعی `15 passed`؛ کنترل دسترسی F02 `9 passed`؛ About/support `5 passed`.
- sale-ledger-stock real PostgreSQL: `28/28`; PostgREST/JWT: `5/5` شامل concurrency sale، جلوگیری از overdraw و mismatch idempotency.
- migration apply: `134/134`; rollback snapshot: `rollback_checks=1`; Supabase CLI tracker: `134/134`.
- Security `50314290347`: CodeQL و Release/QA safety موفق؛ Dependency Review به‌علت opt-in skipped.
- PR #382 همچنان Draft/HOLD؛ بازبینی مستقل شخص ثالث و پذیرش حسابداری لازم است. CI سبز مجوز merge/deploy یا Production migration محسوب نمی‌شود.
