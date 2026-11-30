# وضعیت اجرای فینورا

### وضعیت جاری — ۲۰۲۶-۱۱-۲۹

- **هدف:** ادامهٔ کار روی مبنای آزموده‌شده، حفظ اصلاحات محیط بیرونی و تکمیل گزارش‌های قابل تطبیق با دفتر؛ مطالب تاریخ‌دار پایین، تاریخچه‌اند.
- **بررسی انجام‌شده:** اصلاح بازیابی PR261 (`911e01d`) چهار گیت موفق دارد؛ Quality شامل ۲۶۱ آزمون مرورگر و ۶ Pages است. PR263 (`8d28e56`) آزمون گزارش را افزوده و Quality/WP1/Security موفق دارد؛ WP2 در آن اجرا نشده است. این‌ها کاندیدای ادغام‌نشده‌اند؛ `main` هنوز `dab1a45` است.
- **اصلاح‌شده و آزموده‌شدهٔ محلی — FIN-G01-R1:** حذف ماندهٔ افتتاحیه از صورت وضعیت مالی هنگام انتخاب «از تاریخ» برطرف شد؛ در نمونهٔ آزمون، دارایی اکنون ۱٬۱۵۰ است و سود دوره ۵۰ می‌ماند. ۵۷ کنترل و اجرای کامل ۲۶۲ آزمون مرورگر موفق؛ تست اختصاصی منبع/Pages و بازبینی مستقل موفق. سه شکست موردانتظار Issue229 همچنان نقص محصول هستند. شاخه `fix/g01-asof-financial-position-20261128` از PR263؛ [گزارش، شواهد و پرامپت ادامه](audits/FINORA_RECONCILIATION_2026-11-29_FA.md). مجموعهٔ کامل Pages نیز ۷/۷ موفق است. مرجع وضعیت CI دقیق، شرح درخواست تغییر است؛ این نتایج محلی به معنی انتشار نیست.
- **باقی‌مانده:** تصمیم یکپارچه‌سازی/انتشار با مراجعه به CI درخواست تغییر؛ چرخهٔ سروری ثبت موقت و تأیید مستقل Issue229؛ شماره‌های عطف/موقت/قطعی؛ چرخهٔ چک؛ انتخاب اسناد موقت در گزارش؛ دامنهٔ سال مالی و سوابق فاقد شرکت؛ تطبیق و تبدیل تاریخچه؛ آزمون حساب و شبکهٔ واقعی. هیچ‌یک با موفقیت کلی CI تکمیل اعلام نمی‌شود. مالکیت پیاده‌سازی C01 در محیط بیرونی محفوظ است.


### ۲۰۲۶-۱۱-۲۲ — آزمون‌های موردانتظار RED برای Issue229
- **مبنای محفوظ:** PR228 SHA `ae6a0557d575389853c4545ca99ec57c8015a0e0` چهار گیت موفق (Quality `44986537956`، WP1 `44986538027`، WP2 `44986537948`، Security `44986537938`). مسیرهای آزموده‌شده مستقیماً قطعی می‌کنند و draft-first را اثبات نمی‌کنند.
- **کاندیدای جدید:** افزودن دو تست `test.fail` صریح در اسکریپت Playwright موجود: یک کلیک واقعی خرید که نباید خودش سند قطعی ایجاد کند و باید منبع+سند حسابداری موقت را ذخیره کند؛ و یک کنترل وضعیت سند موقتِ دارای پیوند در فروش و خرید. هدف دریافت **شکست موردانتظار روی assertion مالی** است؛ قبولی کلی CI به‌معنی رفع نقص نیست. اگر خطای setup رخ دهد، باید fixture اصلاح شود و آن را RED مالی ننامیم.
- **حریم:** فقط تست و اسناد؛ هیچ SQL migration، محصول، UI اجرایی، RLS/Auth، Production یا `main` تغییر نمی‌کند. پس از اصلاح واقعی توسط Codex اصلی باید انتظار شکست حذف شود و همان آزمون‌ها PASS واقعی بدهند.


### ۲۰۲۶-۱۱-۲۲ — FIN-QA-PURCHASE-JWT؛ آزمون خرید اعتباری با JWT حقیقی
- **سرآغاز اثبات‌شده:** PR227 روی SHA `9c66f0d872c3b14c6fb3a7e0d600477adf2755fe`؛ Quality `44985352819`، WP1 `44985352864`، WP2 `44985352836`، Security `44985352817` همگی SUCCESS. ۲۵۱/۲۵۱ مرورگر + ۴/۴، نمونهٔ واقعی فروش و عدم ویرایش فاکتور قطعی نیز PASS.
- **شکاف خاص:** مسیر خرید و نگاشت خرید اعتباری قبلاً در `supabase/tests/wp1_phase1a_stage1_sale_purchase_negatives.sql` با SQL و کاربر شبیه‌سازی‌شده بررسی می‌شد، اما از Auth صادرشده و HTTP واقعی PostgREST در WP2 شواهد مستقل نداشت.
- **کار محدود:** به همان `scripts/wp2-source-autopost-jwt-e2e.mjs`، یک نسخهٔ دوم از نگاشت immutable و تأییدشدهٔ حساب‌های خرید/بستانکار در سازمان تست اضافه می‌شود. فاکتور خرید اعتباریِ از پیش ذخیره‌شده با JWT کاربر ثبت قطعی می‌شود؛ سطر هزینهٔ خرید بدهکار و پرداختنی بستانکار، پیوند منشأ، شماره و audit، retry با ID متفاوت و سپس ممنوعیت PATCH/DELETE/جعل پیوند منبع با خطای واقعی guard و عدم تغییر داده تأیید می‌شوند.
- **وضعیت:** تا انجام گیت روی SHA تازه در بررسی؛ هیچ SQL migration، کد مالی محصول، RLS/Auth واقعی، داده عملیاتی، انتشار یا ادغام `main` انجام نمی‌شود. این آزمون جایگزین چرخهٔ سند موقت، عطف دائمی، تاریخچه یا چک نیست.


> **شکست مستند (RED) و علت:** PR227 `21709742c51a296b0d6044dc5125374c017de3aa`، WP2 `44985153735` در مقایسه متن خطای یک کنترل مالی شکست خورد؛ درخواست ویرایش سطر دفتر کل با JWT واقعی رد شده بود (SQLSTATE `P0001`، پیام `posted/reversed journal lines are immutable`)، ولی Regex فقط متن `FINORA_POSTED_JOURNAL_CHILD_IMMUTABLE` را می‌پذیرفت. با حفظ هر دو پیام معتبر و بدون تغییر guard، آزمون روی SHA بعدی تکرار می‌شود. آزمون‌های حذف voucher و readback قبلاً به‌علت این شکست اجرا نشده بودند.

### ۲۰۲۶-۱۱-۲۲ — FIN-QA-POSTED-SOURCE-GUARD؛ آزمون منع تغییر سند قطعی با JWT
- **مبنای محفوظ:** PR226 `4f9a90c9a955800cd0ed83dc0184a5c2e8343a87`: Quality `44983973522`، WP1 `44983973555`، Security `44983973523` SUCCESS؛ WP2 روی آن SHA اجرا نشده. PR225 WP2 `44982300960` موفق بود و سند قطعی را ایجاد کرد.
- **کار محدود:** افزودن سناریوی منفی به `scripts/wp2-source-autopost-jwt-e2e.mjs` موجود: در tenant مصنوعیِ Supabase موقت پس از ثبت، حالت مالی `enforce` فعال و PATCH/DELETE حقیقی از سمت JWT صاحب سند برای تغییر فیلد تجاری، جعل پیوند، حذف منبع، تغییر سطر posted و حذف voucher از RPC انجام می‌شود. آزمون باید رد صریح guard مالی و عدم تغییر data/audit/counter را اثبات کند، نه تنها پاسخ RLS.
- **مرز:** هیچ SQL migration، RBAC، Auth، کد مالی یا داده Production تغییر نکرده است. وضعیت: در بررسی تا CI exact-head WP2 و Quality/WP1/Security؛ موفقیت پیشین به HEAD جدید قابل تعمیم نیست. اتصال کامل سند موقت و ATF تاریخچه همچنان بازند.


### ۲۰۲۶-۱۱-۲۲ — FIN-QA-ATF-CONCURRENCY؛ آزمون دو‌اتصالی کاندیدای شماره عطف
- **مرحله B/C قبلی پذیرفته‌شده در تست:** PR225 SHA `9122b8b8da0d0a2e4f8976030a6f7c4ef3bcc91a`: Quality `44982300952`، WP1 `44982300977`، WP2 `44982300960`، Security `44982300947` همگی SUCCESS؛ ۲۵۱/۲۵۱ مرورگر و ۴/۴ تکمیلی، Dependency review skipped. PR225 منتشر/ادغام نشده و Codex اصلی باید مستقل بررسی کند.
- **شکاف مشخص:** `supabase/tests/0216_attachment_candidate.sql` تخصیص شماره عطف، retry، tombstone، حذف منطقی و بازگشت را داخل یک نشست PostgreSQL اثبات می‌کند؛ **رقابت دو نشست واقعی** را جداگانه اثبات نکرده بود.
- **اجرای محدود:** `scripts/wp1-attachment-two-session-e2e.mjs` فایل نامتغیر `supabase/candidates/0216_attachment_registry.sql` را در یک schema تصادفی داخل Supabase محلی بار می‌کند. دو process واقعی `psql` هم‌زمان، retry روی شناسه مشترک، رزرو شناسه‌های متفاوت، immutability شرکت، rollback بی‌اثر در شمارنده، tombstone و مرز شرکت/سازمان را بررسی می‌کنند؛ schema در انتها پاک می‌شود. بدون تغییر SQL migration، RPC محصول، کد مالی، سرویس واقعی یا `main`.
- **وضعیت:** در بررسی تا اجرای WP1 روی SHA نهایی. موفقیت تست **فقط قرارداد کاندیدای allocator** است و به معنی اعمال شماره عطف در تمام اسناد یا تکمیل Issue216 نیست. گیت‌ها و بازبینی Codex اصلی باید جدا دیده شوند.


> **Stage C checkpoint ۲۰۲۶-۱۱-۲۲:** PR225 `3f8e8a9c`، WP2 `44982073582` موفق با JWT واقعی و تزریق شکست در ثبت پیوند، Security `44982073480` موفق (Dependency review skipped). آزمون صحت actor audit، عدم ثبت audit تکراری، حذف audit در rollback و حفظ فیلدهای تجاری بدون تغییر در کاندیدای بعدی اضافه شده‌اند. **نتایج Quality/WP1 و همهٔ گیت‌ها روی SHA نهایی هنوز باید بررسی شوند.** پذیرش مرحله C و انتشار همچنان مسدود است.


### ۲۰۲۶-۱۱-۲۲ — FIN-QA-SOURCE-JWT-ATOMIC (Stage C، آزمون غیرهم‌پوشان)
- **شاهد قطعی قبلی:** PR224 `6f16c00b9b67eeace45cc2f5b46e8dfaff34c3ef`، تمام چهار workflow اصلی SUCCESS؛ Quality `44980084933`، WP1 `44980084934`، WP2 `44980084953`، Security `44980084871`. این نتیجه به هیچ SHA جدیدی تعمیم داده نمی‌شود؛ Dependency review در Security skipped بوده است. بازبینی Codex اصلی انجام نشده و انتشار نیست.
- **تصحیح فنی با حفظ تاریخچه:** نسخه مؤثر `finora_journal_autopost` در migration `20261117110000_wp1_autopost_source_link_atomic.sql` است، نه تابع superseded در `20261016102000`. این تابع پیوند فاکتور/خرید از قبل ذخیره‌شده و سند قطعی را در یک تراکنش ثبت می‌کند. ادعای قبلی مبنی بر نبود پیوند اتمیک، دربارهٔ نسخهٔ فعلی نادرست بود و در PR218 تصحیح شده است. تعمیم آن به ایجاد/ویرایش/حذف منبع و چرخهٔ کامل سند موقت هم نادرست است.
- **کار جاری:** اسکریپت مستقل `scripts/wp2-source-autopost-jwt-e2e.mjs` همراه با گیت WP2، برای آزمون سروری مثبت source-linked sale، retry با شناسه درخواست متفاوت، تزریق خطای تراکنشی در مرحله ثبت پیوند، برگشت header/lines/counter و رقابت دو درخواست واقعی. فقط حساب مصنوعی، شرکت مصنوعی و دیتابیس disposable؛ هیچ تغییر SQL migration/Production/هستهٔ مالی یا sync.js ایجاد نشده.
- **وضعیت:** در پیاده‌سازی/در بررسی تا CI exact-head. گیت خروج = WP2 به همراه Quality/WP1/Security موفق روی SHA واحد و بازبینی مستقل Codex اصلی. این مأموریت stage C را کامل اعلام نمی‌کند؛ draft-first مستقل، tombstone، شماره عطف و چک همچنان بازند.
- **نقطه ادامه:** `.github/workflows/free-supabase-local-e2e.yml::local-supabase` → `scripts/wp2-source-autopost-jwt-e2e.mjs` و Actions شاخه QA؛ اگر آزمون شکست خورد خطا را طبقه‌بندی کن، بدون تضعیف guard و بدون ساخت جایگزین مالی.


### ۲۰۲۶-۱۱-۲۲ — QA آزمایشی عملیات مثبت مالی؛ کاندیدای مستقل بدون تغییر هسته
- شکاف شواهد: WP2 قبلی فقط رد عملیات غیرمجاز سازمان دیگر و قرارداد mock adapter را تأیید می‌کرد. تست جدید `scripts/wp2-authorized-journal-write-e2e.mjs` باید روی Supabase disposable با Auth/JWT واقعی و PostgREST، ساخت سند دستی متوازن، retry با شناسه ثابت، قطعی‌سازی مستقل، بازخوانی شماره قطعی سرور و rollback درخواست نامتوازن را بررسی کند. Test fixtures با service-role و psql ساخته می‌شوند، اما **RPCهای تحت آزمون فقط JWT خود کاربر** دارند.
- مسئول: QA مستقل. فایل‌های مجاز: اسکریپت جدید، `.github/workflows/free-supabase-local-e2e.yml` و اسناد مرجع موجود. `sync.js`، `organization-rbac.js`، `journal-ui.js`، SQL migration و داده Production تغییر نکنند. معیار پذیرش: WP2 واقعاً PASS، Quality/WP1/Security روی SHA exact و بازبینی Codex اصلی؛ تا پیش از آن «در بررسی/در پیاده‌سازی».
- مرز: حتی آزمون مثبت دستی، اتمیک‌بودن منبع فاکتور و سند آن، شماره عطف دائمی، چک، یا Issue216 را اثبات نمی‌کند. در صورت شکست مجاز، لاگ واقعی و نقص سروری ثبت شود؛ مجوزها برای سبزکردن تست تضعیف نشوند.


## ۲۰۲۶-۱۱-۲۲ — FIN-CI-218-WP2؛ تطبیق مستقل مرحله A و گیت مرحله B

**تصمیم مالک و مرز اجرا:** مسیر یکپارچه‌سازی همچنان PR218 است (وابسته به PR212). PR221 با اصلاح محدود دو فایل JS و سه فایل آزمون، روی مبنای PR218 حفظ می‌شود. PR220 مستندات ممیزی مستقل دارد و نباید کورکورانه ادغام شود. PR214/215/217/219 گزینه‌های متداخل چرخه سندند؛ هیچ‌کدام در این QA branch ادغام نشده‌اند. Codex اصلی مالک نهایی یکپارچه‌سازی، کدهای pending-edit، SQL مالی و تصمیم انتشار است. این شاخه صرفاً فیلتر مسیر WP2 و ثبت وضعیت را اصلاح می‌کند.

| موضوع | موجود و قابل حفظ | شاهد آزمون تا پیش از این شاخه | منتشر؟ | نقص / مانع | اقدام جداگانه |
|---|---|---|---|---|---|
| خط مبنا و استقرار | `main dab1a45fcfc4f12e675cfe055e477138cd3e99fa`، Pages موفق `43606173842` | شواهد release همان SHA | فقط main | PRهای مالی هنوز Draft | بدون تغییر main |
| سند/RPC مالی | PR206/207/210/211/212، مبنای منتخب PR218 `bcd8d4e` | WP1/WP2 روی SHA مبنای PR218؛ کیفیت آن شکست قدیمی داشت | خیر | پایان‌به‌پایان Issue216، مجوز مثبت ثبت، idempotency/rollback ناتمام | حفظ؛ بدون بازنویسی |
| کاردکس، انتخاب کالا و fixture عضویت | PR221 کد `14a88586`؛ docs head `44b697b4` | Quality `44956627612` ۲۵۱/۲۵۱ و ۴/۴؛ Quality آخر docs-head `44978932775` موفق | خیر | بازبینی Codex اصلی و آزمون واقعی مورد نیاز | حفظ؛ بدون بازنویسی |
| کنترل مجوز و ویرایش معوق | guard عضویت در محصول برقرار است؛ کار pending-edit در Codex اصلی گزارش شده | آزمون منفی لغو عضویت روی PR221؛ نسخه جدید pending-edit ارائه نشده | خیر | SHA/نتیجه دقیق از Codex اصلی موجود نیست | عدم تداخل در `js/sync.js` / `js/organization-rbac.js` / `js/journal-ui.js` |
| CI شاخه PR221 | Quality `44978932775` PASS؛ Security `44978932790` PASS | WP1 `44978932846` هنگام شروع این مأموریت in_progress؛ WP2 روی HEAD اجرا نشده | خیر | فیلتر مسیر WP2، `js/invoices.js` و `js/products.js` را پوشش نمی‌داد | این PR، پوشش trigger را افزوده؛ نتیجه را فقط پس از exact-head ثبت کن |
| شماره عطف/قطعی‌سازی/چک/تبدیل تاریخچه | ADR216، کاندیدای registry و preflight حفظ | شواهد جزئی و غیرعملیاتی، نه پذیرش کامل | خیر | قرارداد/اجرای اتمیک و آزمون مجاز واقعی/ریسک migration | Codex اصلی؛ مرحله C/D/E/F هنوز باز |

**مسئول و مرز فایل:** عامل QA این مأموریت فقط `.github/workflows/free-supabase-local-e2e.yml`، `PROJECT_STATE.md`، `docs/EXECUTION_STATUS.md` و همین register در نقشه راه را تغییر می‌دهد؛ PR221 و کد مالی/Codex اصلی دست‌نخورده باقی می‌مانند. این مرحله با فازهای مصوب حسابداری **۶ (اتصال سند و منبع)** و **۸ (QA/آمادگی انتشار)** ارتباط دارد، نه فاز جدید محصول.

**معیار خروج مرحله A:** مبنای SHA، گزینه‌های متداخل، مالکیت، موارد حفظ‌شده و محدودیت‌ها در همین سند و `PROJECT_STATE.md` ثبت شدند. **گیت مرحله B** زمانی پذیرفته می‌شود که WP2 روی HEAD نهایی همین شاخه واقعاً موفق و دیگر گیت‌های لازم همان SHA بررسی شوند؛ تا پیش از آن «در بررسی». WP2 صرفاً محاسبات و دسترسی‌های فعلی را در Supabase disposable آزمایش می‌کند؛ اثبات چرخه کامل سند، صدور شماره غیرقابل بازیافت، پذیرش مثبت تراکنش مالی یا عملیات Production نیست.

**نقطه ادامه:** `.github/workflows/free-supabase-local-e2e.yml::on.pull_request.paths`، سپس Actions همین PR برای `Free Supabase Local WP2 E2E` / `Quality checks` / `WP1 disposable ledger proof` / `Security checks` و نهایتاً بازبینی مستقل Codex اصلی روی PR221. مرحله C را بدون واگذاری صریح مالکیت کد مالی آغاز نکن.


> **آخرین وضعیت تأییدشده — ۲۰۲۶-۱۱-۲۲:** PR221، SHA کد و آزمون `14a88586c7bf95491707d6368699c1438ed56a47`: [Quality 44956627612](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44956627612) **SUCCESS: ۲۵۱/۲۵۱ مرورگر، ۴/۴ مجموعه تکمیلی و سه job پایگاه‌داده**؛ [WP1 44956627606](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44956627606) **SUCCESS**؛ [Security 44956627615](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44956627615) **SUCCESS** (Dependency review: skipped). گیت WP2 روی همین SHA اجرا/تأیید نشده. بازبینی مستقل Codex اصلی و انتشار انجام نشده‌اند. وضعیت ۱۲ شکست در بخش‌های پایین **تاریخی** و مربوط به SHA قدیمی است؛ نباید وضعیت فعلی تلقی شود.


> **تطبیق ۲۰۲۶-۱۱-۲۲ (کاندیدای تحویل به Codex اصلی؛ منتشرنشده):** مبنا `main dab1a45`، شاخهٔ منتخب `PR218 bcd8d4e`، وابسته به `PR212 1d565c4`. [ممیزی PR220](https://github.com/davoodmehraban89/Factor-easy/pull/220) محفوظ است؛ این مأموریت ابتدا ممیزی و مستندات بود؛ در ادامه اصلاح محدود کد کاردکس و بارگذاری کالا و fixtureهای آزمون انجام شد. این توضیح، ادعای پیشین «صرفاً مستندات» را تصحیح می‌کند. فایل‌های تحت مالکیت Codex اصلی تغییر نکردند.


### به‌روزرسانی CI پس از اصلاح کاردکس (۲۰۲۶-۱۱-۲۲)

- SHA آزموده‌شده: `0b3b1e1a19396279f40eb694ec752c459bfdfb87`. [Quality](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44954272409): **۲۳۷ موفق / ۱۲ ناموفق**؛ آزمون کاردکس اصلاحی موفق شد؛ سه job پایگاه‌داده موفق، static-quality ناموفق.
- [Security](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44954272331): موفق. [WP1](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44954272389): هنگام مشاهده در حال اجرا. WP2: شاهد اجرای جدید موجود نیست.
- **۱۲ شکست باقی‌مانده:** ۲ آزمون مسیر بازرگانی، ۵ آزمون نگهداری فاکتور، ۵ آزمون تجربه/تنظیمات. قفل عضویت روی کلیک‌ها و نبود `QA_PROD` در selector شاهد مستقیم‌اند؛ ریشهٔ مشترک هنوز اثبات نشده است.
- **نقطهٔ ادامه:** `scripts/commerce-route-types.spec.js::openCommerce` و `scripts/ux-hardening-r2.spec.js::signInSettings` را با علت فعال شدن `#finora-membership-lock` و fixture مجاز بررسی کن؛ `scripts/phase0-invoice-persistence.spec.js::authenticatedMockBrowser` را با snapshot محصولات/شرکت بعد از `enterApp` تشخیص بده. هیچ guard واقعی را برای سبز شدن تست حذف نکن.
- **مرز پذیرش:** این نتیجه متعلق به SHA پیش از این ثبت مستند است. PR221 تا تأیید Codex اصلی Draft باقی می‌ماند؛ هیچ تغییر عملیاتی انجام نشده است.

### اصلاحات هدفمند در انتظار آزمون (۲۰۲۶-۱۱-۲۲)
- `js/invoices.js`: پرکردن گزینه‌های خالی محصول بعد از بارگذاری حساب بدون بازسازی سطر و تخریب ویرایش‌های فرم.
- `scripts/commerce-route-types.spec.js`، `scripts/ux-hardening-r2.spec.js`، `scripts/phase0-invoice-persistence.spec.js`: پاسخ واقعیِ awaitable عضویت فعال برای کاربر آزمایشی مشخص، همراه با assertion کنترل امنیتی. کنترل لغو عضویت در محصول دور زده نشده است.
- آزمون افزوده: `late invoice product hydration preserves unsaved number, quantity and price`. **نتیجه CI روی SHA جدید هنوز مشخص نیست**؛ نتیجه ۲۳۷/۱۲ از SHA قدیمی بوده است.


### تصحیح و تحویل FIN-QA-218 — پس از آخرین CI
- **وضعیت قابل استناد:** سه خوشه شکست CI در محدودهٔ آزمون‌های PR221 برطرف شدند؛ `251/251` Playwright و `4/4` آزمون تکمیلی طبق لاگ Quality موفق، و سه job DB همان Quality موفق است. آزمون منفی لغو عضویت و حفظ ورودی فاکتور نیز اجرا و موفق شدند.
- **حفظ کار قبلی:** PR206/207/210/211/212/218 دست‌نخورده؛ هیچ کد موازی برای CAS/ویرایش معوق، شماره عطف، RPC قطعی‌سازی یا SQL نوشته نشده.
- **مالکیت و مرز انتشار:** PR221 همچنان Draft و نامنتشر است؛ بررسی مستقل Codex اصلی ثبت نشده؛ تست مرورگر mock جایگزین پذیرش مثبت RPC مالی با JWT واقعی نیست.
- **اقدام بعدی:** بررسی CI روی SHA نهایی مستندات، بررسی مستقل diff PR221، گرفتن نتیجهٔ آخرین کار حفظ ویرایش از Codex اصلی، و تصمیم دربارهٔ WP2/ادغام انتخابی با PR220. از `js/products.js::productKardexRows` و `js/invoices.js::hydrateEmptyInvoiceProductSelectors` شروع شود. هیچ merge یا release انجام نشود.

## ثبت مستقل شکست‌های CI و مالکیت (۲۰۲۶-۱۱-۲۲)

| شناسه | هدف / وضعیت | مسئول | شاهد و مانع | اقدام بعدی |
|---|---|---|---|---|
| FIN-QA-218-01 | اختلاف کاردکس و موجودی؛ پذیرفته‌شده در تست، منتشرنشده | عامل QA مستقل؛ پذیرش با Codex اصلی | [Quality RED 44949211793](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44949211793): موجودی ۲، کاردکس ۰؛ تابع `purchaseAffectsBalance` در `accounting.js` خصوصی و در `products.js` غیرقابل دسترسی بود | [Quality 44954272409](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44954272409): آزمون خرید اصلاحی دیگر شکست ندارد؛ بازبینی مستقل و انتشار همچنان لازم است |
| FIN-QA-218-02 | قفل عضویت در fixture آزمایشی؛ پذیرفته‌شده در تست، منتشرنشده | عامل QA مستقل؛ هماهنگی با Codex اصلی برای اصلاح | همان CI: `#finora-membership-lock` جلوی commerce و تنظیمات را می‌گیرد | [Quality 44956627612](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44956627612): آزمون‌های مجاز و سناریوی منفی لغو عضویت موفق؛ بازبینی مستقل باقی |
| FIN-QA-218-03 | نوسازی گزینه‌های کالا پس از ورود؛ پذیرفته‌شده در تست، منتشرنشده | عامل QA مستقل | همان CI: `QA_PROD` در گزینه‌های فرم نیست؛ `scripts/phase0-invoice-persistence.spec.js:79` | [Quality 44956627612](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44956627612): آزمون نگهداری داده فرم و سناریوهای فاکتور موفق؛ پذیرش مستقل باقی |
| FIN-EDIT-OWNER | حفاظت ویرایش حین await و ACK سازمان قبلی؛ در پیاده‌سازی نزد Codex اصلی | Codex اصلی | [ممیزی PR220](https://github.com/davoodmehraban89/Factor-easy/pull/220)؛ اجرای اصلاح جدید در این مأموریت تأیید نشده | دریافت نتیجه و SHA از مالک؛ بازنویسی موازی ممنوع |
| FIN-LIFE-216 | شماره عطف، پیش‌نویس، قطعی‌سازی و tombstone؛ در پیاده‌سازی / پذیرش ناقص | Codex اصلی / مالک پیاده‌سازی مالی | [Issue216](https://github.com/davoodmehraban89/Factor-easy/issues/216)، ADR و PR218؛ SQL کاندیدا هنوز منتشر نشده | پس از تثبیت CI، قرارداد تراکنشی و آزمون DB واقعی |
| FIN-CI-218 | گیت‌های مرورگر/امنیت/WP1؛ پذیرفته‌شده در تست؛ WP2 و بازبینی مستقل باز | عامل QA مستقل برای تشخیص؛ Codex اصلی برای پذیرش | [Quality FAIL](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44687469576) (۲۳۶ موفق/۱۳ شکست)؛ [Security PASS](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44687469564)، [WP1 PASS](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44687469651)، [WP2 PASS](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44687469542) | Quality 44956627612 و WP1 44956627606 و Security 44956627615 موفق روی SHA 14a88586؛ WP2 و بازبینی مستقل باز |

**انتشار:** آخرین Pages موفق [43606173842](https://github.com/davoodmehraban89/Factor-easy/actions/runs/43606173842) روی `main dab1a45`؛ هیچ کدام از تغییرات این شاخه منتشر نشده‌اند. اجرای تست محلی یا مرورگری جدید در این مأموریت تا این checkpoint **انجام نشده**؛ بررسی صرفاً بر لاگ exact-head متکی است.


آخرین به‌روزرسانی: ۲۰۲۶-۱۱-۱۴. مرجع تاریخچه و اختیار اجرا: [PROJECT_STATE](../PROJECT_STATE.md).

## مدل اجرای جاری

مالک مدیریت فنی و پذیرش نهایی را به چت اصلی Codex سپرده است. [روش همکاری و مأموریت‌ها](agent-workflow/README_FA.md): سه چت کمکی برای پیاده‌سازی محدود رابط، QA مستقل و پژوهش؛ بررسی حساس و ادغام با مدیر. بسته‌های B01/C01 آمادهٔ تحویل‌اند. گزارش A01 دریافت و بررسی شد؛ لینک ناقص و نبود تست توسط مدیر تکمیل شد. ۴/۴ آزمون منبع و ۴/۴ Pages موفق؛ انتشار هنوز در حال بررسی است. [گزارش تحویل](agent-workflow/FE-A01_RESULT_FA.md).

آخرین پیشرفت مالی در شاخه‌های جدا: رابط اسناد موقت متصل ۲۵۰/۲۵۰ آزمون کامل و ۶/۶ Pages موفق؛ عملیات واحد سروری فروش/خرید و rollback پس از خطای تزریقی در PostgreSQL ایزوله موفق. آزمون کامل جدید سرور، مجوز/هم‌زمانی، بازگشت مایگریشن و اتصال رابط باقی است؛ این شواهد محلی‌اند و هیچ سند واقعی تبدیل نشده است. PR200 صرفاً ابزار بررسی اولیه/مستندات را با main155ee89 منتشر کرده است.

## هدف جاری

کنترل‌های نرم‌افزار در مسیر واقعی کاربر، با نقش و دادهٔ مناسب و نتیجهٔ قابل اثبات کار کنند؛ سپس بهبود UX بر مبنای ممیزی و مقایسهٔ رسمی اجرا شود. تعداد تست یا کلیک، به‌تنهایی معیار پایان نیست.

|کار|وضعیت|شواهد / اقدام بعدی|
|---|---|---|
|موقت‌سازی اسناد همهٔ کاربران و شرکت‌ها|در حال پیاده‌سازی؛ هیچ سند واقعی تبدیل نشده|[گزارش تبدیل](GLOBAL_DRAFT_CONVERSION_2026-11-13.md): ۱۲ سند بررسی شد؛ تصمیم شرکتِ مورد مغایرت توسط مالک مشخص شد؛ ۲۵ آزمون زنجیره و یک آزمون PostgreSQL موفق؛ مسیر ذخیره/قطعی‌سازی متصل و اجرای اتمیک باقی است|
|شرط بکاپ برای تبدیل جاری|با دستور صریح مالک کنار گذاشته شد|اتصال FINORA_BACKUP_DATABASE_URL دوباره درخواست نشود؛ بکاپ یا بازیابی انجام‌شده ادعا نشود|
|ثبت اولیهٔ موقت، شماره عطف و گزارش با اسناد موقت|نیاز جدید ثبت و طراحی شد؛ پیاده‌سازی کامل نشده|[طرح](superpowers/specs/2026-11-13-draft-first-accounting.md)، [مراحل اجرا](superpowers/plans/2026-11-13-global-draft-conversion.md)|
|جداکنندهٔ مبلغ دریافت/پرداخت|منتشر و بازخوانی شد|PR198؛ ۱۰/۱۰ فایل عمومی و آزمون مصنوعی مبلغ در نسخهٔ زنده موفق|
|ماندهٔ عملیاتی طرف‌حساب و مبالغ بدون تخصیص|منتشر و بازخوانی شد|PR199، main80bef2b؛ Quality43483857525، Security43483857824، Gate43484610692، Pages43484680688 موفق؛ ۱۰/۱۰ فایل عمومی و آزمون ماندهٔ نسخهٔ زنده موفق؛ ثبت خودکار چک هنوز تکمیل نشده|

|ورود با دکمه‌های غیرفعال|منتشر؛ ۱۰/۱۰ فایل عمومی تطبیق داده شد و کلیک بررسی اتصال سالم است|[گزارش رخداد](LOGIN_BOOTSTRAP_INCIDENT_2026-11-10.md)؛ مرجع وضعیت انتشار و بازخوانی سایت: [PR196](https://github.com/davoodmehraban89/Factor-easy/pull/196)؛ پذیرش حساب و اینترنت مالک هنوز تأیید نشده|
|جابه‌جایی ماژول‌ها و دسترسی‌ها کنار خروج|پیاده‌سازی و بررسی؛ انتخابگر در نوار بالا، دسترسی در تنظیمات|۹/۹ source و ۹/۹ Pages؛ [گزارش](NAVIGATION_UTILITIES_2026-11-10.md) و مرجع CI/انتشار [PR197](https://github.com/davoodmehraban89/Factor-easy/pull/197)|
|WP1 سخت‌سازی مالی|کاندیدای جداگانه؛ روی سایت فعال نشده|PR195، نسخه61092e4: Quality41957583573 / Security41957583565 / WP141957583675 موفق؛ اتصال امن کلاینت و گیت‌های انتشار باقی است|
|تفکیک نوع سند خرید/فروش|منتشر در PR191؛ آزمون‌های مجدد در مجموعهٔ ۲۲۰ موفق|فروش: فروش/پیش‌فاکتور/صورت‌وضعیت؛ خرید: خرید؛ اسناد قبلی حفظ می‌شوند|
|سازمان، درخواست‌ها و مدیریت اعضا|مسیرها در PR191 منتشر شدند؛ جایگذاری جدید در PR197|پنجرهٔ مدیریت در خطای خواندن هنوز نیازمند PR193 است؛ نشر آن با جایگذاری منو یکی نیست|
|خطاهای دریافت حساب و بارگذاری پنل کاربران|پیاده‌سازی یکپارچه و آزمون کامل موفق؛ انتشار در PR193 پیگیری می‌شود|۲۳۶/۲۳۶ مرورگر کامل، ۲۲/۲۲ Pages، ۵۱ بررسی ایستا/سرور؛ [مرجع انتشار](https://github.com/davoodmehraban89/Factor-easy/pull/193)|
|اصلاح شرکت|منتشر؛ بازکردن/انصراف واقعی قبول|ذخیرهٔ تغییر شرکت در حساب واقعی از این پذیرش نتیجه نمی‌شود|
|تعیین رمز مدیر کل|منتشر؛ تست مصنوعی موفق|آزمون واقعی پنجره با نقش مدیر کل و حساب کنترل‌شده باقی است|
|منوهای فازA|منتشر؛۲۰۳تست نسخهٔ مربوط موفق|پذیرش همهٔ نقش‌ها و داده‌ها جداست|
|ممیزی کنترل‌ها|گزارش وPR191 آماده|۷۳۴ تعریف،۶۵۱ مشاهده؛۷۶ مقصد منو؛۱۲۸ کلیک/۹۳ پیش‌شرط فراهم‌نشده|
|بررسی آپدیت واقعی|باز؛ پس از اصلاحات فوری جدید|جایگزین پیام ثابت با مقایسهٔ نسخه و خطای صادقانه؛ تست قبل/بعد|
|گزارش باگ واقعی|اصلاح و آزمون محلی تکمیل؛ CI/انتشار در حال بررسی|FE-A01؛ لینک پیش‌نویس عمومی واتس‌اپ؛ ۴/۴ منبع و ۴/۴ Pages؛ ارسال واقعی انجام نشد|
|پوشش کنترل‌های پنهان|در حال تکمیل با سناریوهای خرید/فروش و سازمان|شروع از ایجاد سریع، مودال‌ها و تنظیمات؛ نتیجهٔ هر سناریو ثبت شود|
|پذیرش تنظیمات پس از reload/logout|باز|آزمون قبلی فقط بازگشت به بخش و بازگردانی مقدار را ثابت کرد|
|چندنقشی، چندشرکتی و هم‌زمانی|باز|داده و محیط ایزوله؛ کنترل سرور مرجع مجوز|
|فاز مالی جدید۰|ممیزی تکمیل|اصلاحات هسته مالی در شاخه‌های آزمایشی؛ روی Production نصب نشده|
|گرید اسناد، تاریخچه، مغایرت بانکی و onboarding|صف بعد ازپایداری|اولویت و معیارها در docs/audits/2026-10-31/competitor-comparison.md|

## معیار تحویل نوبت جاری

تست معنادار شکست‌خورده قبل از رفع، قبولی source/Pages، مجموعهٔ کامل regression و امنیت، PR و انتشار محافظت‌شده، بررسی نسخهٔ عمومی، سپس ثبت دقیق محدودیت‌های باقی‌مانده.

## مرجع تحویل و انتشار

[PR191](https://github.com/davoodmehraban89/Factor-easy/pull/191) مرجع به‌روز SHA نهایی، تست کامل GitHub، ادغام و بررسی نسخهٔ عمومی است. شناسهٔ ادغام پس از ایجاد commit تعیین می‌شود؛ شرح PR پس از هر مرحله به‌روز می‌شود. آزمون حساب واقعی و ممیزی همهٔ کنترل‌ها همچنان بازند.


### ۲۰۲۶-۱۱-۲۲ — تکمیل گیت WP1 برای قرارداد خریدِ موقت (PR230)
- **SHA دقیق QA:** `dec68c030189b0d6733443f8f3a6e1715844346f`. [Quality 44988270042](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44988270042) موفق: ۲۵۳/۲۵۳ آزمون مرورگر، ۴/۴ آزمون Pages و سه Job دیتابیسی؛ دو آزمون Issue229 عمداً در assertion مالی شکست موردانتظار داشتند و با `test.fail` ثبت شدند. [WP1 44988270066](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44988270066) هر دو Job موفق؛ [Security 44988270049](https://github.com/davoodmehraban89/Factor-easy/actions/runs/44988270049) موفق (CodeQL و Release Safety؛ Dependency Review به‌صورت مشروط Skipped). WP2 به‌علت تغییر صرفاً آزمون/مستندات اجرا نشد.
- **شواهد قابل بازرسی WP1:** artifact با شناسه `14741081943`. PostgreSQL 17 مستقل و مشتق‌شده از سورس، ۲۲ مهاجرت مرحله‌ای را اعمال کرد؛ ۱۹/۱۹ آزمون SQL و آزمون هم‌زمانی دو نشست موفق شدند. آزمون تصادفی ۱۰۰۰ رویداد را در دو سازمان ساخت و توازن اسناد و برگشت‌ها و نبود نشت بین سازمانی را کنترل کرد. چرخه UP/DOWN/UP مهاجرت اصلاحی، ابعاد برگشت، guard ویرایش دستی، NULL revision، خواندن گراف، snapshot هم‌زمان و DOWN/UP محافظه‌کارانهٔ کل کاندیدا موفق شدند. محدودیت: این محیط کپی Production یا پذیرش واقعی Auth/JWT/PostgREST نیست؛ DOWN مهاجرت اصلاحی به‌تنهایی schema pristine ایجاد نمی‌کند و شمارنده‌ها/helperها را نگه می‌دارد؛ allocator شماره عطف هنوز candidate است و اتصال نهایی آن به چرخه محصول اثبات نشده است.
- **وضعیت محصول تغییر نکرده:** Issue229 و ADR216 باز؛ PR228 و PR230 همچنان Draft و ادغام‌نشده؛ main بدون تغییر در `dab1a45fcfc4f12e675cfe055e477138cd3e99fa`. هیچ کد مالی، migration، دیتابیس میزبانی‌شده یا داده Production تغییر نکرد و انتشار انجام نشد. دو تست expected-RED اثبات نقص هستند، نه رفع آن. اقدام بعدی مالک هسته در Codex اصلی: پیاده‌سازی تراکنش واحد ایجاد/ویرایش/حذف ممیزی‌شدهٔ منبع+پیش‌نویس متصل و قطعی‌سازی مستقل مجاز؛ سپس حذف `test.fail` و اثبات PASS عادی با مرورگر و JWT واقعی. guardهای manual-only و autopost اتمیک فعلی حفظ شوند؛ موتور موازی ساخته نشود.

### ۲۰۲۶-۱۱-۲۲ — کنترل خودکار مهاجرت‌های مخرب تاریخچه (QA مستقل، بدون انتشار)
- **Commit کد آزموده‌شده:** `79f0476ffa01abbb9217d07972f1385ff84997a5`، Draft PR230. به Security کنترل تفاوت فایل‌های مهاجرت SQL اضافه شد تا دستور UPDATE رکوردهای موجود به `draft` را با پیام متوقف‌کننده علامت‌گذاری کند. کنترل فقط «هشدار محافظه‌کارانه» است و هیچ داده یا اسکیما را نمی‌نویسد.
- **شواهد:** [Quality 45006315280](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45006315280) موفق: ۳/۳ آزمون کنترل مهاجرت، ۲۵۳/۲۵۳ مرورگر (دو مورد Issue229 همچنان شکست موردانتظار هستند)، ۴/۴ Pages و سه Job دیتابیسی. [WP1 45006315251](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45006315251) موفق: هر دو Job، ۱۹ SQL، هزار رویداد، هم‌زمانی و rollback؛ شاهد `14748168854`. [Security 45006315249](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45006315249) موفق: CodeQL و کنترل مهاجرت (در Diff این PR صفر migration تغییر کرده)؛ Dependency Review به‌صورت مشروط Skipped. WP2 روی این SHA اجرا نشده است.
- **بررسی تطبیقی:** متن SQL واقعی PR217 در ۲ نقطه و PR219 در ۶ نقطه با قاعدهٔ محافظه‌کارانه منطبق بود؛ این الزام بررسی است نه اثبات خطرناک‌بودن تک‌تک UPDATEها. مهاجرت عمومی posted→draft در هر دو PR صریحاً ممنوع است. Issue216 و Issue229 باز؛ ادغام، استقرار، تغییر Production، کد مالی، Auth/RLS یا migration انجام نشد. کنترل تا زمان ادغام در شاخه اصلی فعال نیست؛ بررسی مستقل Codex اصلی لازم است.


### ۲۰۲۶-۱۱-۲۲ — FIN-P0-229-AUTHZ؛ اثبات مجوز مستقل با JWT واقعی (کاندیدای QA، بدون تغییر محصول)
- **وضعیت:** آزمون و Workflow در شاخه مستقل `qa/issue229-approval-boundary-jwt-20261122` نوشته شده‌اند؛ **CI روی SHA نهایی هنوز تأیید نشده**؛ ادعای PASS یا بازتولید واقعی قبل از اجرای WP2 ممنوع.
- **مبنا و وابستگی:** PR230 `3cdbfd5a213098f59518fb1b5757c4c16ddeed03` → PR228 → PR218/PR212؛ `main dab1a45fcfc4f12e675cfe055e477138cd3e99fa` دست‌نخورده است.
- **هدف آزمون:** ساخت دو حساب مصنوعی فقط در Supabase disposable؛ مالک صرفاً fixture ایجاد می‌کند و حساب غیرمالک فقط `commerce:read/create` دارد، بدون `accounting:approve` و بدون نقش ضمنی. permission matrix از تابع واقعی `private.has_org_capability` بررسی و سپس `finora_journal_autopost` با JWT واقعی کاربر محدود فراخوانی می‌شود. فقط اگر سند واقعاً `posted` شده و source link، journal lines، audit actor و number counter در DB یکسان باشند، پیام `FINORA_ISSUE229_APPROVAL_EXPECTED_RED` ثبت می‌شود.
- **محدوده:** `scripts/wp2-source-approval-boundary-jwt-e2e.mjs` و Workflow WP2، ثبت وضعیت در اسناد. هیچ تغییر در کد مالی، SQL migration، Auth/RLS، `main`، Production یا فایل‌های تحت مالکیت Codex اصلی. guard مقصد محلی قبل از هر درخواست مالی برقرار است.
- **تفسیر:** موفقیت احتمالی این آزمون، **اثبات نقص فعلی** (قطعی‌کردن با مجوز صرفاً ایجاد منبع) است، نه برطرف‌شدن Issue229؛ شکست قبل از احراز نقش یا خطای fixture نیز نباید «محصول RED» گزارش شود. پس از اصلاح مالک، آزمون باید قرارداد نهایی «Save مجاز، Finalize غیرمجاز با نقش محدود، Finalize موفق با تأییدکننده» را به‌صورت PASS واقعی کنترل کند.
- **اقدام بعدی:** ساخت Draft PR با base شاخه PR230، بررسی دقیق CI روی SHA همان PR (WP2، Quality، WP1، Security)، ثبت لاگ و بازبینی مستقل Codex اصلی؛ بدون merge/deploy.


### ۲۰۲۶-۱۱-۲۲ — FIN-P0-229-AUTHZ؛ ثبت نتیجه CI واقعی و نواقص باقی‌مانده
- **انجام‌شده با شاهد:** [PR231](https://github.com/davoodmehraban89/Factor-easy/pull/231) در کد SHA `7d1e580ce04f232fb7bccb9306fe87ed87d33e24` آزمون JWT غیرمالک با `commerce:create` و بدون `accounting:approve` را در Supabase آزمایشی اجرا کرد؛ مسیر فعلی `finora_journal_autopost` سند فروش را قطعی کرد؛ اتصال منبع، سطرهای متوازن، حسابرسی و شماره سروری از DB بازخوانی شد. برچسب `FINORA_ISSUE229_APPROVAL_EXPECTED_RED` **اثبات نقص محصول** است، نه قبولی قرارداد قطعی‌سازی.
- **گیت‌ها روی SHA کد:** [WP2 45011087900](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45011087900) موفق؛ [Quality 45011087889](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45011087889) موفق (۲۵۳ مرورگر شامل ۲ مورد xfail شناخته‌شده، ۴ Pages و چهار Job)؛ [Security 45011087929](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45011087929) موفق (Dependency Review = skipped)؛ [WP1 45011087895](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45011087895) هنگام ثبت در حال اجرا، Job local-stack موفق و Job دفترکل ادامه دارد. نتیجه WP1 روی SHA جدید تا مشاهده نهایی باز است.
- **شکست‌ها و اصلاح‌های fixture:** اجرای اول WP2 قبل از RPC مالی به محدودیت یک صندلی مصنوعی رسید؛ max_users=2 در داده موقت آزمون اصلاح شد. اجرای دوم، پاسخ posted واقعی گرفت اما کوئری بازخوانی SQL به‌دلیل تقدم عملگر خطا داشت؛ عبارت اصلاح و اجرای سوم کامل موفق شد. هیچ‌کدام به‌عنوان رفع نقص محصول گزارش نشده است.
- **مرز:** بدون تغییر SQL مالی/مجوز عملیاتی، main، سایت، داده واقعی یا migration؛ PR Draft و بازبینی مستقل Codex اصلی باز. Issue229/216 باز می‌مانند.
- **نقطه ادامه:** `.github/workflows/free-supabase-local-e2e.yml::Reproduce Issue229 missing independent approval with real non-owner JWT` و `scripts/wp2-source-approval-boundary-jwt-e2e.mjs`؛ نتیجه WP1 را تکمیل و کد نهایی جدا از commit مستندات بازبینی کن. سپس مالک باید آزمون منفی نقش ثبت‌کننده و آزمون مثبت تأییدکننده را با قابلیت draft-first واقعی به PASS عادی برساند.


### ۲۰۲۶-۱۱-۲۲ — تکمیل آزمایش مستقل P0: جدانبودن مجوز قطعی‌سازی خرید و فروش
- **کد آزموده‌شده:** `bd244962915824d0ad825e99b5cda4d530f18402` در [PR231 Draft](https://github.com/davoodmehraban89/Factor-easy/pull/231). **چهار گیت همان SHA موفق:** [Quality 45019982985](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45019982985) شامل ۲۵۳ آزمون مرورگر و ۴ Pages، [WP1 45019983033](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45019983033)، [WP2 45019982974](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45019982974)، [Security 45019982983](https://github.com/davoodmehraban89/Factor-easy/actions/runs/45019982983). Dependency Review به‌صورت مشروط skipped بوده و دو تست مرورگر Issue229 همچنان `test.fail` هستند.
- **شاهد مالی واقعی (محیط disposable):** کاربر غیرمالک با JWT واقعی دارای `commerce:create` و فاقد `accounting:approve` با RPC موجود `finora_journal_autopost` هم **فروش** و هم **خرید اعتباری** را posted کرد؛ بازخوانی PostgreSQL برای خرید: منبع و یک سند مرتبط posted، بدهکار هزینه ۱۷۰ و بستانکار پرداختنی ۱۷۰، audit با همان actor و شماره قطعی دوم. نشانگرهای `FINORA_ISSUE229_APPROVAL_EXPECTED_RED` و `FINORA_ISSUE229_PURCHASE_APPROVAL_EXPECTED_RED` هر دو در همان WP2 موفق ثبت شدند.
- **طبقه‌بندی:** گیت‌ها PASS آزمون شناسایی نقص، **قرارداد محصول FAIL/P0**؛ این اجرا به معنی رفع مشکل یا قابل انتشار شدن محصول نیست. PR231 ادغام‌نشده، Issue216/229 باز؛ main، داده واقعی، migration مالی، Auth/RBAC و تاریخچه قطعی تغییر نکرده است.
- **مالک و نقطه ادامه:** Codex اصلی یک مسیر تراکنشی یکپارچه source+linked-draft برای Save/Update/Delete و قطعی‌سازی مستقل با مجوز `accounting:approve` ارائه کند؛ مسیر old autopost نباید دورزننده مجوز باشد. پس از اصلاح، دو تست expected-RED مرورگر و هر دو تست JWT باید به آزمون عادی رد نقش ثبت‌کننده/موفقیت تأییدکننده تبدیل شوند و Quality/WP1/WP2/Security روی کد نهایی و بررسی تاریخچه موفق شوند. شماره گیت‌های بالا مربوط به SHA کد است؛ Commit مستنداتی بعدی نیازمند بررسی جداگانه است.


### 2026-11-24 — FIN-INTEGRATION-A01 (candidate, not acceptance)
- PR251, baseline PR234 bc4f2a8, transfer 40226be, source PR250 1366724. PR234 four CI gates successful; PR250 Quality failed old auto-reload conflict expectation. PR249 Quality/WP2 failed; its PR219 migrations are excluded.
- Work: transplant pending-edit protections and targeted tests, keep PR234 QA, reconcile Phase5 conflict assertion to preserve all data/CAS and inhibit unsafe retry. Deliberate conflict recovery and pending tenant switch remain unaccepted. No hosted DB or release.
- Acceptance: exact-head Quality/WP1/WP2/Security + independent review. Next check CI logs and open recovery path; C/D not accepted. Issues 229/245/246/248/238/223 remain open.


### 2026-11-24 — FIN-B01 safe organization switching (candidate)
- Base PR251 99fb2d4; staged identity/read + atomic local publication and pending-state block. No DB change. Exact candidate CI and review pending; forced membership revocation remains authoritative. B02 recovery unresolved. A01/B01 not accepted.

- PR252 candidate 7f20ad8 initially did not trigger WP2. Path coverage expanded to organization-rbac/sync/pending-sync behavioral test, with membership stale-response and real purge tests; check new exact-head CI.


### 2026-11-24 — FIN-B02 (candidate)
- PR251 browser 258 passed/2 failed; fix synthetic operational settings hydration and bounded transient CAS recovery on stacked B02, no schema changes. Exact-head tests pending. No blind retry on divergent or delete outcome; deliberate resolution still open.

- B02-R1: prior 79/79 targeted tests PASS, Quality blocked by extraction harness ReferenceError; moved display flag bookkeeping after atomic ACK block. Exact new SHA tests pending.

### 2026-11-24 — FIN-B03 candidate
- Staged deliberate conflict review/discard, guarded fresh identity/membership, strict scoped snapshot, explicit consent, no server mutation. Cancel/failure preserves pending graph; ordinary reads remain blocked during pause. VM and browser regression cases added; CI pending, no acceptance or release.

- B03-R1: 90/90 targeted and ACK atomicity PASS; original Quality blocked by stale bootstrap version assertion. Updated three exact version contracts, no runtime change. Recheck final SHA before acceptance.


### 2026-11-24 — FIN-V2 B03-R2-QA isolated checkpoint (not accepted)
- Charter fixed at 85438788324ff507eb7305a78dca214fd118b752; live manifest and ownership decision recorded before edits in issue #256. Main dab1a45; selected PR253 98cb670f6d9f03900ce644efdf43df36127e30f8 (all four exact gates PASS); repair parent PR254 99dae75b4b4f7a85ecbccacb5cafc4c2f7aac230 (Quality 45353885622 FAIL, 259/261 browser pass; other three gates PASS). C01 design docs-only on a7da659; existing runtime ownership preserved.
- Independent QA branch fix/finora-v2-b03-r2-qa-20261124: 9213f60 scopes Office C8 status assertion; 8a20875 retains pending=false and zero-write expectations, adds diff collection diagnostics and no delayed RPC check. Manifest docs/agent-workflow/FIN_V2_BASE_MANIFEST_2026-11-24.md at 5930727 pins exact inherited migration blobs; no production authority. No runtime, SQL, other agent branch or workflow gate change.
- Root-cause hypothesis: conflict review invokes refreshAllSurfaces -> renderAccountingFoundation -> afSeed/afMigrateLegacyProjects, which can schedule save. Need exact new CI evidence; do not clear pending blindly or disable legitimate initialization globally. Checkpoint: committed QA edits; local execution not performed; remote CI not yet observed. Next: open draft stacked on PR254, inspect exact CI, handoff runtime fix with proven diagnostics; independent owner-requirement coverage matrix remains open. No main merge, publication, operational changes, or autonomous background work.


### FIN-V2 B03-R3 — read-only conflict recovery candidate (2026-11-24)
- Owner-requested bounded repair; assignment recorded in #256 comment 7133057485. New branch `fix/finora-v2-b03-r3-readonly-20261124` from exact PR257 `4aa787b4ecac56985769aaa8bf9cb2053bf86252`; original PR254 and PR257 untouched. Development reference remains PR253 `98cb670f6d9f03900ce644efdf43df36127e30f8`; main last verified `dab1a45fcfc4f12e675cfe055e477138cd3e99fa`. Existing migration manifest unchanged; no SQL changes.
- Verified RED: PR257 Quality 45396542861 / job 138453736976: 260 pass, one fail; C8 fixed. Nine unwanted upserts (settings, fiscalYears, five dimensionTypes, warehouses, currencies), 0 deletes; synthetic mock RPC count 0→1 after 500ms. WP1 45396542730 and Security 45396542923 pass; WP2 not observed. M01 PR259 exact 5fcbbfbc3351324e35394949e794344d222ef85e Quality 45396870346, WP1 45396870371 and Security 45396870205 pass, docs-only; not exhaustive acceptance.
- Candidate source commits through `5a46dd0a3b59183319d04e9d84419a101684cc05`: synchronous nested read-only refresh scope with finally cleanup; detached settings defaults only in that scope; guard AF seed/legacy migration and P5 seed; delayed UX boot restores scope only if context still matches. No global save suppression, no clearing pending/diffs. Normal setup and explicit writes unchanged outside scope. Updated changed asset cache tags and exact existing cache assertions. Added sparse/nested settings and exception cleanup tests, retained original browser assertions, additional post-debounce diff/pending/scope assertions.
- Gate: exact candidate CI and real DOM sparse recovery; review for other indirect render mutations, legitimate initialization and user saves, all applicable WP1/WP2 and Security; no local full run, no release/merge/hosted changes. Codex-main to reconcile ownership and review. C01/D01 implementation remains dependent on accepted base; do not substitute green docs for financial acceptance.

### 2026-11-25 — FIN-V2 G01-QA checkpoint (#262)
- Isolated parent PR261 911e01df2e4d0c29edeb96cee68d91b8053a6263, main dab1a45; all four parent gates PASS. Decision 24abb758ff1cce8a66a9d7e1c230ca93ba2c79d1, test commit 65acbb13118fa7133125cb3d9b22cccb0b7aab24. Only existing Phase6 behavior test and append-only checkpoint files changed. Loads actual journal-engine.js and phase6-reporting.js in VM with synthetic ledger input; asserts draft exclusion, historical reversal and replacement, cutoff, gross debit/credit 490, signed balance and loss 50, and read-only input. Existing scenarios unchanged.
- Execution: no local full repo execution; run node scripts/phase6-behavior-check.mjs in existing Quality CI and verify exact final SHA. No claim of PASS until observed. Fixture is a read-model test, not actual posting, real browser/DB or complete report-status UX. Codex-main review; financial #229 remains open and separate. No runtime/SQL/production/merge/release.

### ۲۰۲۶-۱۱-۲۹ — ادامهٔ مستقیم C01 توسط Codex اصلی
مالک خواست خود این محیط ادامه دهد؛ انتظار برای محیط بیرونی برداشته شد. فهرست تعریف‌های مؤثر توابع مالی در `docs/agent-workflow/C01_EFFECTIVE_FUNCTIONS_2026-11-29.md` ثبت شد. گام بعد تأیید catalog آزمایشی و پیاده‌سازی تراکنش منبع+سند موقت و تأیید مستقل است. این checkpoint صرفاً پیش‌نیاز بررسی است؛ رفع Issue229 یا تغییر دیتابیس واقعی ادعا نمی‌شود.

## ۲۰۲۶-۱۱-۳۰ — اجرای مرحله‌ای و جمع‌بندی گیت‌هاب
هدف: هر مرحله خروجی کوچک، آزموده و ادغام‌شده داشته باشد؛ بستن پیشنهاد ردشده معادل رفع نیاز محصول نیست.

| مرحله | خروجی و معیار پایان | وضعیت واقعی |
|---|---|---|
| G01 | حفظ مانده افتتاحیه در گزارش، آزمون دفتر و مرورگر، ادغام مستقل در main و بررسی انتشار | PR264 و PR263 در شاخه توسعه ادغام؛ PR265 مستقل برای main در آزمون |
| C01 | ذخیره اتمی فاکتور خرید/فروش و سند موقت؛ قطعی‌سازی جداگانه مجاز؛ CAS، بازپخش درخواست، آزمون rollback و مرورگر | پیاده‌سازی سرور و فرم‌ها در جریان؛ هنوز آماده ادغام نیست |
| C02 | تعمیم ذخیره موقت به دریافت/پرداخت و چک، جلوگیری از ثبت دوباره اثر مالی | باز؛ وابسته به قرارداد پذیرفته‌شده C01 |
| C03 | تکمیل کنترل مجوز و وضعیت انبار، شمارش، کاردکس و جداسازی شرکت‌ها | مسائل245/246/223 باز |
| D01 | عطف تغییرناپذیر، شماره موقت و قطعی، حذف موقت و عدم مصرف مجدد شماره | پذیرش نهایی باز |
| R01 | گزارش با اسناد موقت/قطعی، سال مالی و امکان رسیدگی به سند از گزارش | باز |
| H01 | تطبیق و تبدیل اسناد تاریخی با حفظ رد حسابرسی و مالکیت شرکت تأییدشده | اجرا نشده؛ تبدیل گروهی از بسته انتشار جداست |
| U01 | آزمون واقعی منوها/نقش مدیر شرکت/ورود و پذیرش انتهابه‌انتها | پس از انتشار هر مرحله مربوط دوباره بررسی شود |

قواعد تحویل: درخواست مالک ثبت شود؛ نتیجه آزمون‌های همان نسخه ثبت شود؛ ادغام و انتشار جداگانه گزارش شوند؛ تغییرات مالی ناقص صرفاً برای خالی‌شدن فهرست ادغام نشوند. PR214/215/217/219/249 به‌عنوان پیشنهاد جایگزین ردشده بسته شدند و شاخه/تاریخچه حفظ شد.
