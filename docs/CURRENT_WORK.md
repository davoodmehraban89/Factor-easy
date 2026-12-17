# کار جاری — تنها مرجع زنده

> این فایل تنها مرجع صف اجرا و اولین اقدام است. تاریخچهٔ اسناد دیگر صف اجرایی نیست.

**آخرین بازخوانی:** ۲۰۲۶-۱۲-۱۶ · GitHub زنده بازخوانی شد؛ Supabase Production فقط read-only؛ هیچ Production write انجام نشد.

---

## ۱. وضعیت مبنا (بازخوانی‌شده در ۲۰۲۶-۱۲-۱۷)

| مورد | وضعیت واقعی |
|---|---|
| `main` | `552816015e3fb76dc7420f92247cacebb2fd0460` |
| Main Quality | run `49864651346` — SUCCESS |
| Main Security | run `49864651244` — SUCCESS |
| Release gate | run `49866247434` روی همان SHA — SUCCESS |
| Deploy gated Pages | run `49866316433` روی همان SHA — SUCCESS |
| Public build stamp | `763dd5f26471`؛ با stamp خروجی CI روی main منطبق |
| PR #382 | Draft/HOLD/DO NOT MERGE؛ head `8053f7f546b666587cad1f539a62e22037b09615`؛ Quality/Security موفق؛ ۳۲۳ آزمون مرورگر passed و ۳ skipped |
| PR #373 | head `8adc15157a66f3e50616569975aaeda8634aee77`؛ ۵ commit عقب و ۲۹ commit جلو نسبت به main؛ Quality قرمز: ۳۱۶ passed / ۲ failed / ۳ skipped |
| شاخهٔ اصلاح ورود | `fix/login-app-assets-timeout-20261217`؛ از SHA دقیق main ساخته شده؛ هنوز کد تغییر نکرده |
| Supabase Production | فقط read-only؛ ۸۳ migration؛ آخرین `20261212120733_finora_working_books` |
| جداول موردنیاز ورود | `profiles`, `organization_members`, `organizations`, `member_module_permissions`, `licenses`, `organization_roles`, `organization_role_permissions`, `organization_member_roles`, `records` همگی موجودند |
| RPC همگام‌سازی | `finora_sync_records` با دو overload موجود؛ مجوز EXECUTE برای authenticated برقرار؛ RPCهای جدید voucher در Production نیستند |
| Migration drift | ۱۳۳ فایل / ۱۳۲ نسخهٔ یکتا؛ ۷۵ نسخهٔ یکتای مخزن در Production نیست؛ ۲۶ نسخهٔ Production فایل دقیق ندارد؛ `20261207000000` تکراری |
| Production writes | صفر؛ هیچ DDL/DML، db push/repair، تغییر Auth/RLS/role/grant یا دادهٔ مالی انجام نشده |
| پذیرش واقعی ورود (R16) | NOT VERIFIED؛ گزارش دقیق ورود مالک هنوز دریافت نشده |

### شواهد انتشار روی main

- Quality و Security روی SHA دقیق main موفق‌اند.
- Release gate و Deploy gated Pages نیز روی همان SHA موفق‌اند.
- Build stamp سایت عمومی و خروجی CI هر دو `763dd5f26471` هستند؛ Deploy مجدد بدون شاهد شکست لازم نیست.
- این تطبیق، ورود واقعی مالک یا کارکرد شبکه/دستگاه او را ثابت نمی‌کند.

---

## ۲. دستور «ادامه» — تنها صف اجرایی

**قاعده:** بعد از هر checkpoint، SHA، PRها و CI را دوباره از GitHub بخوان؛ نخستین کار قابل اجرا را از همین صف بردار. سبز بودن CI به‌تنهایی پذیرش نیست.

### ۲.۱ مرزهای توقف و تصمیم‌های مالک

| مورد | وضعیت | شرط |
|---|---|---|
| Supabase Production | فقط read-only | هر DDL/DML، db push/repair، Auth/RLS/role/grant یا دادهٔ مالی نیازمند مجوز جداگانهٔ کتبی برای همان پروژه و پنجره، همراه backup است |
| PR #382 | HOLD / DO NOT MERGE OR DEPLOY | بستن blockerهای Phase 1 و مجوز جداگانهٔ rollout backend |
| Migration candidate | فقط branch/disposable | ترتیب دقیق، duplicate handling، CLI/tracker، rollback واقعی روی clone، PostgREST/JWT و preflight |
| ورود واقعی مالک | NOT VERIFIED | گزارش ورود دقیق و سپس تأیید مالک روی دستگاه خودش با شرکت صحیح |
| تصمیم‌های مالی باز | مالک تصمیم می‌گیرد | حسابداری ظهرنویسی چک؛ تاریخ رسمی سند؛ هر مهلت ارفاقی |

### ۲.۲ اولین کار قابل‌اجرا همین حالا

**P0 — ورود: بازسازی #373 روی main فعلی و بستن دو شکست واقعی CI.**

1. گزارش دقیق «گزارش ورود» از مالک لازم است: Build stamp، Error Code و Stage؛ هیچ رمز یا توکنی درخواست/ثبت نشود. تا دریافت آن، عیب‌یابی کد و CI ادامه می‌یابد اما R16 بسته نمی‌شود.
2. فرضیهٔ stale Pages را تکرار نکن: stamp عمومی `763dd5f26471` با main CI منطبق است و Release gate/Deploy همان SHA موفق‌اند. از Deploy بی‌دلیل یا rerun همان run خودداری کن.
3. تغییرات #373 را روی شاخهٔ تازهٔ مبتنی بر main بازسازی کن؛ force-push یا بازنویسی تاریخچهٔ PR قدیمی ممنوع. شکست اول: تست retry در ۳۰ ثانیه timeout می‌شود؛ بودجهٔ تست باید با deadline واقعی مرحله هم‌خوان باشد، ولی زمان موفقیت زیر deadline محصول assert شود.
4. شکست دوم: `posting-error-messages.spec.js` پیش از آماده‌شدن asset deferred تابع `finoraPostingErrorMessage` را می‌خواند. آزمون باید صریحاً منتظر آماده‌شدن bundle و سپس قرارداد پیام‌ها را assert کند؛ تست را حذف/skip یا assertion را تضعیف نکن.
5. preload بستهٔ `finora-extension-bundle.js` که در main وجود دارد حفظ شود. بارگذاری/اجرای assetها باید dependency-order را نگه دارد؛ دانلود preload می‌تواند زودتر شروع شود ولی اجرا فقط یک بار انجام شود.
6. تست منفی اضافه کن که پاسخ دیررس تلاش اول و پاسخ تلاش retry هر دو برسند؛ هر یک از سه bundle صفحه، bundle افزونه و dispatcher حداکثر/دقیقاً یک بار اجرا شوند و هیچ `pageerror` رخ ندهد.
7. cold-cache با cache غیرفعال و throttling (RTT=400ms، throughput ثبت‌شده) اندازه‌گیری شود؛ زمان کل آماده‌شدن assetها روی build main و نامزد با شرایط یکسان مقایسه شود. افت ناشی از حذف preload یا سریالی‌سازی بی‌دلیل پذیرفته نیست.
8. پس از اصلاح، Quality/Security را روی exact head اجرا و log شکست‌ها را بخوان؛ ادغام فقط با exact-head green CI، قواعد مخزن و پس از پذیرش مالک. ورود واقعی مالک تا تأیید خودش NOT VERIFIED می‌ماند.

**P1 — Phase 1 و PR #382، بدون لمس Production.**

- #382 باز و Draft می‌ماند؛ کلاینت آن RPCهایی را صدا می‌زند که در Production نیستند. هیچ merge/deploy انجام نشود.
- inventory دقیق نسخه‌های Migration را مرتب کن: ۱۳۳ فایل، ۱۳۲ نسخهٔ یکتا، duplicate `20261207000000`، ۷۵ نسخهٔ مخزنِ غایب در Production و ۲۶ نسخهٔ Production بدون فایل دقیق. یک فهرست واحد مرتب با rollback و preflight بساز؛ تاریخچه را حدس نزن یا repair نکن.
- Supabase CLI/tracker را روی DB disposable با duplicate handling بررسی کن؛ rollback هر Migration روی clone؛ PostgREST/JWT با command/env/exit و snapshot پیش/پس؛ Browser؛ source-workflow concurrency و HTTP replay؛ security review برای SECURITY DEFINER، caller/tenant/search_path، owner scope و FKها.
- Production فقط read-only بماند. raw apply روی DB خالی جای tracker، rollback، PostgREST یا Production را نمی‌گیرد.

**P2 — پس از پذیرش Phase 1: Phase 2 تا 5.**

- طبق `docs/FINORA_FIVE_PHASE_EXECUTION_PLAYBOOK_FA.md`: چرخهٔ مالی و فروش؛ یکپارچگی خرید/چک/انبار/گزارش؛ ورود و UX؛ پذیرش نهایی و انتشار. کار مستقل و امن در این فاصله متوقف نمی‌شود.

**P3 — triage همهٔ PRهای باز.**

- همهٔ PRهای باز را با شاهد به یکی از وضعیت‌های MERGE-READY، NEEDS-REBASE، DEPENDS-ON-MIGRATION، DRAFT-DO-NOT-MERGE یا SUPERSEDED طبقه‌بندی کن.
- ادغام انبوه ممنوع. PR superseded فقط پس از ایجاد/تأیید جایگزین و ثبت لینک بسته شود.

**P4 — چک‌لیست مالک برای پذیرش مالی.**

- backup و ترتیب migration/preflight؛ تست چک با ماندهٔ ۵۰۰، چک ۱۰۰ و ماندهٔ ۴۰۰ در حالت با پیش‌نویس؛ ماندهٔ ۵۰۰ قطعی؛ پس از قطعی‌سازی ۴۰۰؛ نمایش گردش سه‌نفرهٔ draft → review → final.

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
