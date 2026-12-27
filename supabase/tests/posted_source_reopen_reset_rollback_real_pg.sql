DO $$
DECLARE
  v_definition text;
  v_allowlist text;
BEGIN
  SELECT pg_get_functiondef('public.finora_guard_posted_source_records()'::regprocedure)
    INTO v_definition;

  SELECT (regexp_match(v_definition, 'v_reeopen_fields text\[\] := ([^;]*);'))[1]
    INTO v_allowlist;

  IF v_allowlist IS NULL THEN
    RAISE EXCEPTION 'rollback lost the posted-source reopen field allowlist';
  END IF;
  IF v_allowlist LIKE '%accountingPostedAt%' THEN
    RAISE EXCEPTION 'rollback retained accountingPostedAt in the reopen-only allowlist: %', v_allowlist;
  END IF;
  IF v_allowlist NOT LIKE '%accountingStatus%'
     OR v_allowlist NOT LIKE '%documentStatus%'
     OR v_allowlist NOT LIKE '%reopenedAt%'
     OR v_allowlist NOT LIKE '%reopenedBy%'
     OR v_allowlist NOT LIKE '%updatedAt%' THEN
    RAISE EXCEPTION 'rollback did not restore the exact prior reopen allowlist: %', v_allowlist;
  END IF;

  RAISE NOTICE 'PASS: rollback restored the prior posted-source guard allowlist';
END
$$;
