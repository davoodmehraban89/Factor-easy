-- ============================================================================
-- فاز ۳ — اثر دفتری چهک: تولد موقت + بُعد طرف‌حساب (رفع یافته‌های b و c)
--
-- دو یافتهٔ تأییدشده با گیت DIR-05 و DIR-06:
--   (b) سندِ انتقال چک مستقیماً posted می‌شد و از دروازهٔ فاز ۲ نمی‌گذشت.
--   (c) آرتیکل‌های چک هیچ بُعدی نداشتند؛ «دفتر طرف‌حساب» بی‌داده می‌ماند.
--
-- تصمیم مالک (۲۰۲۶-۱۲-۱۲):
--   * سند چهک **موقت** می‌زاید و موقت می‌ماند. سند چهک را کسی «تهیه» نکرده که
--     بازبینش با او فرق کند؛ پس قطعی‌سازی خودکار یا SoD را دور می‌زد یا نیاز به
--     استثنای مستند داشت. قطعی‌سازی با انسان و از finora_voucher_transition است.
--     (گزینهٔ «موقت بماند؛ انسان قطعی کند».)
--   * بُعد COUNTERPARTY فقط روی سطر حساب کنترل طرف‌حساب نوشته می‌شود؛
--     سطرهای انتقال بین اسناد/بانک نباید ماندهٔ طرف‌حساب را خنثی یا جابه‌جا کنند.
--     اگر نوع بُعد یا مقدار متناظر موجود/فعال نباشد، بُعدی نوشته نمی‌شود و سند
--     سالم می‌ماند (خروجی: counterpartyDimensionLines=false) — نه سقوط خاموش.
--
-- idempotency: اگر سند از قبل باشد (تداخل eventId) همان برگردانده می‌شود و
-- وضعیتش دست نمی‌خورد — همان قرارداد پیش از فاز ۳.
--
-- برگشت (rollback): دوباره اعمال 20261206040000_finora_cheque_ledger.sql
-- ============================================================================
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
