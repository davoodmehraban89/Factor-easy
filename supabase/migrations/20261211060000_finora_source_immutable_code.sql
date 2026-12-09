-- ============================================================================
-- F03 — پیام قابل‌ردیابی برای «سند منبعِ قطعی‌شده».
--
-- نقص اثبات‌شده (گیت F03-LEG-1): رد شدن درست بود (هیچ نوشتنی رخ نمی‌داد) ولی
-- پیام فقط انگلیسی و **بی‌کد** بود؛ کلاینت نمی‌توانست آن را به فارسی توضیح دهد
-- و کاربر فقط متن خام سرور را می‌دید — همان الگویی که قبلاً در فروش دیده شد.
--
-- اصلاح: همان تریگر، همان منطق، فقط پیام با کد FINORA_SOURCE_IMMUTABLE و hint.
-- متن انگلیسی در ادامهٔ پیام می‌ماند تا مصرف‌کننده‌های فعلی نشکنند.
-- هیچ تغییر رفتاری/داده‌ای ندارد.
--
-- برگشت (rollback): دوباره اعمال 20261206140000_finora_birth_not_posted.sql
-- ============================================================================

create or replace function public.finora_guard_posted_source_records()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old_voucher text := coalesce(old.data->>'journalVoucherId','');
  v_new_voucher text := '';
  v_old_status  text := coalesce(old.data->>'accountingStatus','');
  v_new_status  text := '';
  v_voucher_status text := '';
  v_source_locked boolean := false;
  v_financial text[] := array['invoices','purchases','payments','expenses','cheques',
                              'contractStatements','payrollRuns','employeeBenefitAccruals','pettyCashTransactions'];
  v_birth_allowed text[] := array['','draft','reversed'];
begin
  -- مجموعه‌های غیرمالی دست‌نخورده رد می‌شوند
  if (tg_op <> 'INSERT' and old.collection <> all(v_financial))
     or (tg_op = 'INSERT' and new.collection <> all(v_financial)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- (۰) نوع دادهٔ وضعیت باید رشته یا غایب/تهی باشد.
  -- بدون این بررسی، `accountingStatus: ["posted"]` به متن تبدیل می‌شود و پیام
  -- «نمی‌تواند با ["posted"] متولد شود» می‌دهد — درست ولی گیج‌کننده. نوع غلط
  -- باید نوع غلط گزارش شود.
  if (new.data ? 'accountingStatus')
     and jsonb_typeof(new.data->'accountingStatus') not in ('string', 'null') then
    raise exception 'FINORA_ACCOUNTING_STATUS_TYPE: accountingStatus must be a string, got %',
      jsonb_typeof(new.data->'accountingStatus')
      using hint = 'The accounting status is a controlled vocabulary, not free-form JSON.';
  end if;

  ---------------------------------------------------------------- (۱) تولد
  if tg_op = 'INSERT' then
    v_new_status := coalesce(new.data->>'accountingStatus','');
    if not (v_new_status = any(v_birth_allowed)) then
      raise exception 'FINORA_SOURCE_BORN_POSTED: a financial record cannot be born as %, only draft',
        coalesce(nullif(v_new_status,''),'(empty)')
        using hint = 'Post it through the ledger; accounting status is a result, not an input.';
    end if;
    return new;
  end if;

  ------------------------------------------------- (۲) وضعیت قطعی بی‌سند
  if tg_op = 'UPDATE' then
    v_new_status := coalesce(new.data->>'accountingStatus','');
    v_new_voucher := coalesce(new.data->>'journalVoucherId','');

    -- وضعیت تازه‌تازه «قطعی» شده است
    --
    -- ⚠️ این شاخه باید *پیش از* قفل اجرا شود و بلافاصله برگردد. دلیلش یک تضاد
    -- واقعی است که با آزمون پیدا شد: اگر سند دفتر قطعی باشد، «قفل سند منبع»
    -- فعال است؛ ولی برای قطعی‌شدنِ سند منبع، سند دفتر باید قطعی باشد. نتیجه:
    -- هیچ ترتیبی کار نمی‌کرد و مسیر مجاز کامل بسته بود.
    -- حل: همین یک انتقال، آخرین نوشتن مجاز است و از قفل معاف است — به شرط
    -- اینکه هیچ فیلد دیگری در همان دستور دست نخورد.
    if v_new_status = 'posted' and v_old_status <> 'posted' then
      if v_new_voucher = '' then
        raise exception 'FINORA_POSTED_WITHOUT_VOUCHER: accounting status cannot become posted without a journal voucher'
          using hint = 'Create the journal voucher first, then link it.';
      end if;
      select coalesce(r.data->>'status','') into v_voucher_status
        from public.records r
       where r.owner_id = new.owner_id
         and r.collection = 'journalVouchers'
         and r.id = v_new_voucher;
      if coalesce(v_voucher_status,'') <> 'posted' then
        raise exception 'FINORA_POSTED_WITHOUT_VOUCHER: journal voucher % is not posted (status=%)',
          v_new_voucher, coalesce(nullif(v_voucher_status,''),'(missing)')
          using hint = 'A source record may only be posted against a posted voucher.';
      end if;

      -- کدام فیلدها مجازند همراه قطعی‌شدن تغییر کنند؟
      --   • فیلدهای دفتری خودِ قطعی‌شدن
      --   • journalVoucherId — ولی فقط اگر قبلاً خالی بوده باشد
      -- دلیل: `jePostSourceRecord` در js/journal-engine.js ارجاع و وضعیت را در
      -- یک نوشتن می‌فرستد. ممنوع کردن ارجاع، برنامه را در میدان می‌شکند (گیت
      -- POS-14 همین را گرفت). ولی جابه‌جا کردن ارجاعِ موجود بهانه‌ای برای عوض
      -- کردن سند دفتر می‌شود؛ آن ممنوع می‌ماند (POS-15).
      if v_old_voucher <> '' and v_new_voucher is distinct from v_old_voucher then
        raise exception 'FINORA_POST_WITH_EDITS: a record cannot switch its journal voucher while becoming posted'
          using hint = 'The voucher link is set once, before posting.';
      end if;

      if (new.data - array['accountingStatus','accountingVersion','postedAt','accountingPostedAt',
                            'documentStatus','documentPostedAt','journalVoucherId','updatedAt'])
         = (old.data - array['accountingStatus','accountingVersion','postedAt','accountingPostedAt',
                             'documentStatus','documentPostedAt','journalVoucherId','updatedAt']) then
        return new;
      end if;
      raise exception 'FINORA_POST_WITH_EDITS: a record cannot become posted in the same statement as other edits'
        using hint = 'Post the source record alone; edits belong before posting.';
    end if;
  end if;

  ------------------------------------- (۳) قفل سند منبع (رفتار موجود، حفظ‌شده)
  if v_old_voucher <> '' then
    select coalesce(r.data->>'status','') into v_voucher_status
      from public.records r
     where r.owner_id = old.owner_id
       and r.collection = 'journalVouchers'
       and r.id = v_old_voucher;
  end if;

  if (tg_op = 'UPDATE' and v_new_voucher <> '') then
    select coalesce(r.data->>'status','') into v_voucher_status
      from public.records r
     where r.owner_id = old.owner_id
       and r.collection = 'journalVouchers'
       and r.id = v_new_voucher;
  end if;

  v_source_locked :=
       v_old_status = 'posted'
    or (old.collection = 'cheques' and coalesce(old.data->>'status','') in ('cleared','bounced','cancelled'))
    or (old.collection = 'contractStatements' and coalesce(old.data->>'status','') in ('posted','reversed'))
    or (old.collection in ('payrollRuns','employeeBenefitAccruals','pettyCashTransactions')
        and coalesce(old.data->>'status','') in ('posted','reversed'))
    or coalesce(v_voucher_status,'') in ('posted','reversed');

  if not v_source_locked then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- بی‌اثر: مجاز است (به‌روزرسانی تکراری همان داده)
  if tg_op = 'UPDATE' and new.data = old.data then
    return new;
  end if;

  -- پیام با کد: تا کلاینت بتواند آن را به فارسی و با اقدام روشن نشان دهد.
  -- متن انگلیسی قبلی در پیام باقی می‌ماند (سازگاری با مصرف‌کننده‌های فعلی) و
  -- کد پیش از آن می‌آید تا هر دو طرف یک الگو داشته باشند: CODE: detail.
  raise exception 'FINORA_SOURCE_IMMUTABLE: source record linked to posted/reversed accounting history is immutable'
    using errcode='42501',
          hint = 'A posted source is corrected by a new reversing record, not by rewriting it.'
          ;
end $$;
