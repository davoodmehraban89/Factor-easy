do $rollback_check$
declare
  v_guard text;
  v_reopen text;
begin
  select pg_get_functiondef('public.finora_guard_posted_journal()'::regprocedure) into v_guard;
  select pg_get_functiondef('public.finora_voucher_return_to_draft(text,text)'::regprocedure) into v_reopen;
  if position('finora.voucher_reopen_authorized' in v_guard)>0 then
    raise exception 'FAIL: reopen bypass remains after rollback';
  end if;
  if position('FINORA_FINAL_NUMBER_NOT_LATEST' in v_reopen)>0 then
    raise exception 'FAIL: final counter LIFO guard remains after rollback';
  end if;
  if position('public.finora_reset_linked_source' in v_reopen)=0 then
    raise exception 'FAIL: original source-reset call was not restored';
  end if;
  raise notice 'PASS: reopen-numbering rollback restored original immutable guard and reopen function';
end
$rollback_check$;
