-- Rollback for 20261213090000_finora_cheque_post_effect_phase3.sql
-- Restore the pre-candidate ledger effect function from 20261206040000.
begin;
create or replace function public.finora_cheque_post_effect(
  p_cheque_id text,
  p_from text,
  p_to text,
  p_date text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_owner     uuid;
  v_company   text;
  v_fy        text;
  v_dir       text;
  v_amount    numeric;
  v_effect    record;
  v_dr_id     text;
  v_cr_id     text;
  v_event     jsonb;
  v_result    jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select c.owner_id, coalesce(c.data->>'companyId',''), coalesce(c.data->>'fiscalYearId',''),
         coalesce(c.data->>'direction',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0)
    into v_owner, v_company, v_fy, v_dir, v_amount
  from public.records c
  where c.collection = 'cheques' and c.id = p_cheque_id
  limit 1;

  if v_owner is null then raise exception 'FINORA_CHEQUE_NOT_FOUND: %', p_cheque_id; end if;
  if v_amount <= 0 then raise exception 'FINORA_CHEQUE_AMOUNT_INVALID: %', v_amount; end if;

  -- سال مالی: اگر روی چک نبود، سال باز شرکت
  if v_fy = '' then
    select f.id into v_fy from public.records f
    where f.owner_id = v_owner and f.collection='fiscalYears'
      and coalesce(f.data->>'companyId','') = v_company
      and coalesce(f.data->>'status','open') = 'open'
    order by coalesce(f.data->>'startDate','') desc limit 1;
  end if;
  if v_fy is null or v_fy = '' then
    raise exception 'FINORA_FISCAL_YEAR_REQUIRED';
  end if;

  select * into v_effect from public.finora_cheque_ledger_effect(p_from, p_to, v_dir);
  if not found or not v_effect.has_effect then
    return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'no-ledger-effect');
  end if;

  v_dr_id := public.finora_account_id_by_code(v_owner, v_company, public.finora_cheque_account_map(v_owner, v_company, v_effect.debit_role));
  v_cr_id := public.finora_account_id_by_code(v_owner, v_company, public.finora_cheque_account_map(v_owner, v_company, v_effect.credit_role));

  if v_dr_id is null then
    raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.debit_role;
  end if;
  if v_cr_id is null then
    raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.credit_role;
  end if;

  v_event := jsonb_build_object(
    'eventId', 'CHQ-' || p_cheque_id || '-' || p_to,
    'companyId', v_company,
    'fiscalYearId', v_fy,
    'date', p_date,
    'description', 'چک ' || p_cheque_id || ': ' || p_from || ' → ' || p_to,
    'reference', p_cheque_id,
    'voucherType', 'cheque',
    'sourceType', 'cheque_event',
    'sourceId', p_cheque_id || ':' || p_to,
    'sourceVersion', 1,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_dr_id, 'debit', v_amount, 'credit', 0,
                         'description', p_from || '→' || p_to),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', p_from || '→' || p_to)
    )
  );

  v_result := public.finora_post_event(v_event);

  -- نکته: تاریخچهٔ چک append-only است و هر UPDATE را رد می‌کند (ADR-009)؛
  -- پس پیوند سند از طریق sourceType/sourceId خودِ سند انجام می‌شود، نه با
  -- نوشتن روی تاریخچه. این را گیت P02-x می‌سنجد.

  return jsonb_build_object(
    'ok', true,
    'voucherId', v_result->>'voucherId',
    'number', v_result->>'number',
    'idempotent', coalesce((v_result->>'idempotent')::boolean, false),
    'amount', v_amount,
    'debitRole', v_effect.debit_role,
    'creditRole', v_effect.credit_role
  );
end $$;

grant execute on function public.finora_cheque_post_effect(text,text,text,text) to authenticated, service_role;
comment on function public.finora_cheque_post_effect(text,text,text,text) is null;
commit;
