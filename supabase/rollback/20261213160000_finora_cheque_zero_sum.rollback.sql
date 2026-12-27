-- Rollback for 20261213160000_finora_cheque_zero_sum.sql
-- Restore the preceding two-sided-dimension definitions without undoing 131000/130900.
begin;
create or replace function public.finora_cheque_register_draft(p_cheque_id text, p_date text default null)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_owner   uuid;
  v_org     uuid;
  v_company text;
  v_fy      text;
  v_dir     text;
  v_contact text;
  v_amount  numeric;
  v_date    text;
  v_roles   record;
  v_dr_id   text;
  v_cr_id   text;
  v_dims    jsonb := '[]'::jsonb;
  v_result  jsonb;
  v_voucher_status text;
  v_source_data jsonb;
  v_expected_accounting_status text;
  v_rows    integer := 0;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select c.owner_id, c.organization_id, coalesce(c.data->>'companyId',''), coalesce(c.data->>'fiscalYearId',''),
         coalesce(c.data->>'direction',''), coalesce(c.data->>'contactId',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0)
    into v_owner, v_org, v_company, v_fy, v_dir, v_contact, v_amount
  from public.records c
  where c.collection='cheques' and c.id = p_cheque_id
  limit 1
  for update;

  if v_owner is null then raise exception 'FINORA_CHEQUE_NOT_FOUND: %', p_cheque_id; end if;
  if v_amount <= 0 then raise exception 'FINORA_CHEQUE_AMOUNT_INVALID: %', v_amount; end if;

  if v_fy = '' then
    select f.id into v_fy from public.records f
    where f.owner_id = v_owner and f.collection='fiscalYears'
      and coalesce(f.data->>'companyId','') = v_company
      and coalesce(f.data->>'status','open') = 'open'
    order by coalesce(f.data->>'startDate','') desc limit 1;
  end if;
  if v_fy is null or v_fy = '' then raise exception 'FINORA_FISCAL_YEAR_REQUIRED'; end if;

  v_date := coalesce(nullif(btrim(coalesce(p_date,'')),''), to_char(now(),'YYYY/MM/DD'));
  if v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', v_date;
  end if;

  select * into v_roles from public.finora_cheque_registration_roles(v_dir);
  if v_roles.debit_role is null or v_roles.credit_role is null then
    raise exception 'FINORA_CHEQUE_DIRECTION_INVALID: %', coalesce(nullif(v_dir,''),'(empty)');
  end if;

  v_dr_id := public.finora_account_id_by_code(v_owner, v_company,
             public.finora_cheque_account_map(v_owner, v_company, v_roles.debit_role));
  v_cr_id := public.finora_account_id_by_code(v_owner, v_company,
             public.finora_cheque_account_map(v_owner, v_company, v_roles.credit_role));
  if v_dr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_roles.debit_role; end if;
  if v_cr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_roles.credit_role; end if;

  -- بُعد طرف‌حساب فقط روی سطر حساب کنترل قرار می‌گیرد؛ سطر اسناد دریافتنی/پرداختنی نباید در دفتر طرف‌حساب خنثی‌سازی ایجاد کند. بدون بُعد کنترل، ثبت چک مجاز نیست چون هدف همین است
  -- که چک در دفتر طرف‌حساب دیده شود.
  if v_contact = '' then
    raise exception 'FINORA_CHEQUE_CONTACT_REQUIRED: ثبت چک بدون طرف‌حساب مجاز نیست';
  end if;
  select jsonb_build_array(jsonb_build_object(
           'dimensionTypeId', t.id, 'dimensionValueId', vl.id))
    into v_dims
  from public.records t
  join public.records vl
    on vl.owner_id = t.owner_id
   and vl.collection = 'dimensionValues'
   and coalesce(vl.data->>'active','true')::boolean
  where t.owner_id = v_owner
    and t.collection = 'dimensionTypes'
    and coalesce(t.data->>'code','') = 'COUNTERPARTY'
    and coalesce(t.data->>'companyId','') = v_company
    and vl.id = v_contact
    and coalesce(vl.data->>'dimensionTypeId','') = t.id
  limit 1;
  if v_dims is null then
    raise exception 'FINORA_CHEQUE_CONTACT_DIMENSION_MISSING: %', v_contact;
  end if;

  v_result := public.finora_post_event(jsonb_build_object(
    'eventId', 'CHQ-' || p_cheque_id || '-registration',
    'companyId', v_company,
    'fiscalYearId', v_fy,
    'date', v_date,
    'description', 'ثبت چک ' || p_cheque_id || ' (' || v_dir || ')',
    'reference', p_cheque_id,
    'voucherType', 'cheque',
    'sourceType', 'cheque_event',
    'sourceId', p_cheque_id || ':registration',
    'sourceVersion', 1,
    'mode', 'draft',
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_dr_id, 'debit', v_amount, 'credit', 0,
                         'description', 'ثبت چک — بدهکار',
                         'dimensions', case when v_roles.debit_role in ('counterpartyReceivable','counterpartyPayable')
                                            then v_dims else '[]'::jsonb end),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', 'ثبت چک — بستانکار',
                         'dimensions', case when v_roles.credit_role in ('counterpartyReceivable','counterpartyPayable')
                                            then v_dims else '[]'::jsonb end)
    )
  ));

  -- پیوند منبع و سند در همان تراکنش؛ در retry وضعیت موجود سند حفظ می‌شود.
  select coalesce(r.data->>'status','')
    into v_voucher_status
    from public.records r
   where r.owner_id=v_owner and r.organization_id=v_org
     and r.collection='journalVouchers' and r.id=v_result->>'voucherId'
   for update;
  if coalesce(v_voucher_status,'') not in ('draft','submitted','reviewed','posted','reversed') then
    raise exception 'FINORA_CHEQUE_VOUCHER_LINK_INVALID';
  end if;
  v_expected_accounting_status := case
    when v_voucher_status in ('posted','reversed') then 'posted' else 'draft' end;
  update public.records
     set data=(data-'accountingPostedAt')||jsonb_build_object(
       'journalVoucherId',v_result->>'voucherId',
       'accountingStatus',v_expected_accounting_status,
       'documentStatus',v_expected_accounting_status)
       ||case when v_voucher_status in ('posted','reversed')
          then jsonb_build_object('accountingPostedAt',coalesce(
            (select r.data->>'postedAt' from public.records r
              where r.owner_id=v_owner and r.organization_id=v_org
                and r.collection='journalVouchers' and r.id=v_result->>'voucherId'),
            now()::text))
          else '{}'::jsonb end
   where owner_id=v_owner and organization_id=v_org
     and collection='cheques' and id=p_cheque_id
     and coalesce(data->>'companyId','')=v_company
   returning data into v_source_data;
  if not found or v_source_data->>'journalVoucherId' is distinct from v_result->>'voucherId'
     or v_source_data->>'accountingStatus' is distinct from v_expected_accounting_status
     or v_source_data->>'documentStatus' is distinct from v_expected_accounting_status then
    raise exception 'FINORA_CHEQUE_SOURCE_LINK_CONFLICT';
  end if;

  return jsonb_build_object(
    'ok', true,
    'voucherId', v_result->>'voucherId',
    'status', v_voucher_status,
    'idempotent', coalesce((v_result->>'idempotent')::boolean, false),
    'direction', v_dir,
    'debitRole', v_roles.debit_role,
    'creditRole', v_roles.credit_role,
    'amount', v_amount
  );
end $$;

comment on function public.finora_cheque_register_draft(text,text) is
  'ثبت چک یک سند موقت پیوندی می‌سازد (idempotent) و بُعد طرف‌حساب روی هر دو سطر می‌گذارد. فاز ۳.';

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
  v_contact   text;
  v_amount    numeric;
  v_effect    record;
  v_dr_id     text;
  v_cr_id     text;
  v_dims      jsonb := '[]'::jsonb;
  v_event     jsonb;
  v_result    jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select c.owner_id, coalesce(c.data->>'companyId',''), coalesce(c.data->>'fiscalYearId',''),
         coalesce(c.data->>'direction',''), coalesce(c.data->>'contactId',''),
         coalesce(nullif(c.data->>'amount','')::numeric, 0)
    into v_owner, v_company, v_fy, v_dir, v_contact, v_amount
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

  if v_dr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.debit_role; end if;
  if v_cr_id is null then raise exception 'FINORA_CHEQUE_ACCOUNT_MISSING: %', v_effect.credit_role; end if;

  -- بُعد طرف‌حساب فقط برای سطر حساب کنترل طرف‌حساب درج می‌شود؛ سطرهای انتقال بین اسناد/بانک نباید ماندهٔ طرف‌حساب را خنثی یا جابه‌جا کنند.
  if v_contact <> '' then
    select jsonb_build_array(jsonb_build_object(
             'dimensionTypeId', t.id, 'dimensionValueId', vl.id))
      into v_dims
    from public.records t
    join public.records vl
      on vl.owner_id = t.owner_id
     and vl.collection = 'dimensionValues'
     and coalesce(vl.data->>'active','true')::boolean
    where t.owner_id = v_owner
      and t.collection = 'dimensionTypes'
      and coalesce(t.data->>'code','') = 'COUNTERPARTY'
      and coalesce(t.data->>'companyId','') = v_company
      and vl.id = v_contact
      and coalesce(vl.data->>'dimensionTypeId','') = t.id
    limit 1;
    v_dims := coalesce(v_dims, '[]'::jsonb);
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
    'mode', 'draft',   -- یافتهٔ b: تولد موقت؛ قطعی‌سازی اقدام جداست
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', v_dr_id, 'debit', v_amount, 'credit', 0,
                         'description', p_from || '→' || p_to,
                         'dimensions', case when v_effect.debit_role in ('counterpartyReceivable','counterpartyPayable')
                                            then v_dims else '[]'::jsonb end),
      jsonb_build_object('accountId', v_cr_id, 'debit', 0, 'credit', v_amount,
                         'description', p_from || '→' || p_to,
                         'dimensions', case when v_effect.credit_role in ('counterpartyReceivable','counterpartyPayable')
                                            then v_dims else '[]'::jsonb end)
    )
  );

  v_result := public.finora_post_event(v_event);

  return jsonb_build_object(
    'ok', true,
    'voucherId', v_result->>'voucherId',
    'number', v_result->>'number',
    'status', 'draft',
    'idempotent', coalesce((v_result->>'idempotent')::boolean, false),
    'amount', v_amount,
    'debitRole', v_effect.debit_role,
    'creditRole', v_effect.credit_role,
    'counterpartyDimensionLines', jsonb_array_length(v_dims) > 0
      and (v_effect.debit_role in ('counterpartyReceivable','counterpartyPayable')
        or v_effect.credit_role in ('counterpartyReceivable','counterpartyPayable'))
  );
end $$;

comment on function public.finora_cheque_post_effect(text, text, text, text) is
  'اثر دفتری انتقال چک؛ سند موقت می‌زاید (قطعی‌سازی با انسان) و بُعد COUNTERPARTY را از contactId روی هر دو سطر می‌نویسد. رفع یافته‌های b و c، فاز ۳.';

drop function if exists public.finora_cheque_counterparty_side(text,text,text);
drop function if exists public.finora_cheque_dimension_line_count(text,jsonb);

grant execute on function public.finora_cheque_register_draft(text,text) to authenticated;
grant execute on function public.finora_cheque_post_effect(text,text,text,text) to authenticated, service_role;
commit;
