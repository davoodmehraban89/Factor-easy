# PKT-R2-01 — گزارش تطبیق تخصیص‌های تاریخی

**مالک پیشنهادی:** ایجنت داده (read-only) · **وابسته به:** ADR-007 · **حجم:** ۲–۳ روز

## هدف
پیش از اعمال سخت‌گیرانهٔ سقف تخصیص روی دادهٔ واقعی، مشخص شود کدام اسناد موجود
از سقف گذشته‌اند، تا اصلاح با برگشت انجام شود — نه با حذف.

## ورودی‌های مجاز
- فقط خواندن از `public.records` (collection های `payments`, `invoices`, `purchases`).
- استفاده از توابع موجود: `finora_payment_allocation_consistency`, `finora_allocation_totals`.

## ممنوعیت‌های سخت
- ❌ هیچ UPDATE/DELETE روی داده.
- ❌ هیچ تغییر schema، RLS یا Auth.
- ❌ هیچ فرضی دربارهٔ معنای `amount` بدون تأیید مالک.
- ❌ اجرا روی Production بدون پنجرهٔ تأییدشده و بکاپ.

## پذیرش
- خروجی CSV با ستون‌های: نوع، شناسهٔ فاکتور، سقف، جمع تخصیص، اختلاف، شناسهٔ اسناد درگیر.
- جمع اختلاف‌ها با گزارش `finora_payment_allocation_consistency` برابر باشد.
- برای هر ردیف متخلف، پیشنهاد اصلاح (کدام سند برگشت بخورد) نوشته شود.

## دستور
```sql
select * from public.finora_payment_allocation_consistency('<owner_uuid>');
```

## تحویل
`artifacts/allocation-reconciliation-<date>.csv` + یک صفحه توضیح فارسی.
