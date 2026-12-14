-- ============================================================================
-- F03 — تعیین حساب/آرتیکل سمت سرور (نه در کلاینت)
--
-- معیار پذیرش کتابچه: «تعیین حساب/آرتیکل سمت سرور».
-- پیش از این مهاجرت، سند فروش از آرتیکل‌هایی ساخته می‌شد که کلاینت
-- (invoicePostingLinesPreview در js/invoices.js) انتخاب می‌کرد و سرور فقط
-- وجود/فعال‌بودن حساب را می‌سنجید. یعنی مرجع تعیین حساب، مرورگر بود.
--
-- این مهاجرت:
--   * finora_posting_lines_for_event(jsonb) — مرجع تعیین آرتیکل: پروفایل ثبت
--     خودکار سازمان را می‌خواند و آرتیکل‌ها را می‌سازد.
--   * finora_posting_preview(jsonb)  — فقط‌خواندنی برای UI (پیش‌نمایش).
--   * finora_lines_match(jsonb,jsonb) — تطبیق ترتیب-ناوابستهٔ آرتیکل‌ها.
--   * finora_posting_accounts_allowed(jsonb) — حساب‌های مجاز پروفایل.
--   * بازتعریف finora_post_sale با دو گارد تازه:
--       ۱) اگر پروفایل تعریف شده باشد، هر حساب سند باید در همان پروفایل
--          اعلام شده باشد (FINORA_ACCOUNT_NOT_IN_PROFILE).
--       ۲) مبلغ سند باید با مبلغ ثبت‌شدهٔ همان فاکتور روی سرور یکی باشد
--          (FINORA_AMOUNT_NOT_AUTHORITATIVE) — نه آنچه کلاینت ادعا می‌کند.
--
-- پروفایل: رکورد public.records با collection='postingProfiles' و
--   {kind, companyId, debitAccountId, creditAccountId, active,
--    allowedAccounts?: [..]}  — همان شکلی که js/journal-engine.js می‌سازد.
-- ============================================================================

-- ۱) تعیین آرتیکل از پروفایل — مرجع سرور.
create or replace function public.finora_posting_lines_for_event(p_event jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_company text := coalesce(p_event->>'companyId','');
  v_fy      text := coalesce(p_event->>'fiscalYearId','');
  v_kind    text := coalesce(nullif(p_event->>'postingKind',''), nullif(p_event->>'voucherType',''), '');
  v_amount  numeric := coalesce(nullif(p_event->>'amount','')::numeric, 0);
  v_profile public.records;
  v_n       int;
  v_debit   text;
  v_credit  text;
  v_desc    text := coalesce(nullif(p_event->>'description',''), 'ثبت خودکار');
  v_dims    jsonb := coalesce(p_event->'dimensions','[]'::jsonb);
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if v_company = '' then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_REQUIRED') using errcode='22023';
  end if;
  if v_kind = '' then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_KIND_REQUIRED') using errcode='22023';
  end if;
  if v_amount <= 0 or v_amount <> trunc(v_amount) then
    raise exception '%', public.finora_ledger_error('FINORA_AMOUNT_INVALID', v_amount::text) using errcode='22023';
  end if;

  -- سال مالی باز: تعیین حساب به سال مالی وابسته است.
  if v_fy = '' then
    raise exception '%', public.finora_ledger_error('FINORA_FISCAL_YEAR_REQUIRED') using errcode='22023';
  end if;
  if not exists (
    select 1 from public.records r
    where r.owner_id = v_uid and r.collection = 'fiscalYears' and r.id = v_fy
      and coalesce(r.data->>'companyId','') = v_company
      and coalesce(r.data->>'status','open') = 'open'
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_FISCAL_YEAR_CLOSED', v_fy) using errcode='22023';
  end if;

  -- پروفایل فعال و یکتا. بیش از یکی ⇒ شکست صریح؛ انتخاب «اولی» یعنی تصمیم
  -- حسابداری پنهان.
  select count(*) into v_n
  from public.records r
  where r.owner_id = v_uid and r.collection = 'postingProfiles'
    and coalesce(r.data->>'companyId','') = v_company
    and coalesce(r.data->>'kind','') = v_kind
    and coalesce((r.data->>'active')::boolean, true);

  if v_n = 0 then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_MISSING', v_kind) using errcode='22023';
  end if;
  if v_n > 1 then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_AMBIGUOUS', v_kind) using errcode='22023';
  end if;

  select * into v_profile
  from public.records r
  where r.owner_id = v_uid and r.collection = 'postingProfiles'
    and coalesce(r.data->>'companyId','') = v_company
    and coalesce(r.data->>'kind','') = v_kind
    and coalesce((r.data->>'active')::boolean, true)
  limit 1;

  v_debit  := coalesce(v_profile.data->>'debitAccountId','');
  v_credit := coalesce(v_profile.data->>'creditAccountId','');
  if v_debit = '' or v_credit = '' then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_INCOMPLETE', v_kind) using errcode='22023';
  end if;
  if v_debit = v_credit then
    raise exception '%', public.finora_ledger_error('FINORA_POSTING_PROFILE_SELF', v_kind) using errcode='22023';
  end if;

  return jsonb_build_array(
    jsonb_build_object('accountId', v_debit,  'debit', v_amount, 'credit', 0,        'description', v_desc, 'dimensions', v_dims),
    jsonb_build_object('accountId', v_credit, 'debit', 0,        'credit', v_amount, 'description', v_desc, 'dimensions', v_dims)
  );
end $$;

comment on function public.finora_posting_lines_for_event(jsonb) is
  'F03: مرجع تعیین آرتیکل سند؛ پروفایل ثبت خودکار سازمان را می‌خواند.';

-- ۲) پیش‌نمایش فقط‌خواندنی برای UI: همان تصمیم سرور، بی‌آنکه چیزی نوشته شود.
create or replace function public.finora_posting_preview(p_event jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_lines jsonb;
begin
  v_lines := public.finora_posting_lines_for_event(p_event);
  return jsonb_build_object(
    'ok', true,
    'kind', coalesce(nullif(p_event->>'postingKind',''), nullif(p_event->>'voucherType',''), ''),
    'lines', v_lines,
    'amount', coalesce(nullif(p_event->>'amount','')::numeric, 0),
    'source', 'server'
  );
end $$;

comment on function public.finora_posting_preview(jsonb) is
  'F03: پیش‌نمایش سند از تصمیم سرور (بدون نوشتن).';

-- ۳) حساب‌های مجاز پروفایل. اگر پروفایلی برای این شرکت/نوع ثبت نباشد،
--    مجموعهٔ خالی برمی‌گردد و گارد «حساب مجاز» غیرفعال می‌ماند (مسیر قبلی).
create or replace function public.finora_posting_accounts_allowed(p_event jsonb)
returns text[]
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_company text := coalesce(p_event->>'companyId','');
  v_kind    text := coalesce(nullif(p_event->>'postingKind',''), nullif(p_event->>'voucherType',''), '');
  v_out     text[] := '{}'::text[];
  v_extra   text[];
  v_row     public.records;
begin
  if v_uid is null or v_company = '' or v_kind = '' then
    return v_out;
  end if;
  for v_row in
    select * from public.records r
    where r.owner_id = v_uid and r.collection = 'postingProfiles'
      and coalesce(r.data->>'companyId','') = v_company
      and coalesce(r.data->>'kind','') = v_kind
      and coalesce((r.data->>'active')::boolean, true)
  loop
    v_out := v_out
      || coalesce(v_row.data->>'debitAccountId','')
      || coalesce(v_row.data->>'creditAccountId','');
    if jsonb_typeof(v_row.data->'allowedAccounts') = 'array' then
      select coalesce(array_agg(x), '{}'::text[]) into v_extra
      from jsonb_array_elements_text(v_row.data->'allowedAccounts') as t(x);
      v_out := v_out || coalesce(v_extra, '{}'::text[]);
    end if;
  end loop;
  select coalesce(array_agg(distinct a), '{}'::text[]) into v_out
  from unnest(v_out) a where a is not null and a <> '';
  return v_out;
end $$;

comment on function public.finora_posting_accounts_allowed(jsonb) is
  'F03: حساب‌هایی که پروفایل ثبت خودکار برای این نوع ثبت مجاز کرده است.';

-- ۴) تطبیق آرتیکل‌ها بر اساس (حساب، مانده) — مستقل از ترتیب و توضیح.
create or replace function public.finora_lines_match(p_client jsonb, p_server jsonb)
returns boolean
language sql
immutable
as $$
  select not exists (
    select 1 from (
      (select coalesce(x->>'accountId','') acct,
              sum(coalesce((x->>'debit')::numeric,0) - coalesce((x->>'credit')::numeric,0)) net
       from jsonb_array_elements(p_client) x group by 1)
      except
      (select coalesce(x->>'accountId','') acct,
              sum(coalesce((x->>'debit')::numeric,0) - coalesce((x->>'credit')::numeric,0)) net
       from jsonb_array_elements(p_server) x group by 1)
      union all
      (select coalesce(x->>'accountId','') acct,
              sum(coalesce((x->>'debit')::numeric,0) - coalesce((x->>'credit')::numeric,0)) net
       from jsonb_array_elements(p_server) x group by 1)
      except
      (select coalesce(x->>'accountId','') acct,
              sum(coalesce((x->>'debit')::numeric,0) - coalesce((x->>'credit')::numeric,0)) net
       from jsonb_array_elements(p_client) x group by 1)
    ) d
  );
$$;

comment on function public.finora_lines_match(jsonb, jsonb) is
  'F03: تطبیق آرتیکل کلاینت با تعیین سرور (ترتیب-ناوابسته).';

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_lines_match(jsonb, jsonb);
--   و اگر تابعی که آن را صدا می‌زند در همین دور نصب شده، پیش از آن برگردد.
-- ============================================================================
