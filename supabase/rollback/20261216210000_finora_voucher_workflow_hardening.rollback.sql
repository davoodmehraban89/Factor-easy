\set ON_ERROR_STOP on

-- Run ONLY against a disposable database/clone after applying
-- 20261216210000_finora_voucher_workflow_hardening.sql.
-- This restores the last pre-candidate function definitions and unchanged ACLs.
-- For voucher RPCs intentionally hardened by the candidate, it preserves the
-- safer authenticated-only ACLs and explicitly verifies anon/PUBLIC remain denied.
-- It does not target or connect to Production.

-- Remove candidate-only trigger before restoring prior RPC definitions.
drop trigger if exists trg_finora_voucher_write_guard on public.records;
drop function if exists public.finora_voucher_write_guard();

-- Remove the new explicit-organization queue overload before restoring the old contract.
drop function if exists public.finora_voucher_queue(uuid,uuid,text,text);

-- Restore the pre-candidate source posting function and its SECURITY INVOKER contract.
\ir ../migrations/20261211110000_finora_post_event_draft_mode.sql
drop function if exists private.finora_post_event_finalize(text,uuid,text,numeric,numeric);

-- Restore the pre-candidate voucher lifecycle and queue RPCs.
\ir ../migrations/20261213110000_finora_voucher_review_finalize.sql

-- Restore the pre-candidate numbering/reopen preflight helper.
\ir ../migrations/20261213120000_finora_reopen_posted_to_draft.sql

-- Restore the pre-candidate company test-mode helpers.
\ir ../migrations/20261213130000_finora_company_test_mode.sql

-- Restore the company-boundary version of finora_voucher_delete; it is the
-- latest pre-candidate definition and must follow the base lifecycle migration.
\ir ../migrations/20261213140000_finora_company_boundary.sql

-- Restore the pre-candidate owner-scoped bulk reopen and owner helper functions.
\ir ../migrations/20261213170000_finora_reopen_org_scope.sql

-- Restore the pre-candidate test-mode/delete/snapshot RPCs and helper ACLs.
\ir ../migrations/20261213180000_finora_delete_snapshot.sql

-- Recreated SECURITY DEFINER company helpers must retain the hardened empty
-- search_path after their legacy definitions are restored. All referenced
-- relations and application functions in these bodies are schema-qualified.
alter function public.finora_require_company_access(uuid,text,text) set search_path = '';
alter function public.finora_company_allowed(uuid,uuid,text) set search_path = '';
alter function public.finora_voucher_company_boundary_guard() set search_path = '';
alter function public.finora_require_org_owner(uuid,text) set search_path = '';
alter function public.finora_require_test_mode(uuid,text,text) set search_path = '';
alter function public.finora_reset_linked_source(text,text,uuid,uuid) set search_path = '';
alter function public.finora_reverse_voucher(text,text,text) set search_path = '';

-- The restored company-boundary migration grants authenticated access to
-- company_allowed for backward compatibility. Keep this arbitrary-user helper
-- private even after rollback: only the SECURITY DEFINER access gate may call it.
revoke all on function public.finora_company_allowed(uuid,uuid,text) from public, anon, authenticated, service_role;

-- Retain the candidate's least-privilege boundary for internal helpers.
-- A rollback must not re-expose helper RPCs to authenticated clients.
revoke all on function public.finora_post_reversal_event(text,text) from public, anon, authenticated;
revoke all on function public.finora_voucher_has_any(uuid,uuid,text,text[]) from public, anon, authenticated;

-- Remove candidate-only helper overloads after callers have been restored.
drop function if exists public.finora_post_reversal_event(text,uuid,uuid,text);
drop function if exists public.finora_voucher_assign_final_number_for(text,uuid,uuid);
drop function if exists public.finora_reset_linked_source(text,text,uuid,uuid,text,uuid);
drop function if exists public.finora_reset_linked_source(text,text,uuid,uuid,uuid);

-- Fail closed if the old signatures/ACLs were not restored or candidate overloads remain.
do $$
begin
  if to_regprocedure('private.finora_post_event_finalize(text,uuid,text,numeric,numeric)') is not null then
    raise exception 'ROLLBACK_FAILED: private posting finalizer remains';
  end if;
  if to_regprocedure('public.finora_voucher_write_guard()') is not null
     or exists(select 1 from pg_trigger where tgname='trg_finora_voucher_write_guard' and not tgisinternal) then
    raise exception 'ROLLBACK_FAILED: candidate voucher write guard remains';
  end if;
  if to_regprocedure('public.finora_voucher_queue(uuid,text,text)') is null then
    raise exception 'ROLLBACK_FAILED: legacy finora_voucher_queue signature missing';
  end if;
  if to_regprocedure('public.finora_voucher_queue(uuid,uuid,text,text)') is not null then
    raise exception 'ROLLBACK_FAILED: candidate finora_voucher_queue overload remains';
  end if;
  if to_regprocedure('public.finora_post_reversal_event(text,uuid,uuid,text)') is not null then
    raise exception 'ROLLBACK_FAILED: candidate reversal helper remains';
  end if;
  if to_regprocedure('public.finora_voucher_assign_final_number_for(text,uuid,uuid)') is not null then
    raise exception 'ROLLBACK_FAILED: candidate final-number helper remains';
  end if;
  if to_regprocedure('public.finora_assert_numbering_installed()') is null then
    raise exception 'ROLLBACK_FAILED: numbering preflight helper missing';
  end if;
  if to_regprocedure('public.finora_reopen_all_posted(uuid,boolean,text,text)') is null then
    raise exception 'ROLLBACK_FAILED: bulk reopen function missing';
  end if;
  if to_regprocedure('public.finora_require_org_owner(uuid,text)') is null then
    raise exception 'ROLLBACK_FAILED: owner helper missing';
  end if;
  if to_regprocedure('public.finora_reopen_plan(uuid)') is null then
    raise exception 'ROLLBACK_FAILED: reopen plan helper missing';
  end if;
  if to_regprocedure('public.finora_reopen_verify(uuid)') is null then
    raise exception 'ROLLBACK_FAILED: reopen verify helper missing';
  end if;
  if to_regprocedure('public.finora_test_mode_enabled(uuid,text)') is null then
    raise exception 'ROLLBACK_FAILED: test-mode reader missing';
  end if;
  if to_regprocedure('public.finora_require_test_mode(uuid,text,text)') is null then
    raise exception 'ROLLBACK_FAILED: test-mode gate missing';
  end if;
  if to_regprocedure('public.finora_test_mode_set(uuid,text,boolean,text)') is null then
    raise exception 'ROLLBACK_FAILED: test-mode setter missing';
  end if;
  if to_regprocedure('public.finora_reset_linked_source(text,text,uuid,uuid)') is null then
    raise exception 'ROLLBACK_FAILED: source reset helper missing';
  end if;
  if has_function_privilege('authenticated',
    'public.finora_post_reversal_event(text,text)','EXECUTE')
    or has_function_privilege('anon','public.finora_post_reversal_event(text,text)','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: internal reversal helper is exposed';
  end if;
  if has_function_privilege('authenticated',
    'public.finora_voucher_has_any(uuid,uuid,text,text[])','EXECUTE')
    or has_function_privilege('anon','public.finora_voucher_has_any(uuid,uuid,text,text[])','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: internal capability helper is exposed';
  end if;
  if has_function_privilege('anon','public.finora_assert_numbering_installed()','EXECUTE')
     or has_function_privilege('authenticated','public.finora_assert_numbering_installed()','EXECUTE')
     or has_function_privilege('service_role','public.finora_assert_numbering_installed()','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: internal numbering assertion helper is externally executable';
  end if;
  if has_function_privilege('anon','public.finora_voucher_company_boundary_guard()','EXECUTE')
     or has_function_privilege('authenticated','public.finora_voucher_company_boundary_guard()','EXECUTE')
     or has_function_privilege('service_role','public.finora_voucher_company_boundary_guard()','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: trigger-only company-boundary guard is externally executable';
  end if;
  if has_function_privilege('anon','public.finora_company_allowed(uuid,uuid,text)','EXECUTE')
     or has_function_privilege('authenticated','public.finora_company_allowed(uuid,uuid,text)','EXECUTE')
     or has_function_privilege('service_role','public.finora_company_allowed(uuid,uuid,text)','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: arbitrary-user company_allowed helper is externally executable';
  end if;
  if not coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_require_company_access(uuid,text,text)'::regprocedure),array[]::text[]) @> array['search_path=""']::text[]
     or not coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_company_allowed(uuid,uuid,text)'::regprocedure),array[]::text[]) @> array['search_path=""']::text[]
     or not coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_voucher_company_boundary_guard()'::regprocedure),array[]::text[]) @> array['search_path=""']::text[]
     or not coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_require_org_owner(uuid,text)'::regprocedure),array[]::text[]) @> array['search_path=""']::text[]
     or not coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_require_test_mode(uuid,text,text)'::regprocedure),array[]::text[]) @> array['search_path=""']::text[]
     or not coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_reset_linked_source(text,text,uuid,uuid)'::regprocedure),array[]::text[]) @> array['search_path=""']::text[]
     or not coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_reverse_voucher(text,text,text)'::regprocedure),array[]::text[]) @> array['search_path=""']::text[] then
    raise exception 'ROLLBACK_FAILED: company boundary helper search_path hardening was not preserved';
  end if;
  -- Keep the candidate's intentional least-privilege ACLs for user-facing
  -- voucher RPCs; rollback restores definitions but must not re-expose anon/PUBLIC.
  if not has_function_privilege('authenticated',
    'public.finora_voucher_transition(text,text,text)','EXECUTE')
    or has_function_privilege('anon',
    'public.finora_voucher_transition(text,text,text)','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: voucher transition ACL is not least-privilege';
  end if;
  if not has_function_privilege('authenticated',
    'public.finora_voucher_delete(text,text)','EXECUTE')
    or has_function_privilege('anon',
    'public.finora_voucher_delete(text,text)','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: voucher delete ACL is not least-privilege';
  end if;
  if not has_function_privilege('authenticated',
    'public.finora_voucher_direct_delete(text,text)','EXECUTE')
    or has_function_privilege('anon',
    'public.finora_voucher_direct_delete(text,text)','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: direct-delete ACL is not least-privilege';
  end if;
  if not has_function_privilege('authenticated',
    'public.finora_voucher_return_to_draft(text,text)','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: authenticated return-to-draft ACL not restored';
  end if;
  if has_function_privilege('anon',
    'public.finora_voucher_return_to_draft(text,text)','EXECUTE') then
    raise exception 'ROLLBACK_FAILED: anon can execute return-to-draft';
  end if;
end
$$;

create or replace function public.finora_stock_move(p_payload jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_wh     text := p_payload->>'warehouseCode';
  v_item   text := p_payload->>'itemCode';
  v_kind   text := p_payload->>'kind';
  v_qty    numeric := nullif(p_payload->>'qty','')::numeric;
  v_cost   numeric := nullif(p_payload->>'unitCost','')::numeric;
  v_date   text := p_payload->>'date';
  v_idem   text := p_payload->>'idempotencyKey';
  v_company text;
  v_existing uuid;
  v_avail  numeric;
  v_id     uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  if v_kind is null or v_kind not in ('opening','in','out','adjustment_in','adjustment_out','transfer_in','transfer_out') then
    raise exception 'FINORA_STOCK_KIND_INVALID: %', coalesce(v_kind,'null');
  end if;

  if coalesce(v_qty,0) <= 0 then
    raise exception 'FINORA_STOCK_QTY_INVALID: qty must be positive (direction comes from kind)';
  end if;

  if v_date is null or v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', coalesce(v_date,'null');
  end if;

  if v_kind in ('in','opening','adjustment_in','transfer_in') and v_cost is null then
    raise exception 'FINORA_STOCK_COST_REQUIRED: incoming movement needs unitCost';
  end if;

  select company_id into v_company from public.finora_warehouses w
  where w.owner_id = v_uid and w.code = v_wh and w.active limit 1;
  if v_company is null then
    raise exception 'FINORA_WAREHOUSE_UNKNOWN: %', v_wh;
  end if;

  -- idempotency: اگر همین کلید قبلاً ثبت شده، همان حرکت برگردانده می‌شود
  if v_idem is not null then
    select id into v_existing from public.finora_stock_movements s
    where s.owner_id = v_uid and s.idempotency_key = v_idem limit 1;
    if v_existing is not null then
      return jsonb_build_object('ok', true, 'movementId', v_existing, 'duplicate', true);
    end if;
  end if;

  -- موجودی منفی ممنوع (بدون قفل‌های خیالی؛ محاسبه از همان ردیف‌ها)
  if v_kind in ('out','adjustment_out','transfer_out') then
    select p.qty into v_avail from public.finora_stock_position(v_wh, v_item) p;
    if coalesce(v_avail,0) < v_qty then
      raise exception 'FINORA_STOCK_INSUFFICIENT: available % requested %', coalesce(v_avail,0), v_qty;
    end if;
  end if;

  insert into public.finora_stock_movements(
    owner_id, company_id, warehouse_code, item_code, kind, qty, unit_cost, v_date,
    source_type, source_id, idempotency_key)
  values (v_uid, v_company, v_wh, v_item, v_kind, v_qty, v_cost, v_date,
          p_payload->>'sourceType', p_payload->>'sourceId', v_idem)
  returning id into v_id;

  return jsonb_build_object(
    'ok', true,
    'movementId', v_id,
    'duplicate', false,
    'position', (select jsonb_build_object('qty', p.qty, 'avgCost', p.avg_cost, 'value', p.value_total)
                 from public.finora_stock_position(v_wh, v_item) p)
  );
end $$;

comment on function public.finora_stock_move(jsonb) is null;

select 'ROLLBACK_OK: voucher workflow candidate reverted to 20261213110000/13170000/13180000 definitions' as result;
