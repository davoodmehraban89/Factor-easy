-- Allow the controlled reopen path to clear the source posting timestamp.
-- All non-reopen payload keys remain immutable; voucher state must already be draft.
BEGIN;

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
  v_reeopen_fields text[] := array['accountingStatus','documentStatus','accountingPostedAt',
                                   'reopenedAt','reopenedBy','updatedAt'];
  v_financial text[] := array['invoices','purchases','payments','expenses','cheques',
                              'contractStatements','payrollRuns','employeeBenefitAccruals','pettyCashTransactions'];
  v_birth_allowed text[] := array['','draft','reversed'];
begin
  if (tg_op <> 'INSERT' and old.collection <> all(v_financial))
     or (tg_op = 'INSERT' and new.collection <> all(v_financial)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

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

  -- بی‌اثر: مجاز است
  if tg_op = 'UPDATE' and new.data = old.data then
    return new;
  end if;

  -- ⬇️ مسیر مجازِ تازه: بازگشایی. سند دفتری دیگر قطعی/برگشتی نیست و فقط
  --    فیلدهای دفتری به draft برمی‌گردند.
  if tg_op = 'UPDATE'
     and coalesce(v_voucher_status,'') not in ('posted','reversed')
     -- وضعیت دفتری: یا به draft برمی‌گردد (نوشتن واقعی)، یا اصلاً دست نمی‌خورد.
     -- شرط دوم لازم است: وقتی فقط فیلد مالی دیگری لمس شود و accountingStatus
     -- از قبل draft باشد، پیام باید «تغییر مالی ممنوع» باشد، نه «سند قفل است
     -- چون سند دفتری‌اش قطعی است» — و آن سند قطعی نیست.
     and coalesce(new.data->>'accountingStatus', old.data->>'accountingStatus') = 'draft'
     and coalesce(old.data->>'accountingStatus','') in ('posted','draft','')
     and (new.data - v_reeopen_fields) = (old.data - v_reeopen_fields) then
    return new;
  end if;

  raise exception 'source record linked to posted/reversed accounting history is immutable';
end $$;

comment on function public.finora_guard_posted_source_records() is
  'سند منبع: تولد فقط پیش‌نویس · قطعی‌شدن فقط با سند دفتری · پس از قطعی تغییرناپذیر، مگر بازگشاییِ سند دفتری (بازگشت به draft).';

COMMIT;
