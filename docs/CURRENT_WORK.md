# کار جاری — تنها مرجع زنده

> این فایل **تنها** مرجع «کار جاری» است. صف اجرایی فقط در بخش ۲ نگهداری می‌شود؛
> سندهای دیگر تاریخچه و شواهد هستند (R14).

**آخرین بازخوانی:** ۲۰۲۶-۱۲-۱۶ · GitHub و Supabase به‌صورت read-only بازخوانی شدند؛ هیچ Production write انجام نشد.

---

## ۱. وضعیت مبنا (بازخوانی‌شده، نه نقل‌شده)

| مورد | مقدار واقعی |
|---|---|
| `main` | `f69f8bd706977258cf2d922c4248566b240587ed` |
| Quality / Security روی main | موفق؛ runs `49441944591` / `49441944558` |
| Release gate / Deploy | Gate `49443333087` با artifact همان SHA و Pages `49443382575` موفق؛ build stamp عمومی هنوز مستقل تطبیق نشده |
| PR #374 | باز، mergeable؛ head `0d689745c62a0df962658658148cc5fd38d30b3c`؛ Quality `49726157111` هر ۶ Job موفق؛ Security `49726157243` موفق (Dependency Review مشروط skipped) |
| PR #377 | باز، mergeable؛ head پیش از این به‌روزرسانی `2a058dc02ae0e49bdfb286b45308ecc484acbd21`؛ Quality `49726228012` هر ۶ Job موفق؛ Security `49726227899` موفق |
| PR #378 | باز، mergeable؛ head جدید `2cfc6eff2138667f5e3be829355ec6b7201c9062`؛ head قبلی `6943e0e` Quality/Security موفق؛ CI head جدید در انتظار |
| PR #376 | باز، mergeable؛ head `fcf478f37f755abe45b2b466e77b5a724eba63fb`؛ CI قبلی موفق؛ به‌دلیل نبود RPC/Migration در Production برای فعال‌سازی عملیاتی مسدود |
| Supabase Production | بررسی read-only: ۸۳ ردیف Migration؛ آخرین `20261212120733_finora_working_books` |
| RPCهای مالی جدید در Production | یافت نشدند؛ فقط دو overload از `finora_sync_records` در فهرست هدفمند دیده شد |
| FKهای عمومی مرتبط با voucher | در probe هدفمند، موردی یافت نشد؛ FKهای NOT VALID گزارش ایجنت مربوط به DB محلی/candidate هستند، نه شاهد Production |
| تغییرات Production | صفر؛ فقط metadata و catalog با SELECT خوانده شد |
| گزارش نهایی ایجنت | Phase 1 (Voucher RPC Security) = BLOCKED؛ Phase 2 = متوقف؛ جزئیات در `docs/audits/2026-12-16/phase1-agent-final-report.md` |

## ۱. وضعیت مبنا (بازخوانی‌شده، نه نقل‌شده)

| مورد | مقدار واقعی |
|---|---|
| `main` | `f69f8bd706977258cf2d922c4248566b240587ed` — baseline بازخوانی‌شده پیش از این PR مستنداتی |
| Quality / Security روی main | هر دو موفق؛ runs `49441944591` / `49441944558` |
| Release gate روی main | `49443333087` موفق؛ artifact `release-gate-f69f8bd706977258cf2d922c4248566b240587ed` |
| Deploy gated Pages | `49443382575` موفق؛ build stamp عمومی هنوز مستقل تأیید نشده |
| PR #375 | ادغام‌شده؛ صرفاً مستندات |
| PR #374 | باز؛ head جدید `0d689745c62a0df962658658148cc5fd38d30b3c`؛ CI دقیق جدید هنوز تأیید نشده؛ CI head قبلی موفق بود |
| PR #376 | باز؛ head `fcf478f37f755abe45b2b466e77b5a724eba63fb`; Quality `49436070085` شش Job موفق؛ Security `49436070079` شامل CodeQL و release safety موفق |
| PR #373 | باز؛ head `8adc15157a66f3e50616569975aaeda8634aee77`; base قدیمی؛ mergeable=false |
| PR #370 | Draft/WIP؛ head `40f592a34025681560b66d61b9c26fa11b0d6a48`; Quality قرمز؛ ادغام ممنوع |
| Supabase Production | آخرین بررسی read-only: `ACTIVE_HEALTHY`; Migration `20261212120733`; RPCهای چرخهٔ جدید در schema زنده یافت نشدند |
| Migration drift | ۷۵ نسخهٔ متمایز main در Production ثبت نشده؛ ۲۶ نسخهٔ Production در درخت فعلی main فایل متناظر ندارند؛ نسخهٔ `20261207000000` در دو فایل تکراری است |
| تغییرات Production در این نشست | صفر؛ بررسی زنده جدید انجام نشده است |

---

## ۲. دستور «ادامه» — تنها محل انتخاب اقدام بعدی است

**ترتیب اجرا:**

1. SHA و CI را از GitHub بازخوانی کن؛ هیچ نتیجه‌ای را از سند یا اجرای قبلی فرض نکن.
2. اولویت‌های مالک در ۲.۱ را رعایت کن.
3. سپس اولین اقدام قابل‌اجرا در ۲.۲ را انجام بده.
4. پس از هر بسته، همین فایل و سابقهٔ پروژه را با SHA و شواهد واقعی به‌روز کن.

### ۲.۱ اولویت مالک — مسدود، منتظر شواهد یا مجوز

| مورد | وضعیت | شرط دقیق بسته‌شدن |
|---|---|---|
| Phase 1 — Voucher RPC Security | 🔴 BLOCKED؛ گزارش نهایی ایجنت پذیرش را رد کرده است | بستن همهٔ blockerهای بخش D گزارش؛ provenance و تکرار مستقل، CLI/tracker، rollback واقعی Migration، PostgREST/JWT، Browser، بازبینی امنیتی و concurrency |
| Phase 2 | ⛔ متوقف؛ شروع نشود | فقط پس از پذیرش رسمی Phase 1 و ثبت شواهد کامل |
| اعمال Migration روی Supabase Production | 🔴 مسدود؛ بدون مجوز صریح و تا رفع drift | تطبیق نسخه/محتوا، رفع timestamp تکراری بدون بازنویسی تاریخچه، ترتیب و rollback، آزمون disposable و مجوز جداگانهٔ همان پنجره |
| پذیرش نهایی حسابداری و چندکاربره | 🔴 باز | تطبیق دفتر با اسناد منبع، گردش چندشرکتی و آزمون چندکاربره با Supabase آزمایشی |
| پذیرش ورود روی دستگاه مالک (R16) | 🔴 باز و مستقل | ورود واقعی مالک، شرکت درست و اولین نمای کاری قابل‌استفاده |

### ۲.۲ اولین کار قابل‌اجرا همین حالا

**اولویت اول — بازیابی بستهٔ واقعی ایجنت و بستن blockerهای Phase 1؛ Phase 2 متوقف می‌ماند.**

- گزارش پیوست، worktree با HEAD برابر `f69f8bd706977258cf2d922c4248566b240587ed` و branch `work/phase1-voucher-rpc-security-20261206` را ثبت می‌کند؛ ۱۸ tracked و ۱۸ untracked، staged صفر. Patch tracked برابر 380,006 bytes با SHA-256 `e86af3414721d17677a8b08eb9715d22d0ccee2c322686fcfc2c4e290dea93bc` است.
- گزارش می‌گوید patch و artifactهای خام در مسیر محلی evidence package هستند و هیچ commit/push/PR/merge/deploy انجام نشده. دستگاه Remote Desktop مرتبط در زمان بازبینی آفلاین بود؛ بنابراین patch و raw logs هنوز در GitHub نیستند و مستقل بازیابی نشده‌اند. تا دریافت دقیق آن‌ها، هیچ‌یک از ۱۸+۱۸ فایل را حدس نزن یا از روی خلاصه بازسازی نکن.
- پس از بازیابی، ترتیب کار: (۱) اجرای Supabase CLI/tracker روی DB disposable با دو migration هم‌timestamp؛ (۲) rollback واقعی هر Migration روی clone؛ (۳) تکمیل FK validation؛ (۴) بازبینی و اصلاح caller-bound/search_path و organization scope توابع SECURITY DEFINER؛ (۵) مسیرهای legacy sync و atomicity مسیر چک؛ (۶) PostgREST/JWT با command/env/exit و snapshot قبل/بعد و cleanup؛ (۷) Browser و concurrency برای source create/edit/finalize، replay HTTP و stock؛ (۸) بازبینی مستقل و exact-head GitHub CI.
- اعداد 136/136 raw apply، 174 Node pass و concurrency allocator فقط شواهد محلی گزارش‌شده‌اند؛ آن‌ها را با tracker، HTTP، Browser یا Production evidence یکی ندان. تعارض ساعت ۹روزه در گزارش نیز پابرجاست.
- بررسی read-only Production در این نوبت نشان داد فقط دو overload از `finora_sync_records` در مجموعهٔ توابع هدفمند موجودند؛ RPCهای Phase 1 و توابع SECURITY DEFINER مورد بحث در Production یافت نشدند. پس ریسک‌های امنیتی گزارش مربوط به candidate/local code هستند، نه تابعی که اکنون در Production مشاهده شده است.
- هیچ `db push`، `migration repair`، DDL/DML، تغییر Auth/RLS/role/grant، تغییر تاریخچهٔ مالی یا Phase 2 مجاز/اجرا نشده است.

**کارهای مستقل با CI سبز — جدا از پذیرش Phase 1:**

- PR #374: head `0d689745c62a0df962658658148cc5fd38d30b3c`؛ Quality شش Job موفق و Security موفق. لاگ Quality شامل 317 تست Playwright و سه suite تکمیلی 15/9/5 PASS است؛ دو regression جدید چک دریافتی/پرداختی نیز در اجرا دیده می‌شوند. بازبینی diff انجام شده؛ پیش از ادغام، مرزهای چندشرکتی و منطق چک یک بار دیگر با قرارداد حسابداری سنجیده شود.
- PR #378: hardening ابزار destructive Migration reset؛ head فعلی `2cfc6eff2138667f5e3be829355ec6b7201c9062`؛ guard اکنون علاوه بر target دقیق، `GITHUB_ACTIONS=true` و `CI=true` می‌خواهد. CI روی head قبلی `6943e0e` سبز بود؛ head جدید هنوز باید exact-head CI را بگذراند.
- PR #377: این PR مستنداتی است و این گزارش را در اسناد canonical ثبت می‌کند؛ پس از ویرایش، exact-head CI باید دوباره سبز شود.
- PR #376: گردش سه‌مرحله‌ای server-authoritative؛ هرچند CI قبلی سبز است، تا نصب/آزمون Migration در محیط disposable، بازبینی مستقل و مجوزهای لازم برای Production نباید فعال شود.

### ۲.۳ صف بعدی

| # | کار | وضعیت |
|---|---|---|
| ۱ | بازیابی worktree و evidence package ایجنت Phase 1 | مسدود به آفلاین بودن دستگاه میزبان؛ لازم برای تطبیق ۱۸ tracked و ۱۸ untracked و raw logs |
| ۲ | Supabase CLI/tracker و duplicate migration version | نیازمند DB disposable و ثبت رفتار CLI؛ هیچ repair در Production |
| ۳ | rollback و FK validation | نیازمند clone disposable و شواهد داده |
| ۴ | SECURITY DEFINER، legacy sync و cheque atomicity | باز؛ بازبینی امنیتی/مالی مستقل الزامی |
| ۵ | PostgREST/JWT، Browser و concurrency | باز؛ snapshot و cleanup کامل لازم |
| ۶ | ادغام PR #374 و #378 | فقط پس از بازبینی نهایی و CI روی آخرین head |
| ۷ | Phase 2 و پذیرش نهایی V1 | متوقف تا پذیرش Phase 1 |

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
