# FINORA V1 — گزارش نهایی اجرا

**تاریخ:** ۲۰۲۶-۱۲-۰۶ · **اجراکننده:** عامل اجرایی مستقل (Arena Agent) با نظارت گیت AUD-01
**پایهٔ شروع:** `main` @ `6328e1c` (R3/G10 ادغام‌شده) · **مبنا:** `PROJECT_LOG.md`، `docs/PHASES.json`

---

## ۱) خلاصهٔ فازها

| # | فاز | تحویل اصلی | گیت | نتیجه |
|--:|-----|-----------|-----|:-----:|
| ۱ | مبنا و حافظهٔ پروژه | `PROJECT_LOG.md`، `docs/PHASES.json`، `scripts/phase-gate.mjs` | `--phase 1` | ✅ |
| ۲ | چک به دفترکل | `finora_cheque_ledger_rules`، `finora_post_effect`، `finora_transition_with_ledger` | ۱۵ | ✅ |
| ۳ | تسویهٔ سه‌طرفهٔ بانک | `finora_bank_accounts`، `finora_bank_statement_lines`، `finora_bank_match`، `finora_bank_reconciliation` | ۱۸ | ✅ |
| ۴ | کاردکس سروری | `finora_stock_running` (میانگین متحرک بازگشتی)، `finora_stock_move` | ۱۷ | ✅ |
| ۵ | COGS خودکار | `finora_sale_with_cogs`، `finora_gross_profit` | ۱۵ | ✅ |
| ۶ | بستهٔ قانون نسخه‌دار | `finora_law_packages`، `finora_law_param` (حلّ با تاریخ سند) | ۱۴ | ✅ |
| ۷ | VAT دوره‌ای | `finora_vat_return`، `finora_tax_period_file/settle`، `finora_sale_with_vat` | ۱۵ | ✅ |
| ۸ | کارتابل تأیید و SoD ثبت | `finora_approval_inbox`، `finora_post_with_approval` | ۱۹ | ✅ |
| ۹ | صورت‌های مالی و drill-down | `finora_trial_balance`، `finora_balance_sheet`، `finora_income_statement`، `finora_drilldown` | ۱۴ | ✅ |
| ۱۰ | سخت‌سازی و پذیرش V1 | `jwt-rls.test.mjs`، `docs/ACCEPTANCE-MATRIX.md` | ۱۱ | ✅ |

**جمع گیت‌های ثبت:** ۲۳۰ (۱۳ بستهٔ آزمون) · **+** ۲۶ گیت آداپتر کلاینت · **+** ۱۲ گیت ممیزی مستقل.
`node scripts/phase-gate.mjs` → **۱۰/۱۰ فاز PASS**.

## ۲) فهرست کامل فایل‌های تولیدشده

### مهاجرت‌ها (۱۰ فایل، همه فقط افزودنی)
```
supabase/migrations/20261206030000_finora_cheque_lifecycle.sql   (R3/G10، پیش از این اجرا)
supabase/migrations/20261206040000_finora_cheque_ledger.sql      فاز ۲
supabase/migrations/20261206050000_finora_bank_reconciliation.sql فاز ۳
supabase/migrations/20261206060000_finora_stock_kardex.sql       فاز ۴
supabase/migrations/20261206070000_finora_cogs.sql               فاز ۵
supabase/migrations/20261206080000_finora_law_package.sql        فاز ۶
supabase/migrations/20261206090000_finora_vat_period.sql         فاز ۷
supabase/migrations/20261206100000_finora_approval_inbox.sql     فاز ۸
supabase/migrations/20261206110000_finora_statements.sql         فاز ۹
supabase/migrations/20261206000000_finora_atomic_posting_engine.sql (R1، اصلاح search_path در فاز ۱۰)
```

### بسته‌های آزمون (۱۳ فایل)
```
supabase/tests/posting/cheque-ledger.test.mjs        15 gate
supabase/tests/posting/bank-reconciliation.test.mjs  18 gate
supabase/tests/posting/stock-kardex.test.mjs         17 gate
supabase/tests/posting/cogs.test.mjs                 15 gate
supabase/tests/posting/law-package.test.mjs          14 gate
supabase/tests/posting/vat-period.test.mjs           15 gate
supabase/tests/posting/approval-inbox.test.mjs       19 gate
supabase/tests/posting/statements.test.mjs           14 gate
supabase/tests/posting/jwt-rls.test.mjs              11 gate
(+ سه بستهٔ موجود R1/R2: posting-engine 35، allocation-guard 22، sod-approval 14، cheque-lifecycle 21)
```

### مستندات
```
PROJECT_LOG.md                     طرح ۱۰ فاز + گزارش هر فاز
FINAL_REPORT.md                    همین فایل
docs/PHASES.json                   معیار ماشین‌خوان هر فاز
docs/ACCEPTANCE-MATRIX.md          ماتریس پذیرش + بدهی‌های صادقانه
docs/adr/ADR-009.md                چرخهٔ چک (R3)
docs/adr/ADR-010.md                چک → دفترکل (فاز ۲)
docs/adr/ADR-011.md                تسویهٔ سه‌طرفهٔ بانک (فاز ۳)
docs/adr/ADR-012.md                کاردکس سروری (فاز ۴)
docs/adr/ADR-013.md                COGS خودکار (فاز ۵)
docs/adr/ADR-014.md                بستهٔ قانون نسخه‌دار (فاز ۶)
docs/adr/ADR-015.md                VAT دوره‌ای (فاز ۷)
docs/adr/ADR-016.md                کارتابل تأیید و SoD ثبت (فاز ۸)
docs/adr/ADR-017.md                صورت‌های مالی و drill-down (فاز ۹)
scripts/phase-gate.mjs             سنجش معیار پذیرش
.github/workflows/quality.yml      ۹ گام تازه برای گیت‌های فاز ۲..۱۰ و ۱۲/۱۶
```

## ۳) باگ‌های واقعی که گیت‌ها گرفتند (و اگر گیت نبود، کشف نمی‌شدند)

| # | فاز | باگ | اثر اگر کشف نمی‌شد |
|--:|----:|-----|---------------------|
| ۱ | ۲ | تابع، تاریخچهٔ append-only چک را `UPDATE` می‌کرد | کل ثبت چک می‌شکست |
| ۲ | ۲ | `returns table` با ۳ ستون اعلامی و ۶ مقدار | تابع هرگز ساخته نمی‌شد |
| ۳ | ۳ | «سند روی حساب نامربوط» خطای «اختلاف مبلغ» می‌داد | تشخیص مغایرت گمراه‌کننده |
| ۴ | ۴ | ارزش خروجی انبار با میانگین **آینده** (۲۴٬۰۰۰ به‌جای ۲۶٬۰۰۰) | بهای تمام‌شده و سود غلط |
| ۵ | ۴ | گیت «بدون نوشتن مستقیم» بدون تغییر نقش هیچ‌چیز را اثبات نمی‌کرد | امنیت ادعایی |
| ۶ | **۵** | **هر دو سند `sourceType` یکسان داشتند؛ موتور سند COGS را «تکرار» می‌دید — سند ساخته نمی‌شد ولی تابع `ok:true` می‌داد** | **سبزِ دروغ: سود بدون سند بهای تمام‌شده** |
| ۷ | ۶ | شرط همپوشانی برعکس بود؛ **نسخهٔ دوم قانون هرگز منتشر نمی‌شد** | قفل ابدی روی نرخ اول |
| ۸ | ۷ | گیت قفل دوره تصادفاً سبز می‌شد | کنترل اثبات‌نشده |
| ۹ | **۸** | **آستانهٔ SoD برای `post` در جدول بود و هیچ‌جا خوانده نمی‌شد** | **کنترل داخلی سبز و غایب** |
| ۱۰ | ۸ | RLS فقط مالک را می‌دید؛ کارتابل تأییدکنندهٔ هم‌تیمی خالی بود | تأیید در عمل غیرممکن |
| ۱۱ | ۸ | تأیید، سند را با هویت تأییدکننده ثبت می‌کرد | مالکیت سند و SoD بعدی می‌شکست |
| ۱۲ | ۸ | تکرار پس از ثبت، خطای گمراه‌کنندهٔ «نیاز به تأیید» | رفتار غیر idempotent |
| ۱۳ | ۹ | علامت دارایی‌ها منفی → ترازنامهٔ «−۱٬۵۰۰٬۰۰۰ = ۱٬۵۰۰٬۰۰۰» | گزارش مالی غلط |
| ۱۴ | ۹ | بلوک محاسباتی مرده در صورت سود و زیان | کد گمراه‌کننده |
| ۱۵ | **۹** | **پیش‌فرض‌های حساب من با کدینگ واقعی نمی‌خواند (`2203`=اسناد پرداختنی بلندمدت، `1104`=پیش‌پرداخت)** | **ثبت VAT و فروش روی حساب اشتباه** |
| ۱۶ | ۱۰ | `finora_cheque_ledger_rules` بدون RLS | دادهٔ مرجع قابل تغییر |
| ۱۷ | ۱۰ | ۵ تابع بدون `search_path` ثابت | آسیب‌پذیری search-path hijack |

چهار مورد (۶، ۹، ۱۵ و ۱۶) از نوعی بودند که بدون گیت، «سبز» گزارش می‌شدند.

## ۴) مفروضه‌ها

| # | مفروضه | مبنا |
|--:|--------|------|
| ۱ | ۱۰ فاز = ادامهٔ Finora V1 روی مرز فصل ۲۵۱ و گیت‌های فصل ۲۵۹ | فیلد توضیح پروژه خالی گذاشته شد |
| ۲ | روش ارزش‌گذاری موجودی: میانگین موزون متحرک | کد کلاینت موجود (`js/phase5-domain.js`) |
| ۳ | سال شمسی: ۶ ماه ۳۱ روز + ۶ ماه ۳۰ روز، بدون کبیسه | ساده‌سازی V1، ثبت‌شده در ADR-017 |
| ۴ | تاریخ‌ها رشتهٔ `YYYY/MM/DD` و مقایسهٔ رشته‌ای معتبر است | الگوی موجود مهاجرت‌ها |
| ۵ | ورود صورت‌حساب بانکی و اظهارنامه: دستی | فایل بانکی/مؤدیان خارج از دامنهٔ V1 |
| ۶ | تأییدکنندهٔ معتبر = admin هم‌سازمان | هم‌راستا با گیت موجود G09-f |
| ۷ | اثر «خرج چک دریافتنی» با واسط اسناد پرداختنی | ساده‌سازی V1، ADR-010 |
| ۸ | هش محتوا با `md5` هستهٔ Postgres (نه `pgcrypto`) | `pgcrypto` در PGlite در دسترس نیست |
| ۹ | گرد کردن مالیات به ریال | V1؛ بستهٔ `rounding` پارامتریک نشده |
| ۱۰ | انتقال بین انبارها = دو حرکت جدا بدون پیوند | ساده‌سازی V1 |

## ۵) موارد باز و نیازمند تأیید بعدی

| # | مورد | چرا متوقف شد |
|--:|------|--------------|
| ۱ | **اجرا روی Supabase واقعی** | اقدام محیط عملیاتی/غیرقابل‌بازگشت — «نیازمند تأیید بعدی» |
| ۲ | **اتصال به سامانهٔ مؤدیان** | نیازمند اعتبار و مجوز سازمانی |
| ۳ | **مهاجرت دادهٔ موجود مشتریان** | دادهٔ واقعی، غیرقابل‌بازگشت |
| ۴ | رقابت چند اتصال واقعی | PGlite تک‌رشته‌ای؛ اثبات قفل نیازمند Postgres چنداتصالی |
| ۵ | `scripts/migration-safety-check.mjs` | **در مخزن وجود ندارد**؛ در یادداشت کاری من اشتباه «سبز» ثبت شده بود |
| ۶ | UI کارتابل تأیید و صورت‌های مالی | بک‌اند آماده، رابط ساخته نشده |
| ۷ | اتصال مسیرهای دامنه (فروش/چک) به `finora_post_with_approval` | هنوز مستقیم `finora_post_event` را صدا می‌زنند |
| ۸ | `js/cheques.js` و `js/phase5-domain.js` هنوز کلاینتی | سوییچ UI در دامنهٔ این ۱۰ فاز نبود |
| ۹ | ۱۱ PR قدیمی (۲۵۴–۲۶۱) باز | خارج از دامنهٔ این اجرا؛ دست‌نخورده |

## ۶) گام‌های بعدی پیشنهادی

1. **PRهای فاز ۵ تا ۱۰ را ادغام کن** (به ترتیب؛ هر کدام rebase شده و ۱۲/۱۲ تست سبز دارد).
2. اجرای مهاجرت‌ها روی یک پروژهٔ **staging** Supabase، سپس اجرای همان ۲۳۰ گیت روی آن.
3. سوییچ `js/cheques.js` و `js/phase5-domain.js` به توابع سروری و حذف محاسبهٔ کلاینتی.
4. اتصال `finora_sale_with_cogs` و `finora_post_effect` به `finora_post_with_approval`.
5. ساخت UI کارتابل تأیید (فهرست، شمارش، تصمیم) روی `finora_approval_inbox_list`.
6. ساخت UI صورت‌های مالی با drill-down روی `finora_drilldown`.
7. بازسازی `scripts/migration-safety-check.mjs` به‌عنوان گیت واقعی (اکنون وجود ندارد).
8. تست بار: ۱۰۰k آرتیکل، سنجش `finora_trial_balance` و `finora_stock_running`.

---

## ۷) داوری صادقانه

**آنچه واقعاً به دست آمد:** هر پول و موجودی و مالیات اکنون از یک مسیر سروری، اتمیک و
idempotent عبور می‌کند و هر عدد گزارش به سند و مبدأ خود می‌رسد. ۲۳۰ گیت اجراشدنی این
را می‌سنجند، نه ادعا.

**آنچه به دست نیامد:** هیچ‌چیز روی Supabase واقعی اجرا نشد، هیچ تست رقابت واقعی
انجام نشد، رابط کاربری ساخته نشد و دادهٔ مشتریان مهاجرت نکرد. V1 از نظر **هستهٔ
حسابداری** قابل دفاع است؛ از نظر **محصول قابل تحویل به مشتری** هنوز UI و staging لازم دارد.

**بزرگ‌ترین درس اجرا:** چهار کنترل در این مخزن «سبز» بودند ولی کار نمی‌کردند
(سند COGS ساخته نمی‌شد، آستانهٔ post خوانده نمی‌شد، حساب‌های پیش‌فرض غلط بودند،
جدول مرجع RLS نداشت). تا وقتی معیار پذیرش، یک گیت اجراشدنی نباشد، «سبز» فقط یک
ادعاست.
