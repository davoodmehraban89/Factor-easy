# کار جاری — تنها مرجع زنده

> این فایل تنها مرجع صف اجرا و اولین اقدام است. تاریخچهٔ اسناد دیگر صف اجرایی نیست.

**آخرین بازخوانی:** ۲۰۲۷-۰۱-۰۱ · `main`=`36ecbe9780a3f1b9d9e3348b39dcc31970465b1c`؛ PR #399 branch head=`fbe887540d5a4ea8059c73e7f4a93343b72514bd`، code head آزمون‌شده=`eeaf304f7d80a0a9cc5f86843fd3af12357616d1` (Draft/Open؛ تغییرات بعدی مستنداتی‌اند). Quality/Security روی code head موفق؛ docs-follow-up Quality `53187846361` و Security `53187846360` نیز SUCCESS؛ Real DOM 335 PASS/3 SKIP؛ F02 و About PASS. Aram در 23:36 فرمان PowerShell و `git fetch` را موفق اجرا کرد؛ worktree جدا آخرین fetch را تا `fbe8875` دریافت کرد و هش فایل تست محلی با blob remote برابر بود. همگام‌سازی checkout نهایی به‌علت قطع پاسخ Remote Desktop تأیید نشد؛ Chrome هنوز دوباره آزمون نشده است. R16 همچنان NOT VERIFIED.

**AS-05 — مرجع زنده و کوتاه:** SHA ثبت‌شده باید commit واقعی و جد main باشد و حداکثر ۲ commit عقب بماند. پس از هر ادغام، SHA زنده را بازخوانی و همین سند را با یک commit مستنداتی مستقل به‌روز کن؛ آستانهٔ ۲ commit و هیچ گیت Quality/Security/Release/مالی را افزایش یا تضعیف نکن.

---

## ۱. وضعیت مبنا (بازخوانی‌شده)

| مورد | وضعیت واقعی |
|---|---|
| `main` | `36ecbe9780a3f1b9d9e3348b39dcc31970465b1c` — #396/#398 merged؛ Quality/Security روی این baseline موفق |
| PR #392 | ادغام و انتشار موفق؛ Aram stamp bbb5a5e5ac70، HTML/core HTTP 200 و Range 206؛ cold Chrome و ورود واقعی هنوز باز |
| PR #395 | MERGED در `5ea1fea0`; CodeQL Action V4 و quality guard V4؛ Quality 51995300325 و Security 51995300285 روی exact PR head موفق |
| PR #399 | Draft/open/mergeable؛ code head `eeaf304f7d80a0a9cc5f86843fd3af12357616d1`؛ Quality `53184424716` و Security `53184424535` SUCCESS؛ Real DOM 335 PASS/3 SKIP؛ شامل claim نسخه‌محور، retry قطعات/manifest و fix already-controlled recovery؛ منتشر نشده؛ پذیرش مالک باز |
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

**P0 — 2027-01-01:** اصلاح کد PR #399 روی code head `eeaf304` شامل handshake نسخه‌محور، retry قطعات و fix صفحهٔ بازیابیِ ازقبل‌کنترل‌شده است؛ Quality `53184424716` و Security `53184424535` روی همین code head موفق‌اند. روی Aram، HTTP/1.1 دریافت root را در 58,206 بایت و `core.js` را در 61,573/307,509 بایت پس از 10s قطع کرد؛ فایل‌های کوچک کامل شدند. Manifest عمومی 1,646 بایتی و ۱۲ chunk برای چهار فایل با اندازهٔ دقیق و SHA-256 معتبر دریافت/بازسازی شدند. Chrome در حالت عادی و direct/no-HTTP2 نتوانست `example.com` و `github.com/robots.txt` را نیز در ۸ ثانیه باز کند؛ درخواست `factoreasy.ir/recovery.html` در حالت direct با `ERR_NAME_NOT_RESOLVED` شکست خورد. Proxy read-only: WinHTTP روی Direct access، `ProxyEnable=0`، مقدار ذخیره‌شدهٔ `ProxyServer=127.0.0.1:10809` غیرفعال و هیچ Chrome policy override پیدا نشد؛ بررسی listener محلی به‌علت timeout ابزار کامل نشد. Desktop Commander دستگاه را Online نشان می‌دهد اما فرمان‌های جدید Remote timeout می‌شوند. worktree جدا روی `9568b3d` بود و fetch جدید به‌علت DNS گیت‌هاب شکست خورد؛ checkout اصلی `c327257` دست‌نخورده است. ورود مالک NOT VERIFIED؛ هیچ تنظیم عملیاتی تغییر نکرد.


| مورد | وضعیت | شرط بسته‌شدن |
|---|---|---|
| Phase 1 — Voucher RPC Security | 🔴 فعال و BLOCKED؛ کار باید ادامه یابد | بستن blockerهای گزارش ایجنت: CLI/tracker و duplicate version، rollback واقعی Migration، PostgREST/JWT با snapshot/cleanup، Browser، security caller/tenant/search_path، concurrency و بازبینی مستقل |
| Phase 2 | 🟡 در صف وابسته؛ لغو نشده | پس از پذیرش رسمی Phase 1؛ کارهای مستقل و امن در این فاصله متوقف نمی‌شوند |
| Migration روی Supabase Production | 🔴 ممنوع تا مجوز جداگانه | تطبیق SQL و tracker، حل duplicate بدون rewrite تاریخچه، rollback و disposable evidence، preflight و مجوز صریح همان پروژه/پنجره |
| پذیرش نهایی حسابداری/چندکاربره | 🔴 باز | تطبیق دفتر با اسناد منبع و آزمون چندشرکتی/چندکاربره روی Supabase آزمایشی |
| پذیرش ورود روی دستگاه مالک (R16) | 🔴 باز و مستقل | ورود واقعی مالک، شرکت درست و اولین نمای کاری قابل‌استفاده |

### ۲.۲ اولین کار قابل‌اجرا همین حالا

**P0 — PR #399 (R16 / Issue #106).** code head تأییدشده `eeaf304f7d80a0a9cc5f86843fd3af12357616d1` شامل handshake نسخه‌محور، retry/اعتبارسنجی manifest و قطعات، حفظ callback و fix already-controlled recovery است. Quality `53184424716` و Security `53184424535` هر دو SUCCESS؛ docs-follow-up Quality `53186361343`/`53187846361` و Security `53186361358`/`53187846360` نیز SUCCESS؛ Real DOM 335 PASS/3 SKIP و F02/About PASS. در Aram فرمان PowerShell و `git fetch` موفق شدند و شاخهٔ remote تا `fbe8875` دریافت شد؛ هش فایل تست محلی با blob همان فایل در remote برابر است. تلاش برای restore/checkout و بازخوانی status به‌علت قطع پاسخ Remote Desktop قابل تأیید نشد؛ آخرین checkout تأییدشده `9568b3d` بود و Chrome هنوز retest نشده. PR در Draft می‌ماند؛ هیچ deploy یا تغییر عملیاتی انجام نشود.

**Phase 1 — PR #393، Draft/HOLD.** آخرین Quality روی head دقیق a5649f361 ناموفق است؛ ۱۱/۱۲ rollback موفق. Security موفق. ممیزی مستقل و rollback باقی‌مانده پس از رفع اختلال ورود ادامه یابد.

### ۲.۳ صف بعدی

| # | کار | وضعیت |
|---|---|---|
| ۱ | PR #399: claim نسخه‌محور، retry manifest/قطعات، fix recovery already-controlled، حفظ callback | code head `eeaf304`؛ Quality/Security exact-head موفق؛ Real DOM 335 PASS/3 SKIP؛ F02/About PASS؛ Draft؛ منتشر نشده؛ پذیرش مالک باز |
| ۲ | همگام‌سازی worktree، retest Chrome و پذیرش واقعی مالک | `git fetch` روی Aram موفق و remote head=`fbe8875`؛ هش تست محلی با blob remote برابر؛ restore/checkout نهایی به‌علت قطع Remote Desktop تأیید نشد؛ Chrome هنوز retest نشده؛ checkout اصلی `c327257` دست‌نخورده؛ ورود مالک باز |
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

- محدودیت توکن محلی Aram در اجرای CLI با دسترسی GitHub Connector یکسان نیست: در این نوبت connector توانست شاخهٔ feature را به‌روزرسانی کند، متن PR را تغییر دهد و گزارش آزمون را comment کند. همهٔ تغییرات روی feature branch مانده‌اند؛ merge و deploy انجام نشده است.
- `js/products.js` در دامنهٔ هش شناسهٔ ساخت نیست ⇒ تغییر آن شناسه را عوض نمی‌کند.
- Playwright پس از هر ویرایش `js/` نیاز به `node scripts/build-pages.mjs` دارد.

## ۶. آنچه «نامعلوم» است و نباید ادعا شود

- هزینه/توکن/تعداد واقعی فراخوانی ایجنت‌ها: **لاگ ندارد ⇒ نامعلوم** (R15).
- Production E2E، هم‌زمانی واقعی کاربران، بازیابی پشتیبان: **تأیید نشده**.
- وضعیت لحظه‌ای Supabase عملیاتی: بدون preflight ادعا نمی‌شود (R17).

### 2027-01-01 — Latest P0 checkpoint (Aram isolated worktree)
- Current PR head `1b8d606c97e452b624fbf3d5adec7b7103ac6c8e`; code head tested `c35003f9c650e352f47412e28b92036995a6b091`. Aram fetched the branch successfully. Original checkout `c327257` remained clean and untouched; a detached acceptance worktree was created.
- `node scripts/build-pages.mjs`: PASS (132 static assets, 280 runtime inline handlers externalized, 70-path range manifest).
- Local Chromium / Playwright 1.55.0: recovery suite **15/15 PASS**; generated Pages Login acceptance + F02 access control + About support **28/28 PASS**. Tests use synthetic QA sessions; no production credentials were entered.
- Exact code-head GitHub Quality [53169360706](https://github.com/davoodmehraban89/Factor-easy/actions/runs/53169360706) and Security [53169360677](https://github.com/davoodmehraban89/Factor-easy/actions/runs/53169360677) PASS. Local and CI tests do not establish owner-authenticated production sign-in.
- A separate read-only live-site browser probe was started but did not return a result; no production diagnosis is claimed. PR #399 remains Draft; Issue #106 remains OPEN / NOT VERIFIED pending a successful live-device diagnostic and authorized owner acceptance. No production settings changed.
