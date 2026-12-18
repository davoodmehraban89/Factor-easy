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

select 'ROLLBACK_OK: voucher workflow candidate reverted to 20261213110000/13170000/13180000 definitions' as result;
