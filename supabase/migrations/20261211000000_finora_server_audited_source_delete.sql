-- =====================================================================
-- F02 — حذف حسابرسی‌شدهٔ «سند منبع + سند دفتریِ وابسته» در یک تراکنش
-- =====================================================================
-- هدف: وقتی یک پیش‌نویس مالی (فاکتور پیش‌نویس، دریافت، پرداخت، هزینه، ...)
-- هنوز سند حسابداریِ قطعیِ وابسته دارد، حذفش نباید نیمه‌کاره بماند و نباید
-- هیچ‌جای کلاینت تصمیم بگیرد. این تابع، در یک تراکنش:
--   ۱) مالکیت، اشتراک و شرکت را می‌سنجد (منبع باید در همان شرکتِ کاربر باشد)؛
--   ۲) سند دفتریِ وابسته (journalVouchers + journalLines + journalLineDimensions)
--      را می‌یابد؛ اگر سند **پیش‌نویس** است با منبع حذف می‌شود؛ اگر
--      **قطعی/برگشتی** است، پیش از هر نوشتنی رد می‌شود تا تاریخچهٔ حسابداری
--      (و گارد سند منبع که آن را تثبیت کرده) نقض نشود؛
--   ۳) منبع و ردیف‌های وابسته‌اش را حذف می‌کند؛
--   ۴) **دقیقاً یک** رکورد حسابرسی (collection=phase5Audit، action=delete) می‌نویسد؛
--   ۵) هر خطا ⇒ rollback کامل: نه منبع نیمه‌حذف، نه حسابرسیِ بی‌حذف.
--
-- قرارداد خروجی (jsonb):
--   {ok:true, source:{collection,id}, voucher:{id,number,mode:'deleted'|'none'},
--    removed:{lines:n,dimensions:n}, audit:{id,action:'delete'}, idempotent:false}
--   {ok:true, idempotent:true}  ⇒ پیش‌تر حذف شده بود (همان نتیجه، بدون رکورد دوم)
-- کدهای خطا (پایدار، برای کلاینت):
--   FINORA_AUTH_REQUIRED, FINORA_LICENSE_REQUIRED, FINORA_SOURCE_NOT_FOUND,
--   FINORA_SOURCE_COMPANY_MISMATCH, FINORA_DELETE_FORBIDDEN, FINORA_SOURCE_POSTED_IMMUTABLE
--
-- rollback: drop function if exists public.finora_delete_source_with_dependents(text,text,text);
-- =====================================================================
create or replace function public.finora_delete_source_with_dependents(
  p_collection text,
  p_id text,
  p_company text default null
) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_src public.records;
  v_company text := coalesce(p_company,'');
  v_voucher_id text := '';
  v_voucher public.records;
  v_voucher_status text := '';
  v_voucher_number text := '';
  v_lines int := 0;
  v_dims int := 0;
  v_mode text := 'none';
  v_audit_id text;
  v_removed_source int := 0;
  v_dept_colls text[];
  v_child text;
  v_child_rows int;
  v_removed_children jsonb := '{}'::jsonb;
begin
  if v_uid is null then
    raise exception 'FINORA_AUTH_REQUIRED' using errcode='42501';
  end if;
  if not public.has_active_license() then
    raise exception 'FINORA_LICENSE_REQUIRED' using errcode='42501';
  end if;
  if coalesce(p_collection,'') = '' or coalesce(p_id,'') = '' then
    raise exception 'FINORA_SOURCE_NOT_FOUND' using errcode='22023';
  end if;

  -- (۱) منبع همین کاربر؛ شرکت باید یکی باشد (نه فقط «مالک»).
  select * into v_src from public.records r
   where r.owner_id = v_uid and r.collection = p_collection and r.id = p_id
   for update;
  if not found then
    -- حذف تکراری: نتیجهٔ همان حذف قبلی، بدون رکورد حسابرسی دوم.
    if exists (select 1 from public.records a
                where a.owner_id = v_uid and a.collection = 'phase5Audit'
                  and a.data->>'action' = 'delete'
                  and a.data->>'entityCollection' = p_collection
                  and a.data->>'entityId' = p_id) then
      return jsonb_build_object('ok', true, 'idempotent', true);
    end if;
    raise exception 'FINORA_SOURCE_NOT_FOUND' using errcode='P0002';
  end if;

  v_org := v_src.organization_id;
  if v_company <> '' and coalesce(v_src.data->>'companyId','') <> '' and coalesce(v_src.data->>'companyId','') <> v_company then
    raise exception 'FINORA_SOURCE_COMPANY_MISMATCH' using errcode='22023';
  end if;

  -- (۲) سند دفتریِ وابسته به همین منبع
  select * into v_voucher from public.records r
   where r.owner_id = v_uid and r.collection = 'journalVouchers'
     and coalesce(r.data->>'sourceType','') = any(array[p_collection,
         case p_collection when 'invoices' then 'sale' when 'purchases' then 'purchase'
              when 'payments' then 'receipt' when 'expenses' then 'expense' else p_collection end])
     and coalesce(r.data->>'sourceId','') = p_id
   order by (coalesce(r.data->>'status','') in ('posted','reversed')) desc
   limit 1;

  if found then
    v_voucher_id := v_voucher.id;
    v_voucher_status := coalesce(v_voucher.data->>'status','');
    v_voucher_number := coalesce(v_voucher.data->>'number','');

    -- سند قطعی/برگشتی = تاریخچهٔ حسابداری تثبیت‌شده. گارد موجود مخزن
    -- (finora_guard_posted_source_records) هم همین را برای منبع اجبار می‌کند.
    -- پس پیش از هر نوشتنی رد می‌کنیم: نه سند دست می‌خورد، نه منبع، نه حسابرسی.
    if v_voucher_status in ('posted','reversed') then
      raise exception 'FINORA_SOURCE_POSTED_IMMUTABLE: %', v_voucher_id using errcode='42501';
    end if;

    -- سند پیش‌نویس (بدون تاریخچهٔ تثبیت‌شده): با ردیف‌هایش حذف می‌شود.
    delete from public.records where owner_id = v_uid and collection = 'journalLineDimensions'
       and data->>'voucherId' = v_voucher_id;
    get diagnostics v_dims = row_count;
    delete from public.records where owner_id = v_uid and collection = 'journalLines'
       and data->>'voucherId' = v_voucher_id;
    get diagnostics v_lines = row_count;
    delete from public.records where owner_id = v_uid and collection = 'journalVouchers' and id = v_voucher_id;
    v_mode := 'deleted';
  end if;

  -- (۲ب) ردیف‌های وابستهٔ منبع (مثلاً invoiceLines) در همان تراکنش
  v_dept_colls := array[
    case p_collection when 'invoices' then 'invoiceLines' when 'purchases' then 'purchaseLines'
         when 'journalVouchers' then 'journalLines' else p_collection || 'Lines' end,
    'stockMovements'
  ];
  foreach v_child in array v_dept_colls loop
    delete from public.records r
     where r.owner_id = v_uid and r.collection = v_child
       and coalesce(r.data->>'invoiceId', r.data->>'sourceId', '') = p_id;
    get diagnostics v_child_rows = row_count;
    if v_child_rows > 0 then
      v_removed_children := v_removed_children || jsonb_build_object(v_child, v_child_rows);
    end if;
  end loop;

  -- (۳) منبع
  delete from public.records where owner_id = v_uid and collection = p_collection and id = p_id;
  get diagnostics v_removed_source = row_count;
  if v_removed_source <> 1 then
    raise exception 'FINORA_SOURCE_NOT_FOUND' using errcode='P0002';
  end if;

  -- (۴) دقیقاً یک رکورد حسابرسی
  v_audit_id := 'P5A_DEL_' || replace(gen_random_uuid()::text, '-', '');
  insert into public.records(owner_id, organization_id, collection, id, data)
  values (v_uid, v_org, 'phase5Audit', v_audit_id, jsonb_build_object(
    'action','delete',
    'entity', case p_collection when 'invoices' then 'invoice' when 'purchases' then 'purchase'
              when 'payments' then 'payment' when 'expenses' then 'expense' else trim(trailing 's' from p_collection) end,
    'entityCollection', p_collection,
    'entityId', p_id,
    'label', coalesce(v_src.data->>'number', v_src.data->>'name', p_id),
    'companyId', coalesce(v_src.data->>'companyId',''),
    'before', jsonb_build_object('data', v_src.data, 'voucherId', v_voucher_id, 'voucherStatus', v_voucher_status),
    'after', null,
    'voucherMode', v_mode,
    'dependentRows', v_removed_children,
    'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ));

  return jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'source', jsonb_build_object('collection', p_collection, 'id', p_id),
    'voucher', jsonb_build_object('id', v_voucher_id, 'number', v_voucher_number, 'mode', v_mode),
    'removed', jsonb_build_object('lines', v_lines, 'dimensions', v_dims) || v_removed_children,
    'audit', jsonb_build_object('id', v_audit_id, 'action', 'delete')
  );
end $$;

comment on function public.finora_delete_source_with_dependents(text,text,text) is
  'F02: حذف سند منبع به‌همراه سند دفتری/ردیف‌های وابسته در یک تراکنش، با دقیقاً یک رکورد حسابرسی؛ سند قطعی فقط برگشت می‌خورد.';

revoke all on function public.finora_delete_source_with_dependents(text,text,text) from public, anon;
grant execute on function public.finora_delete_source_with_dependents(text,text,text) to authenticated;
