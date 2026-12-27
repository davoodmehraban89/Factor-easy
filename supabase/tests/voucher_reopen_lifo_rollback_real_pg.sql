do $rollback_check$
declare
  v_guard text := pg_catalog.pg_get_functiondef('public.finora_guard_posted_journal()'::regprocedure);
  v_reopen text := pg_catalog.pg_get_functiondef('public.finora_voucher_return_to_draft(text,text)'::regprocedure);
  v_bulk text := pg_catalog.pg_get_functiondef('public.finora_reopen_all_posted(uuid,boolean,text,text)'::regprocedure);
begin
  if position('finora.voucher_reopen' in v_guard)>0
     or position('finora.voucher_reopen_authorized' in v_guard)>0 then
    raise exception 'FAIL: posted-journal guard still contains LIFO reopen bypass';
  end if;
  if position('FINORA_FINAL_NUMBER_NOT_LATEST' in v_reopen)>0
     or position('finora.voucher_reopen' in v_reopen)>0
     or position('finora.voucher_reopen_authorized' in v_reopen)>0 then
    raise exception 'FAIL: single reopen function still contains LIFO candidate';
  end if;
  if position('finora.voucher_reopen' in v_bulk)>0 then
    raise exception 'FAIL: bulk reopen function still contains candidate GUC';
  end if;
  raise notice 'PASS: LIFO reopen rollback restored prior function definitions';
end
$rollback_check$;
