# وضعیت ادغام R0/R1

**PR:** #266 · **merge commit:** `85526cf` · **تاریخ:** 2026-12-06

این شاخه در `main` ادغام شد. اجزای واردشده:

| مسیر | محتوا |
|---|---|
| `supabase/migrations/20261206000000_finora_atomic_posting_engine.sql` | `finora_post_event`, `finora_reverse_voucher`, `finora_sync_records_v2`, تریگر بستن شکاف P0 |
| `supabase/tests/posting/` | ۴۰ gate روی PostgreSQL ۱۶ ایزوله |
| `js/posting-engine-client.js` | آداپتور RPC + ۱۷ gate قرارداد |
| `scripts/agents/` | ۸ ایجنت، دفتر شاهد زنجیره‌ای، صحت‌سنج مستقل |
| `docs/master-spec/` | سند مادر ۲۶۰ فصلی (SHA-256 تأییدشده) |
| `docs/adr/ADR-001..006` | شش تصمیم حاکم |

## وضعیت CI روی `main`

- Quality checks: ✅
- Security checks (CodeQL): ✅ بدون هشدار جدید
- Release gate: ✅
- Deploy gated Pages: خطای موقت GitHub (`Deployment failed, try again later`) — build و artifact سالم بود؛ نیاز به re-run دارد.

## گام بعدی (R2)

از بسته‌های `PKT-R1-01` (سیم‌کشی آزمون‌های SQL) و `PKT-R1-02` (آداپتور کلاینت — بدون حذف `jePost`).
