-- ============================================================================
-- FINORA — حسابرسی یکپارچگی «منبع ↔ سند ↔ آرتیکل» (فقط‌خواندنی)
-- ============================================================================
-- ⚠️ وضعیت: **اعمال‌نشده**. پیش‌نویس؛ اجرا روی Supabase واقعی نیازمند مجوز
--    صریح است. این تابع هیچ چیزی نمی‌نویسد، هیچ تاریخی را اصلاح نمی‌کند و
--    هیچ سندی نمی‌سازد؛ فقط گزارش می‌دهد.
--
-- چرا لازم است: پیش از هر قطعی‌سازی سرورمحور یا مهاجرت، باید بدانیم دادهٔ موجود
-- چند مورد ناسازگار دارد. تا وقتی این عدد اندازه‌گیری نشود، «تطبیق داده» ادعاست.
-- هر یافته دقیقاً همان شکافی است که روی PostgreSQL واقعی اثبات شد:
--
--   SOURCE_POSTED_WITHOUT_LINK    منبع posted ولی بدون journalVoucherId  (F01)
--   SOURCE_LINKED_BUT_DRAFT       منبع به سند posted وصل است ولی خودش draft (F01)
--   SOURCE_LINK_INVALID           پیوند به سند ناموجود یا غیرposted        (F02)
--   SOURCE_LINK_MISMATCH          سند به منبع دیگری/شرکت دیگر اشاره می‌کند (F02)
--   VOUCHER_WITHOUT_LINES         سند posted با کمتر از دو آرتیکل
--   VOUCHER_LINES_UNBALANCED      جمع بدهکار/بستانکار سند با آرتیکل‌ها نمی‌خواند
--   VOUCHER_LINE_SUM_MISMATCH     جمع آرتیکل‌ها با totalDebit/totalCredit نمی‌خواند
--   VOUCHER_LINE_COMPANY_MISMATCH آرتیکل به شرکت دیگری تعلق دارد
--   VOUCHER_NUMBER_DUPLICATE      شمارهٔ تکراری در همان شرکت/سال مالی (دادهٔ قدیمی)
--   VOUCHER_AUDIT_MISSING         سند موتور ثبت بدون رکورد ممیزی متناظر
--
-- دامنه: فقط رکوردهای همان کاربر فراخوان (SECURITY INVOKER ⇒ RLS اعمال می‌شود).
-- خروجی: (code, companyId, recordId, detail) — بدون متن آزاد حساس.
--
-- برگشت (rollback):
--   drop function if exists public.finora_ledger_integrity_findings();
-- ============================================================================

create or replace function public.finora_ledger_integrity_findings()
returns table (code text, company_id text, record_id text, detail text)
language sql
stable
security invoker
set search_path = public
as $$
  with fin as (
    select r.collection, r.id, r.data
    from public.records r
    where r.collection in ('invoices','purchases','payments','expenses')
  ), vou as (
    select r.id, r.data
    from public.records r
    where r.collection = 'journalVouchers'
  ), lines as (
    select r.data
    from public.records r
    where r.collection = 'journalLines'
  ), line_totals as (
    select data->>'voucherId' as voucher_id,
           count(*)::int as n,
           coalesce(sum(coalesce((data->>'debit')::numeric,0)),0) as debit,
           coalesce(sum(coalesce((data->>'credit')::numeric,0)),0) as credit
    from lines
    group by data->>'voucherId'
  )
  select 'SOURCE_POSTED_WITHOUT_LINK', coalesce(f.data->>'companyId',''), f.id,
         'accountingStatus=posted but journalVoucherId is empty'
  from fin f
  where coalesce(f.data->>'accountingStatus','') = 'posted'
    and coalesce(f.data->>'journalVoucherId','') = ''

  union all
  select 'SOURCE_LINKED_BUT_DRAFT', coalesce(f.data->>'companyId',''), f.id,
         'linked to a posted voucher but accountingStatus=' || coalesce(nullif(f.data->>'accountingStatus',''),'<empty>')
  from fin f
  join vou v on v.id = f.data->>'journalVoucherId'
  where coalesce(v.data->>'status','') = 'posted'
    and coalesce(f.data->>'accountingStatus','') not in ('posted','reversed')

  union all
  select 'SOURCE_LINK_INVALID', coalesce(f.data->>'companyId',''), f.id,
         'journalVoucherId=' || coalesce(f.data->>'journalVoucherId','') || ' status=' || coalesce(nullif(v.data->>'status',''),'<missing>')
  from fin f
  left join vou v on v.id = f.data->>'journalVoucherId'
  where coalesce(f.data->>'journalVoucherId','') <> ''
    and coalesce(v.data->>'status','') not in ('posted','reversed')

  union all
  select 'SOURCE_LINK_MISMATCH', coalesce(f.data->>'companyId',''), f.id,
         'voucher ' || v.id || ' points to ' || coalesce(v.data->>'sourceType','?') || '/' || coalesce(v.data->>'sourceId','?')
  from fin f
  join vou v on v.id = f.data->>'journalVoucherId'
  where coalesce(f.data->>'journalVoucherId','') <> ''
    and (coalesce(v.data->>'sourceId','') <> f.id
         or coalesce(v.data->>'companyId','') <> coalesce(f.data->>'companyId',''))

  union all
  select 'VOUCHER_WITHOUT_LINES', coalesce(v.data->>'companyId',''), v.id,
         'posted voucher has ' || coalesce(t.n,0)::text || ' line(s)'
  from vou v
  left join line_totals t on t.voucher_id = v.id
  where coalesce(v.data->>'status','') = 'posted'
    and coalesce(t.n,0) < 2

  union all
  select 'VOUCHER_LINES_UNBALANCED', coalesce(v.data->>'companyId',''), v.id,
         'lines debit=' || t.debit::text || ' credit=' || t.credit::text
  from vou v
  join line_totals t on t.voucher_id = v.id
  where coalesce(v.data->>'status','') = 'posted'
    and t.debit <> t.credit

  union all
  select 'VOUCHER_LINE_SUM_MISMATCH', coalesce(v.data->>'companyId',''), v.id,
         'stored debit=' || coalesce(v.data->>'totalDebit','?') || ' credit=' || coalesce(v.data->>'totalCredit','?')
           || ' lines debit=' || t.debit::text || ' credit=' || t.credit::text
  from vou v
  join line_totals t on t.voucher_id = v.id
  where coalesce(v.data->>'status','') = 'posted'
    and (coalesce((v.data->>'totalDebit')::numeric,-1) <> t.debit
         or coalesce((v.data->>'totalCredit')::numeric,-1) <> t.credit)

  union all
  select 'VOUCHER_LINE_COMPANY_MISMATCH', coalesce(v.data->>'companyId',''), v.id,
         -- پرانتز لازم است: بدون آن عملگر || ورودی متن را «unknown» می‌گذارد و
         -- PGlite/Day.js آن را به jsonb تفسیر می‌کند (خطای typed JSON در gیت).
         'line ' || (l.data->>'lineNo') || ' belongs to company ' || coalesce(l.data->>'companyId','<empty>')
  from vou v
  join lines l on l.data->>'voucherId' = v.id
  where coalesce(l.data->>'companyId','') <> coalesce(v.data->>'companyId','')

  union all
  -- نکتهٔ سازگاری: PGlite/Day.js متن را در حالت «unknown» به پارامتر jsonb تفسیر
  -- می‌کند و group by روی عبارت ->> با خطای invalid input syntax for type json
  -- شکست می‌خورد. جمع‌زدن با CTE نوع ستون را صریح می‌کند و در PostgreSQL هم
  -- دقیقاً همان نتیجه را می‌دهد.
  select 'VOUCHER_NUMBER_DUPLICATE', dup.company_id, dup.record_id, dup.detail
  from (
    select key.company_id, min(key.record_id) as record_id,
           'number ' || key.number || ' used ' || count(*)::text || ' times' as detail
    from (
      select coalesce(v.data->>'companyId','')::text as company_id,
             coalesce(v.data->>'fiscalYearId','')::text as fiscal_year_id,
             coalesce(v.data->>'number','')::text as number,
             v.id::text as record_id
      from vou v
      where coalesce(v.data->>'status','') in ('posted','reversed')
    ) key
    group by key.company_id, key.fiscal_year_id, key.number
    having count(*) > 1
  ) dup

  union all
  select 'VOUCHER_AUDIT_MISSING', coalesce(v.data->>'companyId',''), v.id,
         'posted by ' || coalesce(v.data->>'postingEngine','?') || ' without enterpriseAudit row'
  from vou v
  where coalesce(v.data->>'status','') = 'posted'
    and coalesce(v.data->>'postingEngine','') <> ''
    and not exists (
      select 1 from public.records a
      where a.collection = 'enterpriseAudit'
        and a.data->>'entity' = 'journalVoucher'
        and a.data->>'entityId' = v.id
    )
$$;

comment on function public.finora_ledger_integrity_findings() is
  'حسابرسی فقط‌خواندنی یکپارچگی منبع/سند/آرتیکل برای کاربر جاری. هیچ داده‌ای را تغییر نمی‌دهد.';

revoke all on function public.finora_ledger_integrity_findings() from public, anon;
grant execute on function public.finora_ledger_integrity_findings() to authenticated;
