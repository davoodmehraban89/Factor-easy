# محیط آزمایشی مستقل ورود (Auth و دیتابیس واقعی، محلی)

هدف: سنجش ورود از دکمهٔ ورود تا یک نمای کاری روی **Auth و پایگاه‌دادهٔ واقعی**،
بدون حساب میزبانی‌شده و بدون رمز/توکن واقعی. هیچ‌چیز این پوشه به محیط عملیاتی
وصل نمی‌شود؛ همه‌چیز روی `127.0.0.1` و در پوشهٔ موقت `/home/user/stack` می‌ماند.

اجزا (همه از پیش‌ساخته‌های رسمی، در زمان اجرا دانلود می‌شوند؛ در مخزن ذخیره نمی‌شوند):
- PostgreSQL 16 (بستهٔ embedded)
- GoTrue (Auth) نسخهٔ ۲
- PostgREST 16
- مهاجرت‌های واقعی مخزن (`supabase/migrations`, 106 فایل)

## اجرا
```bash
bash scripts/local-stack/up.sh          # ساخت/راه‌اندازی پشته و دادهٔ ساختگی
FINORA_ENV_EMAIL=owner.test@finora.local FINORA_ENV_PASSWORD=<رمز محلی ساختگی> \
  npx playwright test scripts/login-environment.spec.js --workers=1
bash scripts/local-stack/down.sh
```

`owner.test@finora.local` کاربر **ساختگی** همین پایگاه‌دادهٔ محلی است؛ رمز آن در
`scripts/local-stack/.env.local` (git-ignored) ساخته می‌شود. هیچ رمزی از مالک
خواسته نمی‌شود و هیچ دادهٔ عملیاتی خوانده نمی‌شود.

## چه چیزی اثبات می‌شود
- سناریوهای `ENV-1/ENV-2` در `scripts/login-environment.spec.js`
- نتیجهٔ محلی، این محیط آزمایشی، سایت عمومی و دستگاه مالک در
  `docs/EXECUTION_STATUS.md` **جدا** ثبت می‌شوند.
