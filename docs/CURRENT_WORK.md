# کار جاری — تنها مرجع زنده

> این فایل تنها مرجع صف اجرا و اولین اقدام است. تاریخچهٔ اسناد دیگر صف اجرایی نیست.

**آخرین بازخوانی:** ۲۰۲۷-۰۱-۰۱ · P0 ورود وب Factor-easy؛ main=`36ecbe9780a3`؛ head قبلی #399=`03bdbfcea871` هر دو CI موفق؛ آزمون Chrome با candidate اجرا شد ولی login-connectivity/recovery با ERR_CONNECTION_RESET شکست خورد. اصلاح retry پاسخ ناقص در همین شاخه؛ گیت head جدید و پذیرش مالک باز.

**AS-05 — مرجع زنده و کوتاه:** SHA ثبت‌شده باید commit واقعی و جد main باشد و حداکثر ۲ commit عقب بماند. پس از هر ادغام، SHA زنده را بازخوانی و همین سند را با یک commit مستنداتی مستقل به‌روز کن؛ آستانهٔ ۲ commit و هیچ گیت Quality/Security/Release/مالی را افزایش یا تضعیف نکن.

---

## ۱. وضعیت مبنا (بازخوانی‌شده)

| مورد | وضعیت واقعی |
|---|---|
| `main` | `36ecbe9780a3f1b9d9e3348b39dcc31970465b1c` — #396/#398 merged؛ Quality/Security روی این baseline موفق |
| PR #392 | ادغام و انتشار موفق؛ Aram stamp bbb5a5e5ac70، HTML/core HTTP 200 و Range 206؛ cold Chrome و ورود واقعی هنوز باز |
| PR #395 | MERGED در `5ea1fea0`; CodeQL Action V4 و quality guard V4؛ Quality 51995300325 و Security 51995300285 روی exact PR head موفق |
| PR #399 | Draft/open/mergeable؛ head `acd2ec66e57ce8f2798a28f6046a7b0712e4aaca`؛ Quality `53019495358` و Security `53019495400` موفق؛ 328 browser pass / 3 skipped / 0 failed؛ هنوز منتشر نشده |
| PR #378 | MERGED Commit `421653e`; guard مخرب Migration reset در CI محدود شد |
| CI روی main | Quality/Security روی merge SHA #395 (`5ea1fea0`) موفق؛ Release/Pages روی SHA انتشار #392 (`a23618d`) موفق؛ این دو شاهد جدا نگه داشته شوند |
| PR #374 | superseded → #380 → #381 merged در 552816015e3fb76dc7420f92247cacebb2fd0460 |
| PR #376 | superseded → #382 → #393 Draft/HOLD؛ head مشاهده‌شده `a5649f361870e873138b96c03389fafd3f775b43`؛ Security موفق، Quality ناموفق (۱۱/۱۲ rollback)؛ توسعهٔ مالی در اولویت بعد از رفع P0 ورود |
| PR #377 | superseded توسط #379؛ بسته شده |
| PR #373 | بسته، merge نشده؛ قبل از هر بازگشایی با #392 تطبیق داده شود |
| PR #370 | Draft/WIP؛ Quality قبلی قرمز؛ نامزد ادغام نیست تا اصلاح و گیت جدید |
| PR #352 / #291 | Draft و وابسته به پذیرش/وابستگی‌های قبلی؛ ادغام خودکار ممنوع |
| Supabase Production | read-only: ۸۳ migration، آخرین `20261212120733`؛ FK عمومی NOT VALID=۰؛ ۲۰/۲۰ جدول public دارای RLS؛ anon/authenticated حق CREATE در public ندارند؛ public SECURITY DEFINER قابل اجرا برای anon/PUBLIC=۰؛ ۲۱ هشدار authenticated برای review/guard باقی؛ leaked-password protection غیرفعال، بدون تغییر تنظیمات |
| Migration drift | main: ۱۳۳ فایل/۱۳۲ نسخه متمایز، ۷۵ نسخهٔ مخزن خارج از tracker Production، ۲۶ نسخهٔ Production بدون فایل متناظر و timestamp تکراری `20261207000000`. PR #393: ۱۴۱ فایل/۱۴۱ نسخه متمایز، ۸۴ نسخهٔ candidate خارج از tracker Production؛ این اختلاف‌ها مجوز apply نیستند |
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

**P0 — 2026-12-31:** اولویت، بازیابی ورود در وب Factor-easy است. بازخوانی Cloudflare نشان می‌دهد رکوردهای apex و www اکنون Proxy فعال دارند (گزارش DNS-only قبلی منسوخ است). در Chrome سرد روی آرام، صفحه قبل از رسیدن درخواست bootstrap با `ERR_NAME_NOT_RESOLVED` متوقف شد؛ PowerShell Resolve-DnsName همان دامنه و GitHub را resolve می‌کند. مسیر resolver/browser باید فقط خواندنی بررسی شود. هیچ تغییر Production/DNS/DB/Auth انجام نشود.


| مورد | وضعیت | شرط بسته‌شدن |
|---|---|---|
| Phase 1 — Voucher RPC Security | 🔴 فعال و BLOCKED؛ کار باید ادامه یابد | بستن blockerهای گزارش ایجنت: CLI/tracker و duplicate version، rollback واقعی Migration، PostgREST/JWT با snapshot/cleanup، Browser، security caller/tenant/search_path، concurrency و بازبینی مستقل |
| Phase 2 | 🟡 در صف وابسته؛ لغو نشده | پس از پذیرش رسمی Phase 1؛ کارهای مستقل و امن در این فاصله متوقف نمی‌شوند |
| Migration روی Supabase Production | 🔴 ممنوع تا مجوز جداگانه | تطبیق SQL و tracker، حل duplicate بدون rewrite تاریخچه، rollback و disposable evidence، preflight و مجوز صریح همان پروژه/پنجره |
| پذیرش نهایی حسابداری/چندکاربره | 🔴 باز | تطبیق دفتر با اسناد منبع و آزمون چندشرکتی/چندکاربره روی Supabase آزمایشی |
| پذیرش ورود روی دستگاه مالک (R16) | 🔴 باز و مستقل | ورود واقعی مالک، شرکت درست و اولین نمای کاری قابل‌استفاده |

### ۲.۲ اولین کار قابل‌اجرا همین حالا

**P0 — PR #399 (R16 / Issue #106).** اصلاح ریشه‌ای انتظار بی‌مهلت `serviceWorker.ready` در شاخهٔ مستقل ثبت شد: deadline بیست‌ثانیه‌ای و fallback به `/recovery.html` با حفظ callback query/hash. Quality `53019495358` و Security `53019495400` روی head دقیق موفق‌اند؛ 328/331 مرورگر PASS و 3 مورد SKIP. Aram آنلاین است، اما Chrome در دو تلاش `ERR_NAME_NOT_RESOLVED` داد و candidate bootstrap اصلاً درخواست نشد؛ پذیرش واقعی همچنان باز است. PR در Draft می‌ماند؛ هیچ deploy یا تغییر DNS/Cloudflare عملیاتی انجام نشود.

**به‌روزرسانی ۲۰۲۷-۰۱-۰۱:** گزارش نهایی Chrome بازیابی شد: candidate bootstrap در 4.302s، رویداد SW در 4.323s، reset دو مسیر login-connectivity و recovery در 519.67s؛ ورود انجام نشد. پاسخ کوتاه HTTP 200 قطعه قبلاً خارج از retry بررسی می‌شد؛ اکنون داخل retry با 3 مهلت محدود 6/10/12s بررسی می‌شود. تست VM و آزمون مرورگر با پاسخ کوتاه عمدی اضافه شد؛ CI و پذیرش head جدید هنوز بازند.

**Phase 1 — PR #393، Draft/HOLD.** آخرین Quality روی head دقیق a5649f361 ناموفق است؛ ۱۱/۱۲ rollback موفق. Security موفق. ممیزی مستقل و rollback باقی‌مانده پس از رفع اختلال ورود ادامه یابد.

### ۲.۳ صف بعدی

| # | کار | وضعیت |
|---|---|---|
| ۱ | PR #399: fallback محدود برای Service Worker و گیت‌های CI | کد و CI موفق؛ Draft؛ پذیرش شبکه/Chrome مالک باز |
| ۲ | پذیرش واقعی Chrome/ورود مجاز و شرکت صحیح روی شبکه مالک | باز؛ candidate در 4.302s اجرا شد؛ recovery/login-connectivity با ERR_CONNECTION_RESET شکست خورد؛ اصلاح retry در head جدید نیازمند CI و پذیرش |
| ۳ | #393: rollback، SQL/RPC/ACL/caller/tenant/search_path، legacy/replay | HOLD؛ پس از رفع P0 |
| ۴ | Migration drift و preflight خواندنی Production | بدون apply |
| ۵ | triage PR/Issue و Phase 2–5 | بعد از پذیرش گیت‌ها |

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
