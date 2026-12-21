# کار جاری — تنها مرجع زنده

> صف واحد اجرا؛ تاریخچه در ادامه حفظ شده است.

**آخرین بازخوانی:** ۲۰۲۶-۱۲-۲۱

## ۰. مأموریت فعال موج صفر — آخرین HEAD #382

- درخواست مالک در ۲۰۲۶-۱۲-۲۱: بررسی و ادامهٔ ERP فینورا از PR #382؛ گزارش فارسی؛ برای کارهای عادی تأیید مجدد گرفته نشود.
- HEAD زنده هنگام بازخوانی: `a8d5ead55eed66f50ea7acf24ead8f8a99751c81` روی `fix/voucher-workflow-server-authoritative-main-20261216`؛ PR #382 باز و Draft/HOLD؛ base/main `552816015e3fb76dc7420f92247cacebb2fd0460`.
- Quality run `50775819920` شکست در سه Job و Security run `50775819943` موفق (Dependency Review به‌علت شرط اجرا Skip)؛ ریشهٔ سه شکست در §۲.۲ ثبت شده است.
- هیچ merge، deploy یا Production write انجام نشده است. دستگاه Desktop Commander «Aram» آفلاین است؛ آزمون PostgreSQL/PostgREST واقعی باید از GitHub Actions دورریختنی بیاید.

## ۱. وضعیت مبنا

| مورد | وضعیت واقعی |
|---|---|
| `main` | `552816015e3fb76dc7420f92247cacebb2fd0460` |
| #369 و #381 | ادغام‌شده |
| #382 | باز، Draft/HOLD؛ HEAD `a8d5ead55eed66f50ea7acf24ead8f8a99751c81` |
| #370 | باز، Draft؛ head `40f592a34025681560b66d61b9c26fa11b0d6a48`؛ merge wholesale ممنوع |
| #383 | باز، غیر Draft؛ head `26d58ddd9de625e3dfcfad732914635caca8cdbb`؛ فقط پس از تطبیق مستندات با نتیجه واقعی #382 |
| Pages | برای این candidate اجرا/تأیید نشده؛ انتشار تا عبور گیت‌ها و بازبینی مستقل ممنوع |

آخرین snapshot ثبت‌شدهٔ Supabase Production: فقط‌خواندنی، ۸۳ migration تا `20261212120733`. در این ادامه Production دوباره‌خوانی یا تغییر داده نشد؛ این عدد را وضعیت تازهٔ امروز تلقی نکن.

## ۲. دستور «ادامه» — تنها صف اجرایی

### ۲.۱ اولویت مالک و مرزهای توقف

فقط موج صفر؛ موج‌های ۱ تا ۱۰ و ماژول‌های فریزشده خارج از دامنه. ادغام پس از تمام گیت‌های پذیرش مجاز؛ Production فقط خواندنی. تصمیم حسابداری داده واقعی جداگانه متوقف شود؛ کار مستقل ادامه یابد.

### ۲.۲ وضعیت اجرایی جاری — ۲۰۲۶-۱۲-۲۱ (جایگزین صف‌های قبلی)

- HEAD بررسی‌شده: `a8d5ead55eed66f50ea7acf24ead8f8a99751c81`؛ #382 باز و Draft/HOLD؛ base/main `552816015e3fb76dc7420f92247cacebb2fd0460`. Quality `50775819920` شکست و Security `50775819943` موفق است؛ هیچ PASS کلی ثبت نشده.
- `sale-ledger-stock-integrity`: گام فروش/دفتر/انبار موفق؛ گام «Verify voucher source gate and private helper over real PostgREST/JWT» شکست. نخستین شکست واقعی در بازگشایی چک: RPC `finora_voucher_return_to_draft` پاسخ 400 با پیام `source record linked to posted/reversed accounting history is immutable` داد. علت ریشه‌ای: `finora_reset_linked_source` برای چک `accountingPostedAt` را حذف می‌کند، اما allowlist تابع `finora_guard_posted_source_records` آن را از مقایسهٔ immutable مستثنا نکرده است. گارد اختصاصی چک از حالت محدود `reopen` عبور می‌کند؛ نقص در گارد عمومی منبع است. اصلاح فقط با migration افزایشی + rollback، نه ویرایش تاریخچهٔ migration.
- `migration-apply-database`: هر ۱۳۸ migration و tracker CLI با نسبت ۱۳۸/۱۳۸ موفق؛ توالی LIFO، concurrency دو اتصال و آزمون سه نقش سال مالی نیز موفق. شکست rollback مالی ناشی از نشت fixture است: `scripts/voucher-reopen-concurrency.spec.mjs` کاربر/سازمان/permission با قابلیت‌های `review/finalize` را commit می‌کند، اما `finally` فقط trigger و function آزمایشی را حذف می‌کند. در نتیجه rollback نمی‌تواند CHECK قبلی را بدون آن مقادیر بازگرداند. CHECK تضعیف یا دادهٔ محصولی حذف نمی‌شود؛ fixture باید کامل پاک شود.
- `static-quality`: فقط گیت «Agent start path» شکست؛ ۴۷۹۹ واژه در برابر سقف ۴۵۰۰. خلاصهٔ شروع باید فشرده شود، بدون حذف R01–R19 یا تغییر تاریخچهٔ پروژه.
- Security: CodeQL و Release Safety موفق؛ Dependency Review به‌دلیل شرط اجرا Skip. دستگاه محلی آفلاین است؛ اجرای DB واقعی فقط در CI دورریختنی.
- §۲.۳ صف جاری: (۱) regression صریح برای نشت fixture اضافه و قرمز بودنش روی CI ثبت شود؛ (۲) cleanup کامل و assert صفر باقیمانده، سپس migration افزایشی allowlist با rollback و PostgREST/JWT؛ (۳) فشرده‌سازی نقطهٔ شروع و عبور گیت ۴۵۰۰ واژه؛ (۴) ادامهٔ UI→RPC→ledger، مرز کبیسه/منطقه زمانی و برخورد company/fiscal تکراری زیر مالک یکسان؛ (۵) بازبینی مستقل واقعی و تطبیق خط‌به‌خط #370 با نتیجهٔ نهایی #382؛ #383 پس از تطبیق. #382 تا تکمیل همهٔ گیت‌ها Draft/HOLD می‌ماند.
- Production فقط read-only؛ هیچ DDL/DML/Auth/RLS/role/grant، merge یا deploy انجام نشد. شمارش drift Production در این بسته بازخوانی نشده است.

### ۲.۲ سابقهٔ شروع موج صفر — ۲۰۲۶-۱۲-۲۱ (تاریخی؛ نه صف جاری)

- مبنا: `a0f8d2b84414981413b4c61bb2fc613c3f6e9163`؛ PR باز و Draft؛ main/base `552816015e3fb76dc7420f92247cacebb2fd0460`. Quality `50729775784` و Security `50729775755` در حال اجرا؛ هنوز نتیجهٔ این SHA قطعی نیست.
- شکست قدیمی `a01131f`: نخستین assertion مؤثر `FINORA_CHEQUE_TRANSITION_INVALID: registered → deposited` بود؛ fixture از alias `inbound` استفاده می‌کرد، در حالی‌که گراف انتقال برای `deposited` جهت canonical `received` می‌خواهد. پس آن شکست به‌تنهایی RLS را اثبات نمی‌کرد.
- بازتولید معتبر پس از اصلاح fixture، روی PostgreSQL دورریختنی با PostgREST و JWT نقش `authenticated`: درخواست `finora_cheque_transition(received → deposited)` به `new row violates row-level security policy for table finora_cheque_events` می‌رسد. جدول برای authenticated فقط SELECT دارد؛ تابع فعلی SECURITY INVOKER نمی‌تواند رویداد append-only درج کند. helper خصوصی همچنان از public schema پنهان است؛ آن را عمومی نکن و INSERT مستقیم به authenticated نده.
- آزمون `sale-ledger-stock-integrity` سه مانع را با برچسب `KNOWN_BLOCKER` گزارش می‌کند، ولی job را با FAIL=0 سبز می‌کند؛ این برای پذیرش کافی نیست: (۱) replay دادهٔ یکسان سند قطعی در RPC سه‌پارامتری sync به `FINORA_VOUCHER_BORN_POSTED` می‌رسد؛ (۲) تغییر مبلغ چک پیوندی از مسیر sync پذیرفته می‌شود؛ (۳) transition چک برای کاربر مجاز به RLS می‌خورد. این‌ها باید به PASS/FAIL واقعی تبدیل شوند.
- `voucher_reopen_sequence_real_pg.sql` اکنون روی زنجیرهٔ کامل مهاجرت‌ها اسناد ۱،۲،۳ را می‌سازد و مسیر رد بازگشایی ۲ و سپس بازگشایی ۳→۲ و شماره‌گذاری مجدد ۲ را می‌سنجد. fixture اخیر برای seed کردن رکوردها به نقش DB owner و claim مالک اصلاح شده؛ CI این SHA هنوز در حال اجراست. در کد فعلی `finora_voucher_return_to_draft` فقط finalNumber را حذف می‌کند؛ قفل/بررسی آخرین شماره و کاهش شمارنده در همان تراکنش دیده نمی‌شود، بنابراین LIFO هنوز پیاده‌سازی نشده است. آزمون دو اتصال مستقل و سازمان/شرکت/سال دوم نیز باید افزوده شود.
- `voucher_fiscal_workflow_real_pg.sql` سیاست سال مالی/مهلت و تفکیک تهیه‌کننده، بازبین و قطعی‌کننده را می‌سنجد؛ مسیر بازگشایی و قطعی‌سازی دوباره با حفظ issueDate و snapshot حسابرسی هنوز افزوده نشده است. `finora_voucher_transition` نسخهٔ نهایی fiscal guard فعلاً فقط manual/reversal را می‌پذیرد و cheque_event ثبت چک را برای قطعی‌سازی رد می‌کند؛ باید فقط با source link دقیق و کنترل سروری مجاز شود.
- آزمون فرم چک در Playwright fake-server است و به‌تنهایی مسیر PostgREST→گزارش را اثبات نمی‌کند. سناریوی ۵۰۰ بدهی/۱۰۰ چک پرداختنی باید هم در فرم/گزارش و هم با RPC واقعی، قبل/بعد قطعی‌سازی و replay بی‌اثر، سنجیده شود. دادهٔ مجیدلو در PR یا log قرار نگیرد؛ فقط نتیجهٔ تطبیق مجاز گزارش شود.
- مرز اجرا: هر migration جدید فقط روی همین PR و disposable CI، همراه rollback و آزمون PostgreSQL واقعی؛ Production فقط SELECT/catalog. در این نشست container فاقد `supabase` CLI و `psql` است؛ آزمون DB باید از GitHub Actions دورریختنی بیاید. اجرا پیاپی توسط هماهنگ‌کننده است؛ زیرایجنت موازی ادعا نشود.
- اقدام جاری: نتیجهٔ CI همین SHA را بخوان؛ سپس آزمون‌های قرمز را کامل کن و migration افزایشی برای LIFO/counter lock، transition مجاز چک، جلوگیری از تغییر منبع پیوندی و idempotent sync بساز. بعد سناریوی تعدیل سال قبل، حذف tenant-scoped و concurrency دو اتصال را کامل کن. #382 تا بازبینی مستقل و تمام گیت‌های exact-SHA Draft/HOLD می‌ماند.
### ۲.۲ آخرین ادامه — ۲۰۲۶-۱۲-۲۰

- آخرین #382 head: `73337c5e22b8759f9ec3d024dcc03ccec3fb70ed`؛ Draft باز؛ main همچنان `552816015e3fb76dc7420f92247cacebb2fd0460`.
- در `scripts/accounting-document-workflow.spec.js` Fixture پایهٔ fakeServer با `dimensionTypes/COUNTERPARTY` و `dimensionValues/QA_CONTACT` شرکت‌محور تکمیل شد؛ commit `73337c5e22b8759f9ec3d024dcc03ccec3fb70ed`. CI هنوز برای این SHA ایجاد نشده است.
- Quality run قبلی `50665598859`: پنج job دیتابیس موفق؛ static-quality هنوز روی `Migration SQL parse`، ۲۶/۱۱۸ step موفق و بدون failure گزارش‌شده؛ Security run `50665598869`: Release Safety و CodeQL موفق، Dependency Review skipped.
- آزمون‌های موجود ماندهٔ چک (`accounting-document-workflow.spec.js:1223–1329`) هنوز voucher/line را مستقیماً در datastore می‌سازند و status را دستی عوض می‌کنند؛ شاهد مسیر فرم واقعی و RPC قطعی‌سازی نیستند. سناریوی فرم جدید در خطوط انتهایی ثبت/تکرار و توازن سند موقت را می‌سنجد، اما ماندهٔ ۵۰۰/۴۰۰ و finalize server واقعی را ثابت نمی‌کند.
- اقدام بعدی: منتظر/بررسی CI روی SHA جدید؛ سپس افزودن regression فرم-به-ledger با fixture شرکت‌محور و مسیر RPC واقعی (نه دستکاری datastore)، سپس مرحلهٔ ورود Pages با شاهد قبلی #383 و مراحل ۳ تا ۵. هیچ ادغام یا Production write تا تکمیل همهٔ گیت‌ها.

### ۲.۲ اولین کار قابل اجرا

مرحله ۲: اعتبارسنجی آزمون فرم چک db6022d (Quality 50509125850 در AS-03/04/05 به علت قالب SHA متوقف شد؛ پنج DB job و Security موفق). تکمیل قطعی‌سازی RPC؛ سپس ورود Pages و late response. آزمون‌های موجود accounting-document-workflow.spec.js:1223–1329 فقط fixture مستقیم datastore و تغییر دستی status دارند؛ مانده ±۵۰۰/±۴۰۰ را ثابت می‌کنند نه مسیر ثبت/قطعی‌سازی/replay. #383 شاهد مالک و stamp 763dd5f26471 را حفظ کند. بدون احیای خودکار #373/#385.

تطبیق اولیه #370/#386: migration افزایشی 20261218211000 خطوط 123–149 و 315–335 کنترل endDate/grace/adjustment؛ voucher_fiscal_workflow_real_pg.sql خطوط 63–274 آزمون مالک، انقضا، قفل و استقلال بازبین حتی requireReview=false. #386 در #382 جذب شده؛ انتقال wholesale #370 ممنوع. آزمون مستقل کبیسه/مرز timezone و سایر گیت‌های مرحله ۳ باز هستند.

### ۲.۳ صف اولیه مأموریت — تاریخی؛ صف جاری در §۲.۲ بالا

1. خواندن نتیجهٔ Quality/Security روی `a0f8d2b84414981413b4c61bb2fc613c3f6e9163`؛ اصلاح fixtureهای واقعی و تثبیت اجرای disposable.
2. پیاده‌سازی LIFO: lock مشترک شمارنده، رد بازگشایی سند غیرآخر، کاهش شمارنده در همان تراکنش، rollback و concurrency با دو اتصال مستقل؛ افزودن سازمان/شرکت/سال دوم.
3. تکمیل مسیر چک: RPC مجاز با capability و event append-only، منع ویرایش منبع پیوندی، sync replay بی‌اثر، پذیرش sourceType=cheque_event با link دقیق و به‌روزرسانی وضعیت منبع هنگام finalize/reopen.
4. تکمیل تعدیل سال قبل از صدور تا finalize→reopen→review→refinalize، حفظ issueDate و snapshot رسمی قبلی؛ حذف tenant-scoped با شناسه تکراری و رد non-owner؛ آزمون ۵۰۰/۱۰۰ تا گزارش.
5. بازبینی مستقل، همهٔ گیت‌های exact-SHA، سپس فقط در صورت سبز بودن merge #382؛ CI روی main و Pages served readback. #370 بندبه‌بند با نسخه نهایی تطبیق شود؛ #383 تنها پس از تطبیق مستندات با نتیجه واقعی ادغام شود.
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
