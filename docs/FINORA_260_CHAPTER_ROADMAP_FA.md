# نقشه راه تکمیل ۱۰۰٪ فینورا — تطبیق ۲۶۰ فصل سند مادر با کد واقعی

**مبنا:** سند مادر `Finora_Master_Specification_Final_Chapters_001_260.txt` (نسخهٔ بازبینی ۲٫۰، تاریخ مبنای مقررات ۲۶ اوت ۲۰۲۶) · حجم `2,908,302` بایت · SHA-256 `e9b587228d0b0e7c23c85cc71abd58dbeb8a5da6ecacad2ef409e76d41abe150`
**مبنای کد:** مخزن `davoodmehraban89/Factor-easy`، شاخهٔ `main`، HEAD `3332388` («fix: retain opening balances in financial position on main (#265)»)، بررسی‌شده در ۶ دسامبر ۲۰۲۶.

> این سند تنها مرجع اجرایی نیست؛ مکمل `PROJECT_STATE.md` و `AGENTS.md` است و هیچ مجوزی برای تغییر اسکیما/RLS/Auth/دادهٔ مالی ایجاد نمی‌کند. هر اقدام مالی طبق فصل ۲۵۱ و ۲۵۹ نیازمند مجوز جداگانه، محیط تست مستقل و شواهد است.

---

## ۱) خلاصهٔ مدیریتی

| سنجه | مقدار | معنا |
|---|---|---|
| فصل‌های سند مادر | ۲۶۰ | همه در فایل موجودند: ۱۹۰ فصل با متن کامل (بلوک ۱–۱۹۰) + ۷۰ فصل هنجاری (بلوک ۱۹۱–۲۶۰) |
| درصد تکمیل دامنهٔ V1 (فصل ۲۵۱، ۱۴ قلم) | **۶۱.۱٪** | آنچه باید برای انتشار ۱٫۰ ساخته شود |
| درصد تکمیل ۹۷ فصل داخل محدودهٔ V1 (R0–R8) | **۳۹.۸٪** | سنجهٔ سخت‌گیرانه‌تر: قابلیت‌های درون هر فصل |
| درصد تکمیل کل ۲۶۰ فصل | **۱۸.۹٪** | با احتساب Vision، Industry Cloud و Autonomous Enterprise که صریحاً خارج از V1‌اند |
| بزرگ‌ترین شکاف واحد | **نبود RPC اتمیک سرور برای صدور سند** | همهٔ منطق تعادل/شماره/قفل در مرورگر است؛ `finora_post_event` وجود ندارد |
| ریسک شمارهٔ یک تحویل | **۶۹ PR باز و ۱۶ Issue باز** | هیچ نسخهٔ قابل اتکایی از «وضعیت واقعی» وجود ندارد |

**حکم کوتاه:** محصول در لایهٔ «اسناد تجاری + دبیرخانه + درخواست‌ها» واقعاً کار می‌کند و در لایهٔ «دفترکل سمت سرور + انطباق ایران + خزانهٔ بانکی» نیمه‌کاره است. رسیدن به V1 با ترتیب فصل ۲۵۱ (نه با افزودن منو) ممکن است؛ جزئیات در بخش ۵.

---

## ۲) سند ۲۶۰ فصلی: ساختار واقعی و آنچه تا امروز در مخزن نبود

در بررسی قبلی مخزن، هیچ فایلی از سند مادر در `main` یا در تاریخچهٔ گیت پیدا نشد؛ تنها ارجاع باقی‌مانده این بود:

> «سند اصلی ۲۶۰ فصلی نیز در ارجاعات ذکر شده، اما فایل کامل آن در `main` یافت نشد؛ منابع فعلی معادل تطبیق خط‌به‌خط آن نیستند.» — `docs/CURRENT_WORK_REGISTER_2026-10-30.md:74`

با تحویل فایل، ساختار واقعی آن به‌صورت زیر استخراج و تفکیک شد:

| بلوک | خطوط فایل | محتوا | وزن اجرایی |
|---|---|---|---|
| ۰ | ۱–۳۶ | جلد، حکم بازبینی، اصلاحات هنجاری حاکم بر همه فصل‌ها، **مرز قطعی Version 1** | تعیین‌کننده |
| A | ۳۷–۶۶۸ | «ممیزی کامل ۱۹۰ فصل مرجع»: هر فصل فقط با افتتاحیه + تصمیم + «اصلاح لازم» | راهنمای دامنه |
| B | ۶۶۹–۲۰۴۲۶۸ | متن کامل فصل‌های ۱–۱۹۰ (ماژول‌ها، معماری، UX، هوش، Industry) | دامنهٔ محصول |
| C | ۲۰۴۲۶۹–۲۰۴۳۸۹ | فهرست Industry Cloudهای ۱۹۱–۲۳۰ | خارج از V1 |
| D | ۲۰۴۳۹۰–۲۰۶۷۷۱ | **بخش تکمیلی هنجاری، فصل‌های ۱۹۱–۲۶۰** با قالب ۱۵ بخشی یکسان | حاکم بر پذیرش |

نکتهٔ مهم برای کارفرما: فصل‌های ۲۳۱–۲۶۰ در بلوک B **وجود ندارند** و فقط در بلوک D آمده‌اند. بنابراین هر «تطبیق» که فقط بلوک B را بخواند، نیمی از الزامات حاکم (از جمله فصل ۲۵۱ و ۲۵۹) را از دست می‌دهد.

### قواعد بالادستی که بر همهٔ ۲۶۰ فصل حاکم است (بلوک ۰)

1. **منبع حقیقت:** Platform Core مالک هویت، سازمان، طرف‌ها، اسناد، workflow، دفترکل، audit و قراردادهای داده است؛ بستهٔ کشور و صنعت فقط extension است.
2. **ممنوعیت Hardcode قانون:** نرخ، سقف، مهلت، فرمول، فرم و validation قانونی باید با `jurisdiction + effective date + source + version` منتشر شود.
3. **انحصار تغییر دفترکل:** هیچ سرویس دامنه‌ای مستقیماً دفترکل را تغییر نمی‌دهد؛ تنها **Accounting Event Contract** و **Posting Engine** مجاز است.
4. **اصلاح سوابق:** تراکنش `posted` حذف یا بازنویسی نمی‌شود؛ اصلاح با reversal/correction و پیوند کامل شواهد.
5. **AI:** فقط پیشنهاددهنده؛ تصمیم مالی/حقوقی/استخدامی/درمانی/اعتباری/حاکمیتی بدون اختیار انسانی نهایی ممنوع.
6. **امنیت:** least privilege، segregation of duties، tenant isolation، encryption، secrets management، immutable audit.
7. **Release:** عبارت‌های future/autonomous تعهد V1 نیستند؛ محدوده فقط فصل ۲۵۱ و gateهای ۲۵۹.

### مرز قطعی Version 1 (از بلوک ۰ — عیناً)

**داخل محدوده:** سازمان و tenant؛ هویت/RBAC/SoD؛ اشخاص؛ کالا و خدمت؛ فروش و خرید؛ موجودی پایه؛ صورت‌حساب؛ Country Pack ایران برای مالیات و سامانهٔ مؤدیان؛ خزانه و بانک پایه؛ دفترکل و اسناد حسابداری؛ اسناد و workflow؛ audit؛ گزارش‌های مالی و عملیاتی پایه؛ migration و پشتیبان‌گیری.

**خارج از محدوده:** Autonomous Enterprise، Agent Marketplace، Digital Twinهای صنعتی، Industry Cloudهای ۱۸۱–۲۳۰، مدل‌های تصمیم‌گیر پرریسک، consolidation پیچیده و کشور دوم. زیرساخت extension از ابتدا ساخته می‌شود ولی قابلیت‌های خارج از محدوده منتشر نمی‌شوند.

این مرز، پاسخ رسمی به پرسش «۱۰۰٪ یعنی چه؟» است: **۱۰۰٪ برای V1 فقط ۱۴ قلم بالا است، نه ۲۶۰ فصل.** نقشهٔ ۲۶۰ فصل در بخش ۶ برای چشم‌انداز کامل آمده، ولی تعهد قابل تحویل، همان مرز V1 است.

---

## ۳) حسابرسی کد واقعی (شواهد عددی، بدون ادعا)

| لایه | اندازه | وضعیت |
|---|---|---|
| `js/` | ۵۷ فایل، ۷٬۸۰۱ خط | ۱۶ view فعال در `index.html` + view پویا `view-enterprise` |
| `supabase/migrations/` | ۸۱ فایل SQL | ۳۵ جدول، ۶۷ policy، ۱۳۸ تابع SECURITY DEFINER، ۲۱۶ تابع/رویه |
| `supabase/tests/` | ۲۳ فایل SQL | فقط دامنهٔ office/request/identity — **صفر تست SQL برای هستهٔ دفترکل** |
| `scripts/` | ۱۱۱ ابزار (۴۸ spec + ۵۸ mjs) | Quality CI با ~۲۰ گام ایستا/رفتاری |
| `docs/` | ۱۱۱ سند | ۷ نقشهٔ راه ناسازگار با هم |

### ۳-۱) چهار یافتهٔ تعیین‌کننده

**یافتهٔ ۱ — موتور دوبل کامل است، اما صدور سند سمت سرور نیست.**
`js/journal-engine.js` سند `draft/posted/reversed`، تعادل، ابعاد، شش پروفایل (فروش/خرید/دریافت/پرداخت/هزینه/درآمد) و `jeCreateDraft → jePost` را دارد؛ اما `finora_post_event` در هیچ migration وجود ندارد و `finora_sync_records` رکورد JSONB را با upsert می‌پذیرد. یعنی تعادل سند، شمارهٔ یکتا، قفل دوره و idempotency **در مرورگر** اعمال می‌شوند.

**یافتهٔ ۲ — قواعد مالیاتی در کد Hardcode شده‌اند و این نقض صریح قاعدهٔ بالادستی است.**
`js/enterprise-iran-v2.js:7` پله‌های مالیات حقوق ۱۴۰۵ را به‌صورت آرایهٔ ثابت در کد دارد و `IR_V2.social = 0.07/0.23` به‌صورت نرخ ثابت. فصل ۲۳۳ و قاعدهٔ ۲ سند، این را «ممنوع» اعلام می‌کنند.

**یافتهٔ ۳ — پوشش رویداد مالی ناقص است (۲۴ ردیف ممیزی‌شده در `docs/EVENT_COVERAGE.md`).**
بدون سند مستقل: چک (فقط رکورد)، COGS، برگشت فروش/خرید (نوع رویداد مستقل)، تحصیل دارایی ثابت، تسعیر ارز، تسویهٔ دوره‌ای VAT، اختتامیه/افتتاحیهٔ خودکار، و انتقال بین انبار. یعنی «دفترکل» امروز همهٔ واقعیت‌های اقتصادی را نمی‌بیند.

**یافتهٔ ۴ — ۶۹ PR باز، شامل ۲۳ PR با برچسب DO NOT MERGE.**
پشتهٔ مالی (WP0/WP1/WP2، PR160–PR265، FIN-A/B/M) نشان می‌دهد کار درست انجام شده اما **یکپارچه نشده**. بزرگ‌ترین خطر پروژه دیگر فنی نیست؛ «انبار شاخه‌های حل‌نشده» است.

---

## ۴) ماتریس ۱۴ قلم مرز V1 (فصل ۲۵۱) در برابر کد

| # | قلم V1 | ٪ | شواهد امروز / شکاف |
|---|---|---|---|
| 1 | سازمان و tenant | 70 | organizations + members + RLS + سقف شرکت؛ جداسازی شرکت فعال هنوز در PR باز |
| 2 | هویت / RBAC / SoD | 60 | ورود Google/OTP، نقش‌ها، دعوت، مجوز ماژول؛ MFA و تفکیک وظایف نداریم |
| 3 | اشخاص | 85 | contacts کامل + مانده عملیاتی (PR199) |
| 4 | کالا و خدمت | 85 | products/services + کدینگ + واحد |
| 5 | فروش و خرید | 70 | فاکتور، پیش‌فاکتور، صورت‌وضعیت؛ بدون برگشت رسمی/سفارش فروش/سفارش خرید |
| 6 | موجودی پایه | 60 | انبار، گردش، انبارگردانی، میانگین؛ Kardex و P0 در PR221 |
| 7 | صورت‌حساب / موتور فاکتور | 65 | سربرگ، ردیف، تخفیف، VAT، چاپ مرجع |
| 8 | Country Pack ایران (VAT + مؤدیان) | 20 | نرخ در خطوط Hardcode؛ صفر اتصال مؤدیان؛ بدون قانون نسخه‌دار |
| 9 | خزانه و بانک پایه | 55 | دریافت/پرداخت/چک رکوردی؛ بدون تعریف حساب بانکی و مغایرت‌گیری |
| 10 | دفترکل و اسناد حسابداری | 65 | موتور دوبل کامل اما در مرورگر؛ RPC اتمیک سرور وجود ندارد |
| 11 | اسناد و workflow | 75 | دبیرخانه C1–C8، درخواست‌ها D1–D4A، پیوست با RLS |
| 12 | Audit | 35 | enterpriseAudit در datastore + جداول office؛ بدون دفتر ممیزی تغییرناپذیر و نمایشگر |
| 13 | گزارش‌های مالی و عملیاتی پایه | 70 | تراز، دفتر، صورت‌های مالی، جریان نقد، سن مطالبات |
| 14 | Migration و پشتیبان‌گیری | 40 | بکاپ رمزدار و preflight تبدیل؛ بازیابی واقعی اثبات نشده |

**میانگین وزنی: ۶۱.۱٪.** فاصلهٔ واقعی تا V1 حدود **۳۹ واحد درصد** است و ۸۵٪ از این فاصله در سه قلم متمرکز است: هستهٔ مالی سرور، انطباق ایران، خزانه/بانک.

---

## ۵) نقشهٔ راه اجرایی R0 → R9

اعداد «نفر-هفته» نسبی و برای مقایسه‌اند، نه تعهد زمانی؛ طبق قاعدهٔ ۷ نقشه‌راه رسمی، تاریخ‌گذاری فقط پس از پایان R0 و اندازه‌گیری ظرفیت مجاز است.

| فاز | عنوان | فصل‌های پوشش‌داده‌شده | خروجی قابل اثبات | وابستگی | نفر-هفته |
|---|---|---|---|---|---|
| R0 | تثبیت حاکمیت ساخت | ۴، ۵، ۲۸، ۴۲، ۵۸، ۷۵، ۱۳۳، ۱۳۶، ۲۵۱، ۲۵۲، ۲۵۷، ۲۶۰ | سند مادر در مخزن + ADR-001..006 + مدل دامنهٔ کانونیک + RACI و stage gate | — | ۳–۴ |
| R1 | هستهٔ مالی سمت سرور | ۲۱، ۴۵، ۶۱، ۶۲، ۱۴۱، ۲۴۲، ۲۵۲ | `finora_post_event` اتمیک + optimistic concurrency + قفل INSERT + حذف مسیر کلاینتی | R0 | ۱۰–۱۴ |
| R2 | چرخهٔ اسناد تجاری | ۱۳، ۱۴، ۱۹، ۴۸، ۶۵، ۸۳، ۱۴۸ | draft-first اتمیک، برگشت فروش/خرید مستقل، تخصیص دریافت/پرداخت، تأیید بر اساس مبلغ | R1 | ۸–۱۰ |
| R3 | خزانه، بانک، چک | ۲۰، ۳۳، ۲۴۳ | حساب بانکی master، چرخهٔ کامل چک، صورتحساب بانکی و مغایرت‌گیری، پیش‌بینی نقدینگی | R1 | ۶–۸ |
| R4 | انبار و بهای تمام‌شده | ۱۲، ۲۲، ۳۸، ۶۹ | لایهٔ ارزش‌گذاری، انتقال با سند، انبارگردانی با سند، COGS خودکار در فروش | R1 | ۵–۷ |
| R5 | Country Pack ایران | ۱۶، ۳۱، ۴۶، ۶۳، ۸۶، ۲۳۲، ۲۳۳ | rule package نسخه‌دار (jurisdiction/effective/source/version) + VAT دوره‌ای + مؤدیان + چاپ رسمی | R1، R2 | ۹–۱۲ |
| R6 | UX، IA و گزارش‌ها | ۶، ۷، ۲۶، ۲۹، ۴۳، ۵۹، ۷۶، ۹۰، ۱۰۷، ۱۱۲، ۲۴۷ | IA V2 پیاده، drill-down گزارش→سند→منبع، گزارش‌ساز، دسترس‌پذیری WCAG 2.2 AA | R2–R5 | ۷–۹ |
| R7 | امنیت، هویت، حاکمیت داده | ۲۷، ۵۷، ۷۴، ۸۲، ۹۱، ۱۰۶، ۲۳۴، ۲۳۷، ۲۳۸، ۲۴۵، ۲۴۶، ۲۴۸، ۲۵۰ | MFA، SoD، audit viewer تغییرناپذیر، retention، جداسازی کامل شرکت، بستهٔ استقرار | R6 | ۷–۹ |
| R8 | پذیرش و انتشار V1 | ۷۷، ۷۸، ۱۱۳، ۲۴۹، ۲۵۴، ۲۵۶، ۲۵۸، ۲۵۹ | acceptance matrix امضاشده، بازیابی واقعی بکاپ، پرینتر واقعی، E2E چندکاربره، cutover | R1–R7 | ۶–۸ |
| R9 | خارج از V1 (Vision/Industry) | ۱۵، ۱۷، ۱۸، ۲۳–۲۵، ۳۴–۴۱، ۸۴–۸۹، ۹۲–۱۳۲، ۱۵۱–۱۸۰، ۱۸۱–۲۳۱، ۲۳۵–۲۴۱، ۲۴۴، ۲۵۳، ۲۵۵ | هر Industry Pack فقط با Certified Extension Model (فصل ۲۳۰) و پس از V1 | R8 | نامحدود/برنامهٔ جدا |

**جمع تخمین R0–R8: ۶۱ تا ۸۱ نفر-هفته.** این عدد با یک تیم ۳ نفرهٔ تمام‌وقت حدود ۵ تا ۶ ماه، و با مدل «سرپرست + کارگرهای محدود» که در `docs/agent-workflow/` پذیرفته شده، حدود ۸ تا ۱۱ ماه است — به شرط حل مشکل ۶۹ PR باز در R0.

### R0 — تثبیت حاکمیت ساخت

**هدف:** پیش از هر خط کد مالی، «مبنای ساخت» تثبیت شود؛ همان شرط ورود به توسعه در بلوک ۰ سند.

**کارها:**
1. افزودن سند مادر به مخزن در `docs/master-spec/` با SHA-256 و اعلام صریح آن به‌عنوان نسخهٔ حاکم (پایان وضعیت «سند گمشده»).
2. نوشتن ADR-001 تا ADR-006: (۱) مرز V1، (۲) قرارداد رخداد حسابداری، (۳) idempotency و شماره‌گذاری، (۴) قفل دورهٔ مالی، (۵) مدل هویت/نقش/SoD، (۶) مدل قانون نسخه‌دار.
3. مدل دامنهٔ کانونیک فصل ۲۵۲: `party / product / org / document / accounting_event / dimension / rule_version` با شناسه و زمان اثر.
4. تفکیک رسمی «۷ نقشهٔ راه» به یک نقشهٔ حاکم + آرشیو بقیه؛ ثبت تصمیم در `PROJECT_STATE.md`.
5. پاک‌سازی PR: از ۶۹ PR باز، هر کدام یکی از سه برچسب `MERGE-READY`، `SUPERSEDED`، `KEEP-AS-EVIDENCE` بگیرد و بقیه بسته شود.
6. تعریف RACI و stage gate مطابق فصل ۲۵۷؛ مالک واحد برای هر ۱۴ قلم V1.

**معیار پذیرش:** ADRها ادغام‌شده؛ سند مادر در مخزن؛ تعداد PRهای باز < ۱۵؛ هر قلم V1 مالک و معیار پذیرش مکتوب دارد.

**ریسک/پیش‌نیاز:** بزرگ‌ترین ریسک، تبدیل R0 به «یک دور مستندسازی دیگر» است. R0 حداکثر ۴ هفته و بدون کد محصول.

### R1 — هستهٔ مالی سمت سرور

**هدف:** دفترکل از «منطق مرورگر» به «قرارداد رخداد سمت سرور» منتقل شود؛ تنها راه رسیدن به دفتر قابل اعتماد.

**کارها:**
1. ساخت `finora_post_event(p_event jsonb)` با تراکنش واحد: اعتبارسنجی → تعادل → قفل دوره → شمارهٔ تراکنشی → درج voucher/lines/dimensions → رکورد audit → پاسخ idempotent.
2. افزودن `expected_version` به `finora_sync_records` (optimistic concurrency + خطای تعارض قابل‌فهم برای کاربر).
3. بستن شکاف INSERT: قفل درج فرزند زیر سند `posted` (امروز فقط UPDATE/DELETE قفل است).
4. اتصال `jePost` و `jeAutoPost` به RPC سرور از طریق `journal-rpc-repository-adapter` (PR212/PR207) و حذف مسیر نوشتن مستقیم.
5. پوشش رویدادهای گمشده: COGS، برگشت مستقل، تحصیل دارایی، تسعیر، تسویهٔ VAT، اختتامیه/افتتاحیه.
6. تست Postgres مستقل: تعادل، منفی، همزمانی دو نشست، rollback تزریقی، JWT واقعی، tenant isolation مالی.

**معیار پذیرش:** هر منبع دقیقاً یک سند متوازن؛ ابطال/اصلاح ردیابی‌پذیر؛ هیچ نوشتن دفترکل از کلاینت ممکن نباشد؛ تست همزمانی و rollback سبز.

**ریسک/پیش‌نیاز:** نیازمند مجوز جداگانهٔ اسکیما/RLS و یک محیط Supabase ایزوله (WP1/WP2)؛ بدون آن R1 فقط روی کاغذ پیش می‌رود.

### R2 — چرخهٔ اسناد تجاری

**هدف:** چرخهٔ سند از پیش‌نویس تا قطعی‌سازی، اصلاح و برگشت، اتمیک و قابل اثبات شود.

**کارها:**
1. تکمیل ADR-216: ذخیرهٔ اتمیک پیش‌نویس + قطعی‌سازی مستقل (C01 باز است).
2. مسیرهای `returnPostedPurchaseAsDraft` / `cancelPostedPurchasePilot` / `purchaseSaveSeamless` زیر ENFORCE اثبات شوند.
3. نوع رویداد مستقل `sale_return` و `purchase_return` + تطبیق انبار/بهای تمام‌شده.
4. تخصیص دریافت/پرداخت به فاکتور با تضمین سروری برابری تخصیص و دفترکل.
5. الزام تأیید بر اساس مبلغ/نقش (separation of duties) روی اسناد مالی.

**معیار پذیرش:** خرید→رسید→انبار→فروش→تسویه→دفتر→برگشت، سرتاسری و با rollback کامل خطا ردیابی شود.

**ریسک/پیش‌نیاز:** وابستگی سخت به R1؛ اجرای R2 قبل از R1 فقط بدهی فنی تولید می‌کند.

### R3 — خزانه، بانک، چک

**هدف:** خزانه از «ثبت رکورد» به «کنترل نقدینگی با سند» ارتقا یابد.

**کارها:**
1. حساب بانکی به‌عنوان master (نه نود تکراری در کدینگ)
2. چرخهٔ کامل چک: صدور/دریافت/خواباندن/وصول/برگشت/خرج/عودت با سند اختصاصی
3. ورود صورتحساب بانکی و مغایرت‌گیری با اقلام باز
4. پیش‌بینی جریان نقد و محدودیت‌ها
5. تنخواه با گردش سروری

**معیار پذیرش:** ماندهٔ هر حساب بانکی = دفترکل = صورتحساب بانکی پس از مغایرت‌گیری.

**ریسک/پیش‌نیاز:** صیاد و اتصال بین‌بانکی نیازمند دسترسی/قرارداد بیرونی است؛ تا آن زمان فقط مدل داده و ورود دستی.

### R4 — انبار و بهای تمام‌شده

**هدف:** موجودی و بهای تمام‌شده، پشتوانهٔ درست سود و زیان شود.

**کارها:**
1. لایهٔ ارزش‌گذاری (FIFO/میانگین متحرک) به‌جای یک میانگین ساده
2. انتقال بین انبار با سند متقارن
3. انبارگردانی با سند تعدیل و تأیید
4. COGS خودکار در لحظهٔ فروش
5. Kardex یکپارچه (PR221) و رفع P0 انبار

**معیار پذیرش:** ارزش موجودی + COGS = بهای خرید قابل ردیابی؛ Kardex با حرکت انبار و سند هم‌خوان.

**ریسک/پیش‌نیاز:** مهاجرت موجودی تاریخی؛ نیاز به پیش‌نمایش و rollback.

### R5 — Country Pack ایران

**هدف:** انطباق ایران از «چند نرخ در کد» به «بستهٔ قانون نسخه‌دار» تبدیل شود.

**کارها:**
1. `rule_package` با فیلدهای jurisdiction/effective_from/source/version/approved_by
2. خروج نرخ‌های Hardcode از `enterprise-iran-v2.js` و بارگذاری از بستهٔ قانون
3. VAT دوره‌ای: محاسبه، تسویه، اعتبار مالیاتی
4. صورتحساب الکترونیکی: شناسه یکتا، امضا، کلید، sandbox مؤدیان
5. چاپ رسمی/غیررسمی مطابق فصل ۴۶
6. بازبینی حسابدار متخصص ایرانی به‌عنوان gate

**معیار پذیرش:** هیچ نرخی در کد نباشد؛ تغییر قانون با نسخهٔ جدید بسته بدون انتشار کد ممکن باشد؛ sandbox مؤدیان سبز.

**ریسک/پیش‌نیاز:** **بزرگ‌ترین ریسک بیرونی:** دسترسی به sandbox و کلید مؤدیان و تأیید مشاور مالیاتی. بدون آن R5 نمی‌بندد.

### R6 — UX، IA و گزارش‌ها

**هدف:** IA تثبیت‌شده و گزارش قابل drill-down.

**کارها:**
1. اجرای کامل IA V2 (فاز B گرید اسناد شروع نشده)
2. drill-down مانده→سند→منبع و برگشت
3. گزارش‌ساز مدیریتی
4. جست‌وجوی فرمان سراسری
5. دسترس‌پذیری و RTL/تقویم/عدد مطابق فصل ۲۴۷

**معیار پذیرش:** هر عدد در هر گزارش تا سند منبع قابل ردیابی باشد؛ هیچ منوی «تزئینی» طبق قاعدهٔ IA.

**ریسک/پیش‌نیاز:** دام «منو به‌جای قابلیت» — سند صریحاً هشدار داده است.

### R7 — امنیت، هویت، حاکمیت داده

**هدف:** پایهٔ امنیتی و حاکمیت داده در سطح سازمانی.

**کارها:**
1. MFA برای نقش‌های حساس و SSO شرکتی
2. تفکیک وظایف و delegation زمان‌دار با دلیل
3. دفتر ممیزی تغییرناپذیر + نمایشگر who/when/before/after
4. retention و legal hold
5. جداسازی کامل شرکت فعال (PR133/137)
6. SBOM و secure SDLC در CI

**معیار پذیرش:** آزمون منفی مجوز، دو-کاربره، offboarding و نشت tenant سبز؛ ممیزی غیرقابل بازنویسی.

**ریسک/پیش‌نیاز:** تغییر Auth/RLS نیازمند مجوز جداگانه و پنجرهٔ انتشار کنترل‌شده.

### R8 — پذیرش و انتشار V1

**هدف:** پذیرش مستقل و انتشار ۱٫۰.

**کارها:**
1. acceptance matrix فصل ۲۵۹ با دادهٔ طلایی
2. بازیابی واقعی بکاپ و rehearsal برگشت
3. پرینتر واقعی و چاپ مرجع امضاشده
4. E2E چندکاربره/چندشرکتی و همزمانی
5. cutover و hypercare با برنامهٔ فصل ۲۵۶

**معیار پذیرش:** همهٔ gateهای G01–G20 سبز، P0 صفر، P1های باقی‌مانده صریح و امضاشده.

**ریسک/پیش‌نیاز:** CI ≠ پذیرش مالک؛ درس تکرارشدهٔ همین مخزن.

### R9 — خارج از V1 (Vision/Industry)

**هدف:** چشم‌انداز بلندمدت با انضباط معماری.

**کارها:**
1. Industry Cloud فقط با Certified Extension Model و پس از V1
2. AI با Human-in-the-loop و Model Risk
3. Autonomous Enterprise صرفاً به‌عنوان نقشهٔ بلوغ، نه تعهد

**معیار پذیرش:** هر بسته مستقل، قابل نصب، قابل حذف و با تست انطباق خودش.

**ریسک/پیش‌نیاز:** دامنهٔ نامحدود؛ سند خودش هشدار داده که اجرای یک‌بارهٔ ۲۶۰ فصل شکست می‌خورد.

---

## ۶) جدول تطبیق کامل ۲۶۰ فصل

ستون «وضعیت»: **A** پیاده‌سازی‌شده و قابل استفاده · **B** ناقص یا فقط کلاینت · **C** اسکلت/طراحی · **D** موجود نیست · **Z** فصل فرایندی (خروجی‌اش سند است).

| فصل | عنوان | دامنه | وضعیت | ٪ | فاز |
|---|---|---|---|---|---|
| ۱ | معرفی محصول Finora | معماری و پلتفرم | Z | ۹۰ | — |
| ۲ | اهداف و فلسفه ساخت | معماری و پلتفرم | Z | ۸۰ | R0 |
| ۳ | مدل مدیریت پروژه | معماری و پلتفرم | B | ۶۵ | R0 |
| ۴ | اصول معماری نرم‌افزار | معماری و پلتفرم | B | ۵۵ | R0 |
| ۵ | معماری کلان Finora | معماری و پلتفرم | B | ۵۵ | R0 |
| ۶ | منوها و ساختار Navigation | UX و ناوبری | A | ۸۵ | R6 |
| ۷ | ماژول داشبورد | UX و ناوبری | B | ۶۰ | R6 |
| ۸ | کاربران و دسترسی‌ها | امنیت و هویت | B | ۶۵ | R7 |
| ۹ | تنظیمات سازمان | معماری و پلتفرم | A | ۸۰ | R6 |
| ۱۰ | اشخاص و طرف‌حساب‌ها | بازرگانی و تدارکات | A | ۸۵ | R2 |
| ۱۱ | کالا و خدمات | بازرگانی و تدارکات | A | ۸۵ | R2 |
| ۱۲ | ماژول انبار | انبار و لجستیک | B | ۶۰ | R4 |
| ۱۳ | ماژول فروش | بازرگانی و تدارکات | B | ۶۵ | R2 |
| ۱۴ | موتور فاکتور | بازرگانی و تدارکات | B | ۷۰ | R2 |
| ۱۵ | اسناد و هوش مصنوعی پردازش | اسناد، آرشیو و گردش کار | C | ۲۵ | R9 |
| ۱۶ | موتور قوانین/مالیات/VAT | مالیات و انطباق ایران | C | ۳۵ | R5 |
| ۱۷ | سامانه مؤدیان و صورتحساب الکترونیکی | مالیات و انطباق ایران | D | ۵ | R5 |
| ۱۸ | خرید دولتی، مناقصه، ستاد | بازرگانی و تدارکات | D | ۰ | R9 |
| ۱۹ | قرارداد، تعهد، دریافت/پرداخت عملیاتی | خزانه و بانک | B | ۵۵ | R3 |
| ۲۰ | خزانه‌داری، بانک، چک، نقدینگی | خزانه و بانک | B | ۵۵ | R3 |
| ۲۱ | حسابداری، دفتر کل، موتور ثبت | حسابداری و دفترکل | B | ۶۵ | R1 |
| ۲۲ | کالا، انبار، زنجیره تأمین | انبار و لجستیک | B | ۵۵ | R4 |
| ۲۳ | خرید، تأمین‌کننده، سفارش خرید | بازرگانی و تدارکات | B | ۴۵ | R9 |
| ۲۴ | CRM و ارتباط با مشتری | CRM و تجربه مشتری | C | ۱۰ | R9 |
| ۲۵ | Finora AI و دستیار سازمانی | AI و اتوماسیون هوشمند | C | ۵ | R9 |
| ۲۶ | داشبورد مدیریتی، BI، گزارش‌ساز | گزارش، BI و تحلیل | B | ۵۰ | R6 |
| ۲۷ | امنیت سازمانی، Audit | امنیت و هویت | B | ۴۵ | R7 |
| ۲۸ | معماری فنی نهایی | معماری و پلتفرم | B | ۵۰ | R0 |
| ۲۹ | طراحی تجربه کاربری کامل | UX و ناوبری | B | ۵۵ | R6 |
| ۳۰ | برنامه اجرایی و نقشه راه | فرایند و گردش کار | Z | ۷۰ | R0 |
| ۳۱ | موتور مالیاتی ایران و مؤدیان | مالیات و انطباق ایران | C | ۲۵ | R5 |
| ۳۲ | اسناد، بایگانی، مکاتبات، امضا | اسناد، آرشیو و گردش کار | A | ۷۵ | R6 |
| ۳۳ | خزانه‌داری و نقدینگی هوشمند | خزانه و بانک | B | ۵۵ | R3 |
| ۳۴ | چرخه عمر قراردادها | پیمان، پروژه و حقوقی | B | ۵۰ | R9 |
| ۳۵ | منابع انسانی، حقوق، حضور و غیاب | منابع انسانی و حقوق | B | ۴۰ | R9 |
| ۳۶ | CRM پیشرفته و قیف فروش | CRM و تجربه مشتری | C | ۸ | R9 |
| ۳۷ | خرید، تدارکات، مناقصه | بازرگانی و تدارکات | D | ۱۰ | R9 |
| ۳۸ | انبار، ردیابی، بارکد، RFID | انبار و لجستیک | C | ۲۰ | R9 |
| ۳۹ | تولید، BOM، MRP | تولید و MES | C | ۵ | R9 |
| ۴۰ | BI و انبار داده | گزارش، BI و تحلیل | C | ۲۵ | R6 |
| ۴۱ | معماری AI، RAG، Agent | AI و اتوماسیون هوشمند | C | ۵ | R9 |
| ۴۲ | معماری فنی، Backend/DB/API | معماری و پلتفرم | B | ۴۰ | R1 |
| ۴۳ | UX نهایی، Design System | UX و ناوبری | B | ۵۰ | R6 |
| ۴۴ | برنامه اجرایی، MVP، GitHub Workflow | فرایند و گردش کار | Z | ۷۰ | R0 |
| ۴۵ | هسته مالی و حسابداری اجرایی | حسابداری و دفترکل | B | ۶۵ | R1 |
| ۴۶ | انطباق مالیاتی، مؤدیان، کلید امنیتی | مالیات و انطباق ایران | C | ۲۵ | R5 |
| ۴۷ | اسناد، OCR، PDF/Excel، استخراج | اسناد، آرشیو و گردش کار | C | ۳۰ | R9 |
| ۴۸ | گردش کار، کارتابل، تأییدها | فرایند و گردش کار | A | ۷۵ | R2 |
| ۴۹ | HR پیشرفته، بیمه، مالیات حقوق | منابع انسانی و حقوق | B | ۳۵ | R9 |
| ۵۰ | CRM، تیکتینگ، خدمات پس از فروش | CRM و تجربه مشتری | C | ۸ | R9 |
| ۵۱ | خرید و زنجیره تأمین | بازرگانی و تدارکات | D | ۱۰ | R9 |
| ۵۲ | قرارداد، ریسک حقوقی، الحاقیه | پیمان، پروژه و حقوقی | B | ۴۵ | R9 |
| ۵۳ | پروژه، صورت‌وضعیت، سودآوری | پیمان، پروژه و حقوقی | B | ۵۵ | R2 |
| ۵۴ | تولید، MRP، کیفیت | تولید و MES | C | ۵ | R9 |
| ۵۵ | انبار و لجستیک پیشرفته | انبار و لجستیک | C | ۲۰ | R9 |
| ۵۶ | BI، KPI، تحلیل پیش‌بینانه | گزارش، BI و تحلیل | C | ۲۵ | R6 |
| ۵۷ | امنیت، هویت، رمزنگاری، API | امنیت و هویت | B | ۴۵ | R7 |
| ۵۸ | معماری Production، CI/CD، Cloud | معماری و پلتفرم | B | ۴۵ | R0 |
| ۵۹ | UX، منوها، Wireframe | UX و ناوبری | B | ۵۵ | R6 |
| ۶۰ | برنامه اجرایی، Sprint، نقش Codex | فرایند و گردش کار | Z | ۷۰ | R0 |
| ۶۱ | دیتامدل جامع، MDM، ER | معماری و پلتفرم | B | ۴۵ | R1 |
| ۶۲ | موتور مالی جامع، چندشرکتی، بودجه | حسابداری و دفترکل | B | ۵۵ | R1 |
| ۶۳ | موتور قوانین مالیاتی، Tax Engine | مالیات و انطباق ایران | C | ۲۵ | R5 |
| ۶۴ | اسناد، آرشیو، OCR، اتصال به فرایند | اسناد، آرشیو و گردش کار | C | ۳۰ | R9 |
| ۶۵ | BPM، فرم‌ساز، Approval Engine | فرایند و گردش کار | A | ۷۵ | R2 |
| ۶۶ | HR پیشرفته، ارزیابی، حقوق | منابع انسانی و حقوق | B | ۳۵ | R9 |
| ۶۷ | CRM، بازاریابی، باشگاه مشتریان | CRM و تجربه مشتری | C | ۸ | R9 |
| ۶۸ | خرید، مناقصه، ارزیابی تأمین‌کننده | بازرگانی و تدارکات | D | ۱۰ | R9 |
| ۶۹ | انبار، بارکد، سریال، حمل‌ونقل | انبار و لجستیک | C | ۲۰ | R9 |
| ۷۰ | تولید، دستور ساخت، کیفیت | تولید و MES | C | ۵ | R9 |
| ۷۱ | پروژه سازمانی، EPM | پیمان، پروژه و حقوقی | B | ۴۵ | R9 |
| ۷۲ | قرارداد، SLA، ریسک | پیمان، پروژه و حقوقی | B | ۴۵ | R9 |
| ۷۳ | BI سازمانی، KPI Engine | گزارش، BI و تحلیل | C | ۲۵ | R6 |
| ۷۴ | امنیت، SSO، Audit، چارچوب سایبری | امنیت و هویت | B | ۴۵ | R7 |
| ۷۵ | معماری Microservices/EDA | معماری و پلتفرم | C | ۳۰ | R0 |
| ۷۶ | UX Enterprise، Mobile | UX و ناوبری | B | ۵۰ | R6 |
| ۷۷ | QA Framework، تست خودکار، UAT | کیفیت و پذیرش | A | ۷۵ | R8 |
| ۷۸ | استقرار، مهاجرت، آموزش، SLA | عملیات و استقرار | C | ۲۵ | R8 |
| ۷۹ | مدیریت محصول، License، Marketplace | تجاری و لایسنس | B | ۵۵ | R7 |
| ۸۰ | مدل کسب‌وکار، SaaS، Go-To-Market | تجاری و لایسنس | C | ۱۵ | R8 |
| ۸۱ | استانداردها، Compliance، حاکمیت | مالیات و انطباق ایران | C | ۲۰ | R7 |
| ۸۲ | MDM، حاکمیت داده، Lineage | داده و حاکمیت داده | C | ۲۵ | R7 |
| ۸۳ | اتوماسیون فرایند، Workflow | فرایند و گردش کار | A | ۷۰ | R2 |
| ۸۴ | ارتباطات سازمانی، پیام‌رسان | همکاری سازمانی (خارج از V1) | C | ۱۰ | R9 |
| ۸۵ | AI Platform، RAG، AI Governance | AI و اتوماسیون هوشمند | C | ۵ | R9 |
| ۸۶ | جهانی‌سازی، چندارزی، چندکشوری | معماری و پلتفرم | B | ۴۵ | R5 |
| ۸۷ | زیرساخت ابری، HA، DR | عملیات و استقرار | C | ۲۵ | R7 |
| ۸۸ | اکوسیستم توسعه‌دهنده، API، SDK | پلتفرم و اکوسیستم | C | ۱۰ | R9 |
| ۸۹ | Industry Cloud، بسته‌های صنعتی | پلتفرم و اکوسیستم | C | ۱۰ | R9 |
| ۹۰ | UX Platform، Accessibility | UX و ناوبری | C | ۳۰ | R6 |
| ۹۱ | Zero Trust، IAM، PAM | امنیت و هویت | C | ۳۰ | R7 |
| ۹۲ | مالی خود Finora، Billing SaaS | تجاری و لایسنس | C | ۱۰ | R9 |
| ۹۳ | HR Platform فینورا | منابع انسانی و حقوق | C | ۱۵ | R9 |
| ۹۴ | زنجیره تأمین، Sourcing | بازرگانی و تدارکات | C | ۱۲ | R9 |
| ۹۵ | MES، کارخانه هوشمند | تولید و MES | C | ۵ | R9 |
| ۹۶ | PPM، PMO | پیمان، پروژه و حقوقی | C | ۱۵ | R9 |
| ۹۷ | EAM، نگهداری دارایی | دارایی ثابت | C | ۲۰ | R9 |
| ۹۸ | CX Platform، Customer 360 | CRM و تجربه مشتری | C | ۱۰ | R9 |
| ۹۹ | CLM، امضای دیجیتال | پیمان، پروژه و حقوقی | C | ۳۰ | R9 |
| ۱۰۰ | Enterprise Knowledge Graph | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۰۱ | دولت الکترونیک و Citizen Platform | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۰۲ | سلامت دیجیتال و Healthcare Platform | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۰۳ | آموزش و دانشگاه دیجیتال | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۰۴ | رسانه، محتوا و Digital Experience | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۰۵ | همکاری و Digital Workplace | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۰۶ | حاکمیت داده، MDM، Data Fabric | داده و حاکمیت داده | C | ۱۸ | R7 |
| ۱۰۷ | BI و Decision Intelligence | گزارش، BI و تحلیل | C | ۱۸ | R6 |
| ۱۰۸ | AI Platform و MLOps | AI و اتوماسیون هوشمند | C | ۸ | R9 |
| ۱۰۹ | امنیت سایبری و Zero Trust | امنیت و هویت | C | ۱۲ | R7 |
| ۱۱۰ | زیرساخت ابری سازمانی | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۱۱ | معماری Enterprise و EDA | معماری و پلتفرم | C | ۱۲ | R0 |
| ۱۱۲ | UX سازمانی و Omnichannel | UX و ناوبری | C | ۱۵ | R6 |
| ۱۱۳ | Quality Engineering و تست سازمانی | کیفیت و پذیرش | C | ۳۰ | R8 |
| ۱۱۴ | مدیریت محصول سازمانی | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۱۵ | EPM و Portfolio Management | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۱۶ | CLM و Legal Operations | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۱۷ | Supply Chain Intelligence | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۱۸ | تولید هوشمند و MES | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۱۹ | انرژی، ESG و پایداری | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۰ | نوآوری و R&D Intelligence | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۱ | مدیریت دانش و Enterprise Search | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۲ | LMS و Skill Intelligence | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۳ | CX و CDP | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۴ | Intelligent Finance و FP&A | چشم‌انداز سازمانی (خارج از V1) | C | ۱۵ | R9 |
| ۱۲۵ | Intelligent HR | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۶ | Enterprise Governance | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۷ | Cyber Security Intelligence | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۸ | Cloud Intelligence | دامنهٔ تخصصی (خارج از V1) | D | ۳ | خارج از V1 |
| ۱۲۹ | Data Intelligence/Lakehouse | داده و حاکمیت داده | C | ۱۰ | R7 |
| ۱۳۰ | BI نسل آینده و Predictive Analytics | گزارش، BI و تحلیل | C | ۱۰ | R6 |
| ۱۳۱ | Enterprise AI Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۳۲ | Autonomous Enterprise / Enterprise OS | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۳۳ | برنامه اجرایی، Phasing، تیم‌ها | Vision/Autonomous (خارج از V1) | C | ۳۵ | R0 |
| ۱۳۴ | مدل کسب‌وکار، Pricing، Ecosystem | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۳۵ | استانداردهای نهایی، Governance | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۳۶ | شروع عملیاتی، Repository، Backlog | Vision/Autonomous (خارج از V1) | C | ۲۵ | R0 |
| ۱۳۷ | Platform Foundation (Multi-Tenant، Identity، Gateway) | Vision/Autonomous (خارج از V1) | C | ۲۰ | R1 |
| ۱۳۸ | Data Foundation و Lakehouse | Vision/Autonomous (خارج از V1) | C | ۱۵ | R7 |
| ۱۳۹ | Security Foundation و Zero Trust | Vision/Autonomous (خارج از V1) | C | ۱۵ | R7 |
| ۱۴۰ | AI Foundation و Model Gateway | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۴۱ | Finance Core / Accounting Engine | Vision/Autonomous (خارج از V1) | C | ۳۰ | R1 |
| ۱۴۲ | Customer Intelligence Core (CRM) | Vision/Autonomous (خارج از V1) | C | ۵ | R9 |
| ۱۴۳ | Workforce Intelligence Core (HR/Payroll) | Vision/Autonomous (خارج از V1) | C | ۱۵ | R9 |
| ۱۴۴ | Supply Chain Intelligence Core | Vision/Autonomous (خارج از V1) | C | ۸ | R9 |
| ۱۴۵ | Manufacturing Intelligence Core | Vision/Autonomous (خارج از V1) | C | ۳ | R9 |
| ۱۴۶ | Asset Intelligence Core | Vision/Autonomous (خارج از V1) | C | ۱۵ | R9 |
| ۱۴۷ | Project & Portfolio Intelligence Core | Vision/Autonomous (خارج از V1) | C | ۱۲ | R9 |
| ۱۴۸ | Workflow & Automation Core | Vision/Autonomous (خارج از V1) | C | ۲۵ | R2 |
| ۱۴۹ | Knowledge Intelligence Core | Vision/Autonomous (خارج از V1) | C | ۵ | R9 |
| ۱۵۰ | Enterprise OS Release Architecture | Vision/Autonomous (خارج از V1) | C | ۱۰ | R8 |
| ۱۵۱ | Autonomous Enterprise Evolution | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۵۲ | Intelligence Control Tower | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۵۳ | Simulation Platform و What-If | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۵۴ | AI Governance و Model Risk | Vision/Autonomous (خارج از V1) | C | ۵ | R9 |
| ۱۵۵ | Cyber Intelligence Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۵۶ | Data Intelligence Evolution | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۵۷ | Integration Intelligence Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۵۸ | Marketplace & Ecosystem | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۵۹ | Digital Experience Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۰ | Knowledge Economy | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۱ | Globalization Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۲ | Industry Intelligence Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۳ | Sustainability Intelligence | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۴ | Trust Intelligence | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۵ | Financial Intelligence Evolution (Autonomous CFO) | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۶ | Customer Intelligence Evolution | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۷ | Workforce Intelligence Evolution | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۸ | Operations Intelligence Evolution | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۶۹ | Manufacturing Intelligence Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۰ | Supply Chain Intelligence Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۱ | Asset Intelligence Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۲ | Knowledge Graph Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۳ | Autonomous Governance | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۴ | Ecosystem Intelligence | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۵ | Strategy Platform (AI CEO) | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۶ | Risk & Resilience Platform | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۷ | Legal & Regulatory Intelligence | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۸ | Quality & Excellence Intelligence | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۷۹ | Innovation & R&D Intelligence | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۰ | Sustainability & ESG Intelligence | Vision/Autonomous (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۱ | Banking Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۲ | Insurance Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۳ | Healthcare Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۴ | Manufacturing Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۵ | Retail & Commerce Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۶ | Telecom Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۷ | Energy & Utilities Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۸ | Transportation & Logistics Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۸۹ | Construction & Real Estate Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۰ | Government & Public Sector Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۱ | Education Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۲ | Agriculture & AgriFood Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۳ | Hospitality & Travel Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۴ | Automotive & Mobility Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۵ | Aerospace & Aviation Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۶ | Pharmaceutical & Life Sciences Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۷ | Food & Beverage Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۸ | Mining & Metals Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۱۹۹ | Oil & Gas Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۰ | Chemicals Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۱ | Media & Entertainment Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۲ | Professional Services Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۳ | Legal Services Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۴ | Accounting & Audit Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۵ | Nonprofit & NGO Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۶ | Sports & Venue Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۷ | Smart City Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۸ | Defense & Mission Operations Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۰۹ | Ports & Maritime Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۰ | Rail & Transit Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۱ | Postal & Parcel Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۲ | Waste & Environmental Services Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۳ | Water & Wastewater Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۴ | Renewable Energy Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۵ | Data Center & Cloud Infrastructure Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۶ | Semiconductor & High-Tech Manufacturing Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۷ | Electronics & Device Lifecycle Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۸ | Fashion & Apparel Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۱۹ | Luxury & Consumer Goods Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۰ | Wholesale & Distribution Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۱ | Franchise & Multi-Unit Operations Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۲ | Security Services Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۳ | Facilities & Integrated Workplace Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۴ | Humanitarian & Disaster Response Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۵ | Scientific Research & Laboratory Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۶ | Marketplace & Platform Business Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۷ | Subscription & Digital Services Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۸ | Cybersecurity Operations Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۲۹ | Enterprise Holding & Conglomerate Cloud | Industry Cloud (خارج از V1) | D | ۰ | خارج از V1 |
| ۲۳۰ | Industry Cloud Composition & Reference Architecture | Industry Cloud (خارج از V1) | C | ۱۲ | R9 |
| ۲۳۱ | Global Accounting Standards & Digital Reporting (IFRS/XBRL) | مالیات و انطباق ایران | D | ۵ | R9 |
| ۲۳۲ | Global Tax & E-Invoicing Compliance Platform | مالیات و انطباق ایران | C | ۲۰ | R5 |
| ۲۳۳ | Regulatory Knowledge Graph & Rules Lifecycle | مالیات و انطباق ایران | D | ۵ | R5 |
| ۲۳۴ | Privacy, Data Residency & Records of Processing | مالیات و انطباق ایران | C | ۱۵ | R7 |
| ۲۳۵ | Financial Crime, KYC/KYB, AML/CFT & Sanctions | مالیات و انطباق ایران | D | ۰ | خارج از V1 |
| ۲۳۶ | Payments, Open Banking & ISO 20022 | خزانه و بانک | D | ۰ | R9 |
| ۲۳۷ | Internal Controls, GRC & Continuous Audit | انطباق و کنترل داخلی | C | ۱۵ | R7 |
| ۲۳۸ | Electronic Records, e-Signature, Legal Hold | اسناد، آرشیو و گردش کار | C | ۱۵ | R7 |
| ۲۳۹ | Global Payroll, Labor & Social Insurance | منابع انسانی و حقوق | B | ۳۵ | R9 |
| ۲۴۰ | Consolidation, Intercompany, FX & Transfer Pricing | گروه و تلفیق | C | ۱۵ | R9 |
| ۲۴۱ | Financial Instruments, Revenue, Leases & Impairment | حسابداری و دفترکل | D | ۵ | R9 |
| ۲۴۲ | Subledger, Ledger Integrity, Reconciliation & Close | حسابداری و دفترکل | C | ۳۵ | R1 |
| ۲۴۳ | Treasury, Liquidity, Market Risk & Hedging | خزانه و بانک | C | ۲۰ | R3 |
| ۲۴۴ | Responsible AI, Model Risk & Human Authority | AI و اتوماسیون هوشمند | D | ۵ | R9 |
| ۲۴۵ | Secure SDLC, Software Supply Chain & SBOM | امنیت و هویت | C | ۳۵ | R7 |
| ۲۴۶ | Operational Resilience, BCP/DR, DORA & NIS2 | عملیات و استقرار | C | ۲۰ | R7 |
| ۲۴۷ | Accessibility, Internationalization & Inclusive UX | UX و ناوبری | C | ۳۰ | R6 |
| ۲۴۸ | Data Governance, Lineage, MDM, XBRL & Retention | داده و حاکمیت داده | C | ۱۵ | R7 |
| ۲۴۹ | Conformance Testing, Certification & Evidence Packs | کیفیت و پذیرش | C | ۳۰ | R8 |
| ۲۵۰ | Deployment, Tenant Isolation, Sovereignty & Packaging | پلتفرم و اکوسیستم | B | ۴۵ | R7 |
| ۲۵۱ | Version 1 Product Boundary & Release Definition | حاکمیت V1 (فصل‌های ۲۵۱–۲۶۰) | C | ۳۰ | R0 |
| ۲۵۲ | Canonical Domain Model & Accounting Event Contract | حاکمیت V1 (فصل‌های ۲۵۱–۲۶۰) | C | ۳۰ | R1 |
| ۲۵۳ | API/Event Contract Governance & Compatibility | حاکمیت V1 (فصل‌های ۲۵۱–۲۶۰) | D | ۱۰ | R9 |
| ۲۵۴ | Migration, Reconciliation & Opening Balance Assurance | حاکمیت V1 (فصل‌های ۲۵۱–۲۶۰) | C | ۳۰ | R8 |
| ۲۵۵ | Observability, SRE, FinOps & Capacity | عملیات و استقرار | D | ۱۰ | R7 |
| ۲۵۶ | Support, Incident, Problem, Change & Success | عملیات و استقرار | C | ۲۰ | R8 |
| ۲۵۷ | Implementation Method, RACI, Stage Gates | حاکمیت V1 (فصل‌های ۲۵۱–۲۶۰) | B | ۵۵ | R0 |
| ۲۵۸ | Commercial, Licensing, DPA, SLA & Contracts | تجاری و لایسنس | C | ۲۰ | R8 |
| ۲۵۹ | Acceptance Matrix, Go-Live & Independent Assurance | حاکمیت V1 (فصل‌های ۲۵۱–۲۶۰) | C | ۲۵ | R8 |
| ۲۶۰ | Product Constitution & Final Reference Roadmap | حاکمیت V1 (فصل‌های ۲۵۱–۲۶۰) | C | ۲۵ | R0 |

### توزیع وضعیت و درصد به تفکیک دامنه

| دامنه | تعداد فصل | میانگین تکمیل |
|---|---|---|
| Industry Cloud (خارج از V1) | ۵۰ | ۰.۲٪ |
| دامنهٔ تخصصی (خارج از V1) | ۲۱ | ۳.۰٪ |
| Vision/Autonomous (خارج از V1) | ۵۰ | ۴.۹٪ |
| تولید و MES | ۴ | ۵.۰٪ |
| AI و اتوماسیون هوشمند | ۵ | ۵.۶٪ |
| CRM و تجربه مشتری | ۵ | ۸.۸٪ |
| همکاری سازمانی (خارج از V1) | ۱ | ۱۰.۰٪ |
| چشم‌انداز سازمانی (خارج از V1) | ۱ | ۱۵.۰٪ |
| انطباق و کنترل داخلی | ۱ | ۱۵.۰٪ |
| گروه و تلفیق | ۱ | ۱۵.۰٪ |
| مالیات و انطباق ایران | ۱۱ | ۱۶.۴٪ |
| داده و حاکمیت داده | ۴ | ۱۷.۰٪ |
| عملیات و استقرار | ۵ | ۲۰.۰٪ |
| دارایی ثابت | ۱ | ۲۰.۰٪ |
| پلتفرم و اکوسیستم | ۳ | ۲۱.۷٪ |
| تجاری و لایسنس | ۴ | ۲۵.۰٪ |
| گزارش، BI و تحلیل | ۶ | ۲۵.۵٪ |
| حاکمیت V1 (فصل‌های ۲۵۱–۲۶۰) | ۷ | ۲۹.۳٪ |
| منابع انسانی و حقوق | ۵ | ۳۲.۰٪ |
| انبار و لجستیک | ۵ | ۳۵.۰٪ |
| اسناد، آرشیو و گردش کار | ۵ | ۳۵.۰٪ |
| خزانه و بانک | ۵ | ۳۷.۰٪ |
| بازرگانی و تدارکات | ۱۰ | ۳۹.۲٪ |
| امنیت و هویت | ۷ | ۳۹.۶٪ |
| پیمان، پروژه و حقوقی | ۷ | ۴۰.۷٪ |
| حسابداری و دفترکل | ۵ | ۴۵.۰٪ |
| کیفیت و پذیرش | ۳ | ۴۵.۰٪ |
| UX و ناوبری | ۹ | ۴۷.۸٪ |
| معماری و پلتفرم | ۱۳ | ۵۳.۲٪ |
| فرایند و گردش کار | ۶ | ۷۱.۷٪ |

توزیع وضعیت در کل ۲۶۰ فصل: A=۹ · B=۴۱ · C=۸۸ · D=۱۱۷ · Z=۵. کم بودن A طبیعی است: سند مادر قابلیت‌های «سازمانی/چندکشوری» را توصیف می‌کند و کد امروز یک محصول تک‌کشوری است.

---

## ۷) gateهای پذیرش (فصل ۲۵۹) — چیزی که «۱۰۰٪» را اثبات می‌کند

هیچ فازی «تمام‌شده» اعلام نمی‌شود مگر شاهدِ قابل‌بازبینی این جدول را تولید کند. ترتیب وضعیت‌ها در نقشه‌راه رسمی قابل جمع‌شدن نیست: `UNVERIFIED → REPRODUCED → IMPLEMENTED → CONTROLLED-QA-PASSED → AUTHENTICATED-E2E-PASSED → RELEASED → OWNER-ACCEPTED`.

| gate | موضوع | شرط عبور | فاز |
|---|---|---|---|
| G01 | تعادل دوبل | برای ۱۰۰٪ رویدادهای R1–R4، debit = credit در سطح سند و در سطح دوره | R1 |
| G02 | یکتایی و idempotency | ارسال دوبارهٔ همان رخداد، سند دوم نسازد؛ شمارهٔ سند در دو نشست هم‌زمان تکراری نشود | R1 |
| G03 | عدم تغییر سابقه | هیچ UPDATE/DELETE/INSERT روی سند `posted` و فرزندانش از کلاینت یا JWT محدود ممکن نباشد | R1 |
| G04 | قفل دوره | سند در دورهٔ بسته رد شود؛ افتتاحیه/اختتامیه درست ساخته شود | R1 |
| G05 | اتمیسیته | خطای تزریقی وسط ثبت، هیچ رکورد نیمه‌کاره (سند/شمارهٔ/audit) باقی نگذارد | R1 |
| G06 | جداسازی tenant | دو شرکت/دو کاربر نتوانند داده مالی هم را بخوانند یا تغییر دهند | R7 |
| G07 | چرخهٔ سند | پیش‌نویس→قطعی→ابطال→اصلاح→برگشت، همه با پیوند شواهد و بدون حذف فیزیکی | R2 |
| G08 | تسویه | تخصیص دریافت/پرداخت با ماندهٔ فاکتور و دفترکل سه‌طرفه برابر باشد | R2 |
| G09 | موجودی | موجودی + COGS = بهای خرید قابل ردیابی؛ Kardex با حرکت و سند هم‌خوان | R4 |
| G10 | بانک | پس از مغایرت‌گیری، ماندهٔ بانک = دفترکل = صورتحساب | R3 |
| G11 | قانون نسخه‌دار | هیچ نرخ/سقف/فرمول قانونی در کد نباشد؛ تغییر قانون بدون انتشار کد ممکن باشد | R5 |
| G12 | مؤدیان | صورتحساب الکترونیکی در sandbox با شناسهٔ یکتا و امضا پذیرفته شود | R5 |
| G13 | گزارش | هر عدد در تراز/صورت‌های مالی تا سند و سند منبع drill-down شود | R6 |
| G14 | دسترس‌پذیری | WCAG 2.2 AA روی مسیرهای اصلی خرید/فروش/سند/گزارش | R6 |
| G15 | امنیت | آزمون منفی مجوز + دو-کاربره + offboarding + بازبینی ۱۳۸ تابع SECURITY DEFINER | R7 |
| G16 | پشتیبان | بازیابی واقعی روی محیط ایزوله با تاریخ و شاهد، نه ادعا | R8 |
| G17 | چاپ | چاپ رسمی/غیررسمی روی پرینتر واقعی با نمونهٔ امضاشده | R8 |
| G18 | مهاجرت | دادهٔ طلایی: تراز افتتاحیه، تطبیق مانده‌های قدیمی، rollback آزمایش‌شده | R8 |
| G19 | کارایی | ۱۰۰۰+ گزینه در انتخابگر، ۱۰۰۰+ سند در دوره، بدون افت قابل‌سنجش | R8 |
| G20 | پذیرش مالک | امضای مالک روی acceptance matrix و فهرست صریح P1های باقی‌مانده | R8 |

---

## ۸) ۱۲ اقدام بعدی (به ترتیب اولویت، همین هفته)

| # | اقدام | تعریف تمام‌شدن | چرا حالا | فاز |
|---|---|---|---|---|
| ۱ | ثبت سند ۲۶۰ فصلی در مخزن | `docs/master-spec/` + SHA-256 در `PROJECT_STATE.md` | پایان ابهام «سند گمشده» و مبنای تطبیق | R0 |
| ۲ | صدور ADR-001 (مرز V1) و ADR-002 (قرارداد رخداد) | دو فایل کوتاه و امضاشده | هر کار بعدی به یکی از این دو ارجاع می‌دهد | R0 |
| ۳ | پاک‌سازی ۶۹ PR باز | برچسب سه‌گانه و بستن ≥۵۰ مورد | کاهش ریسک ادغام و از دست رفتن کار | R0 |
| ۴ | انتخاب یک PR مالی به‌عنوان مسیر رسمی | WP1/WP2 یا ENFORCE؛ یک انتخاب، بقیه بسته | پایان موازی‌کاری حل‌نشده | R0 |
| ۵ | پیاده‌سازی `finora_post_event` در محیط ایزوله | migration + تست SQL | شروع R1 با شاهد واقعی | R1 |
| ۶ | افزودن `expected_version` به sync | migration + تست تعارض | رفع ریسک overwrite هم‌زمان (P0) | R1 |
| ۷ | قفل INSERT فرزندان سند قطعی | trigger + تست منفی | بستن P0 شناخته‌شدهٔ فاز صفر | R1 |
| ۸ | خروج نرخ‌های مالیاتی از کد | `rule_package` + بارگذاری از داده | انطباق با قاعدهٔ ۲ سند | R5 |
| ۹ | تکمیل C01 (Save اتمیک + Finalize مستقل) | PR مستقل با شاهد | بستن آخرین حلقهٔ draft-first | R2 |
| ۱۰ | رفع P0 انبار و Kardex (PR221/240) | شاهد سبز روی main | پیش‌نیاز COGS و تراز موجودی | R4 |
| ۱۱ | استقرار audit viewer | صفحهٔ who/when/before-after | الزام V1 و پیش‌نیاز پذیرش | R7 |
| ۱۲ | اجرای بازیابی واقعی بکاپ | شاهد تاریخ‌دار در محیط ایزوله | G16 و شرط cutover | R8 |

---

## ۹) ریسک‌ها و ممنوعیت‌های صریح

| # | ریسک/ممنوعیت | منبع | کنترل |
|---|---|---|---|
| ۱ | اجرای یک‌بارهٔ ۲۶۰ فصل → دامنهٔ نامحدود و تأخیر مزمن | بلوک ۰ سند | فقط مرز V1؛ بقیه در R9 و مشروط به V1 |
| ۲ | افزودن منو به‌جای قابلیت | فصل ۶ و IA V2 | قاعدهٔ «no fake menu» در هر PR |
| ۳ | تغییر مستقیم دفترکل توسط سرویس دامنه | قاعدهٔ ۳ سند | تنها `finora_post_event` مجاز؛ بازبینی PR |
| ۴ | Hardcode قانون/نرخ | قاعدهٔ ۲ سند | تست CI که حضور عدد قانونی در `js/` را رد کند |
| ۵ | ادعای پذیرش بر پایهٔ CI سبز | فصل ۲۵۹ + تجربهٔ همین مخزن | تفکیک اجباری RELEASED از OWNER-ACCEPTED |
| ۶ | بکاپ بدون بازیابی اثبات‌شده | فصل ۲۴۵ و ۲۵۴ | G16 قبل از هر cutover |
| ۷ | انبار شاخه‌های حل‌نشده (۶۹ PR) | وضعیت گیت‌هاب | R0: برچسب سه‌گانه و بستن |
| ۸ | وابستگی به دسترسی بیرونی (مؤدیان، صیاد، بانک) | فصل ۴۶/۲۴۳ | مدل داده و sandbox-first؛ بدون ادعای انطباق |
| ۹ | AI بدون اختیار انسانی | قاعدهٔ ۵ سند | AI فقط پیشنهاد؛ ثبت override و confidence |
| ۱۰ | تکرار مستندسازی به‌جای ساخت | تاریخچهٔ ۷ نقشهٔ راه | R0 حداکثر ۴ هفته و بدون کد محصول |

---

## پیوست الف — دستور کار ۹۰ روزه (مدل سرپرست + کارگر محدود)

طبق مدل اجرایی پذیرفته‌شده در `PROJECT_STATE.md` (۲۰۲۶-۱۱-۱۴) و `docs/agent-workflow/`، مالکیت فنی و بازبینی نهایی با سرپرست است و کارگرها فقط بستهٔ محدود و عمومی می‌گیرند.

| بازه | سرپرست (غیرقابل تفویض) | کارگر محدود (قابل تفویض) | شاهد پایان بازه |
|---|---|---|---|
| هفته ۱–۲ | ADR-001..006، مرز V1، مدل دامنهٔ کانونیک | افزودن سند مادر + ایندکس فصل‌ها به مخزن | ADR ادغام‌شده |
| هفته ۳–۴ | تصمیم مسیر رسمی WP1/WP2، برچسب‌گذاری ۶۹ PR | بازبینی و خلاصهٔ هر PR در یک فایل | PR باز < ۱۵ |
| هفته ۵–۸ | `finora_post_event`، optimistic concurrency، قفل INSERT | تست SQL ایزوله، سناریوی همزمانی | G01–G05 سبز |
| هفته ۹–۱۰ | اتصال `jePost` به RPC و حذف مسیر کلاینتی | تست رگرسیون مرورگر و Pages | G03 سبز، هیچ نوشتن کلاینتی |
| هفته ۱۱–۱۲ | خروج نرخ مالیاتی از کد به `rule_package` | فهرست کامل اعداد قانونی Hardcode | G11 سبز |
| هفته ۱۳ | بازبینی میان‌دوره با مالک | گزارش پیشرفت با شواهد SHA | تصمیم ادامه/توقف |

**قاعدهٔ سخت:** کارگر هیچ‌گاه مجوز اسکیما/RLS/Auth، دسترسی Production، دادهٔ مشتری یا تصمیم شماره‌گذاری مالی ندارد؛ خروجی کارگر «کاندید» است تا بازبینی سرپرست و آزمون مربوطه.

---

## ۱۰) پاسخ صریح به پرسش «۱۰۰٪ چه زمانی؟»

سه تعریف متفاوت از ۱۰۰٪ وجود دارد و سند مادر خودش آن‌ها را تفکیک کرده است:

| تعریف | دامنه | وضعیت امروز | مسیر |
|---|---|---|---|
| ۱۰۰٪ نسخهٔ ۱٫۰ (تعهد رسمی) | ۱۴ قلم فصل ۲۵۱ | **۶۱.۱٪** | R0 → R8 |
| ۱۰۰٪ پلتفرم ایران (V1 + بستهٔ کامل ایران + انبار/خزانه/HR پایه) | ۱۲۵ فصل (۱–۲۳۰) | **۳۳.۲٪** | R0 → R8 + بخشی از R9 |
| ۱۰۰٪ چشم‌انداز (۲۶۰ فصل شامل ۵۰ Industry Cloud و Autonomous Enterprise) | ۲۶۰ فصل | **۱۸.۹٪** | R9؛ سال‌ها کار و تیم بزرگ |

توصیهٔ صریح: **تعهد را روی سطر اول ببندید.** سطر سوم نه یک هدف مهندسی است و نه یک تعهد قابل‌فروش؛ همان نتیجه‌ای است که خود سند در بلوک ۰ گرفته است: «اجرای یک‌بارهٔ ۲۶۰ فصل به‌احتمال زیاد به دامنهٔ نامحدود، هزینهٔ بالا و تأخیر مزمن می‌رسد.»

---

*این سند بر پایهٔ ۲۶۰ فصل تحویل‌شده، `PROJECT_STATE.md`، هفت نقشهٔ راه موجود، `docs/EVENT_COVERAGE.md`، اسکن ۵۷ فایل JS و ۸۱ مایگریشن، و ۶۹ PR باز مخزن در تاریخ ۶ دسامبر ۲۰۲۶ تولید شده است. هیچ ادعای اجرا، انتشار یا پذیرشی در آن وجود ندارد که شاهد در مخزن نداشته باشد.*
