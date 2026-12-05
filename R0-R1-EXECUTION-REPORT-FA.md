# گزارش اجرای R0/R1 — فینورا (تولیدشده از دفتر شواهد)

> این گزارش دستی نوشته نشده است؛ فقط از `ledger/ledger.jsonl` و فایل‌های شاهد ساخته شده و زنجیرهٔ هش آن قابل بازبینی است.

## ۱) وضعیت کارها

| کار | ایجنت | وضعیت | تلاش | شاهد |
|---|---|---|---|---|
| GOV-01 | governor | **VERIFIED** | 1 | artifacts/governance-baseline.json |
| SQL-01 | migrationSafety | **VERIFIED** | 1 | db/migrations/20261206000000_finora_atomic_posting_engine.sql |
| SQL-02 | postingEngineTests | **VERIFIED** | 1 | artifacts/posting-engine-gates.json |
| LAW-01 | lawHardcodeAudit | **VERIFIED** | 1 | artifacts/LAW-HARDCODE-AUDIT-FA.md |
| DOC-01 | adrSet | **VERIFIED** | 1 | artifacts/adr/ADR-001.md |
| PKT-01 | packets | **VERIFIED** | 1 | packets/MANIFEST.json |
| REP-01 | report | **VERIFIED** | 1 | R0-R1-EXECUTION-REPORT-FA.md |

جمع: ۷ VERIFIED · ۰ FAILED · ۰ BLOCKED

## ۲) موتور ثبت اتمیک (قلب R1)

- آزمون واقعی روی Postgres ۱۶: **۴۰ از ۴۰** gate سبز، شکست: ۰

| gate | نتیجه | جزئیات |
|---|---|---|
| G01-a | ✅ | PASS  G01-a  سند متوازن ثبت می‌شود و جمع‌ها برمی‌گردند — voucher=1 debit=1000000 |
| G01-b | ✅ | PASS  G01-b  سند ناتراز رد می‌شود — FINORA_UNBALANCED: 1000 vs 999 |
| G02-a | ✅ | PASS  G02-a  ارسال دوبارهٔ همان منبع، سند دوم نمی‌سازد و idempotent=true برمی‌گرداند — vouchers=1 |
| G02-b | ✅ | PASS  G02-b  نسخهٔ جدید منبع، سند جدید می‌سازد (version-aware) — v2=2 |
| G03-a | ✅ | PASS  G03-a  ویرایش سند posted توسط گارد موجود مسدود می‌شود — posted/reversed journal voucher is immutable |
| G03-b | ✅ | PASS  G03-b  حذف سند posted مسدود می‌شود — posted/reversed journal voucher is immutable |
| G03-c | ✅ | PASS  G03-c  افزودن آرتیکل به سند posted مسدود می‌شود (شکاف P0 قبلی) — FINORA_POSTED_CHILDREN_IMMUTABLE: JV72C |
| G03-d | ✅ | PASS  G03-d  افزودن تفصیلی به سند posted مسدود می‌شود — FINORA_POSTED_CHILDREN_IMMUTABLE: JV72C03D5D338E418788 |
| G04-a | ✅ | PASS  G04-a  سال مالی قفل‌شده سند نمی‌پذیرد — FINORA_PERIOD_LOCKED: 33333333-3333-3333-3333-333333333333 |
| G04-b | ✅ | PASS  G04-b  تاریخ خارج از بازهٔ سال مالی رد می‌شود — FINORA_DATE_OUT_OF_PERIOD: 1406/01/05 |
| G05-a | ✅ | PASS  G05-a  خطای وسط ثبت، هیچ سند/آرتیکل/ممیزی نیمه‌کاره باقی نمی‌گذارد — vouchers 1→1, lines 2→2 |
| G05-b | ✅ | PASS  G05-b  شمارهٔ تکراری صریحاً رد می‌شود — FINORA_DUPLICATE_NUMBER: 77 |
| G06-a | ✅ | PASS  G06-a  کاربر دیگر با همان شناسه‌های شرکت سند نمی‌تواند بسازد — FINORA_COMPANY_NOT_FOUND: CO1 |
| G06-b | ✅ | PASS  G06-b  سند کاربر دوم زیر مالک خودش ثبت نشده — rows=0, observed=1 |
| G07-a | ✅ | PASS  G07-a  سند جبرانی ساخته می‌شود و اصل به reversed می‌رود — reversal=2 |
| G07-b | ✅ | PASS  G07-b  اثر خالص اصل+برگشت روی دفتر صفر است — debit=2000000 credit=2000000 |
| G07-c | ✅ | PASS  G07-c  برگشت دوباره مسدود است — FINORA_ONLY_POSTED_REVERSIBLE: reversed |
| G07-d | ✅ | PASS  G07-d  برگشت بدون دلیل رد می‌شود — FINORA_REVERSAL_REASON_REQUIRED |
| G07-e | ✅ | PASS  G07-e  برگشتِ برگشت اثر اصلی را بازمی‌گرداند و کاملاً ردیابی‌پذیر است — cash_net=1000000, vouchers=3 |
| G08-a | ✅ | PASS  G08-a  شماره‌ها پیوسته و یکتا هستند — 1,2,3 |
| G08-b | ✅ | PASS  G08-b  شماره‌گذاری تراکنشی از تکرار در فراخوانی موازی جلوگیری می‌کند — numbers=1,2 |
| G09-a | ✅ | PASS  G09-a  حساب گروهی (postingAllowed=false) رد می‌شود — FINORA_INVALID_ACCOUNT: ACC-GROUP |
| G09-b | ✅ | PASS  G09-b  حساب شرکت دیگر رد می‌شود — FINORA_INVALID_ACCOUNT: ACC-OTHERCO |
| G09-c | ✅ | PASS  G09-c  مبلغ غیرصحیح رد می‌شود — FINORA_NON_INTEGER_AMOUNT: line 1 |
| G09-d | ✅ | PASS  G09-d  خط با هر دو طرف رد می‌شود — FINORA_LINE_BOTH_SIDES: line 1 |
| G09-e | ✅ | PASS  G09-e  تک‌آرتیکل رد می‌شود — FINORA_MIN_TWO_LINES: 1 |
| G09-f | ✅ | PASS  G09-f  تفصیلی واجب جاافتاده رد می‌شود — FINORA_DIMENSION_REQUIRED: line 2 |
| G09-g | ✅ | PASS  G09-g  تفصیلی ممنوع برای حساب رد می‌شود — FINORA_DIMENSION_NOT_ALLOWED: line 1 |
| G09-h | ✅ | PASS  G09-h  مقدار تفصیلی غیرفعال رد می‌شود — FINORA_INVALID_DIMENSION_VALUE: line 2 |
| G09-i | ✅ | PASS  G09-i  نوع تفصیلی تکراری در یک خط رد می‌شود — FINORA_DUPLICATE_DIMENSION_TYPE: line 2 |
| G10-a | ✅ | PASS  G10-a  نوشتن اول نسخهٔ ۱ می‌سازد — version=1 |
| G10-b | ✅ | PASS  G10-b  نوشتن با نسخهٔ درست، نسخه را افزایش می‌دهد — version=2 |
| G10-c | ✅ | PASS  G10-c  نوشتن با نسخهٔ قدیمی رد می‌شود و داده دست‌نخورده می‌ماند — stored=ب v=2 |
| G11-a | ✅ | PASS  G11-a  بدون لایسنس فعال چیزی ثبت نمی‌شود — FINORA_LICENSE_REQUIRED |
| G11-b | ✅ | PASS  G11-b  بدون احراز هویت چیزی ثبت نمی‌شود — FINORA_AUTH_REQUIRED |
| G11-c | ✅ | PASS  G11-c  قالب تاریخ نامعتبر رد می‌شود — FINORA_DATE_FORMAT: 1405-05-12 |
| G11-d | ✅ | PASS  G11-d  شرکت ناموجود رد می‌شود — FINORA_COMPANY_NOT_FOUND: CO-X |
| G12-a | ✅ | PASS  G12-a  هر ثبت، یک رکورد ممیزی append-only تولید می‌کند — audit=1 |
| G12-b | ✅ | PASS  G12-b  محدودیت collection موجود شکسته نشده (بدون نیاز به ALTER) — schema untouched |
| G12-c | ✅ | PASS  G12-c  هر سند، txnId و امضای موتور ثبت را حمل می‌کند — 7a2a32cf-51db-4e54-b644-3dcf33203573 |

## ۳) مبنای سنجش (بدون فرض)

- مخزن: `davoodmehraban89/Factor-easy` · شاخهٔ `work/finora-r0-r1-atomic-posting-20261206` · HEAD `fb06c14`
- مایگریشن‌ها: ۸۲ (آخرین: `20261206000000_finora_atomic_posting_engine.sql`)
- ادعای «موتور ثبت سرور وجود ندارد»: **PRESENT** (اندازه‌گیری‌شده، نه نقل‌شده)
- فایل‌های دارای نرخ قانونی Hardcode: ۱

## ۴) بدهی انطباقی باقی‌مانده

- ۴۳ یافتهٔ Hardcode در ۴ قاعدهٔ قانونی — جزئیات: `artifacts/LAW-HARDCODE-AUDIT-FA.md`
- تا انتقال به `rule_package`، هیچ ادعای انطباق مالیاتی مجاز نیست.

## ۵) صادقانه: چه چیزی هنوز انجام نشده

- این موتور روی Postgres واقعی آزمون شده، اما **روی پروژهٔ Supabase شما نصب نشده** است (نیاز به مجوز صریح و پنجرهٔ انتشار).
- اتصال `jePost`/`jeAutoPost` کلاینت به RPC انجام نشده؛ مسیر فعلی دست‌نخورده است.
- هیچ داده یا سند واقعی تبدیل نشده؛ هیچ بکاپ/بازیابی واقعی اثبات نشده.
- Industry Cloud / Vision / Autonomous خارج از دامنه‌اند (ADR-001).

## ۶) قدم بعدی قطعی

1. بازبینی `db/migrations/20261206000000_finora_atomic_posting_engine.sql` توسط سرپرست.
2. اجرای همان ۳۹ آزمون روی یک Supabase ایزوله (WP1/WP2) با JWT واقعی.
3. تنها پس از سبزی آن، PR کوچک اتصال کلاینت (بستهٔ PKT-R1-02).