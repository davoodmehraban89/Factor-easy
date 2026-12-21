-- 20261222020000_finora_reverse_transition_guard.sql
-- Candidate-only: allow only the authorized server reversal transition through
-- the posted-journal immutability guard. No production data is touched.
create or replace function public.finora_guard_posted_journal()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $fn$
declare
  old_status text := old.data->>'status';
  new_status text;
  v_trusted_reopen boolean := current_user in ('postgres','supabase_admin','supabase_migrations_admin')
    and coalesce(pg_catalog.current_setting('finora.voucher_reopen',true),'') =
      'bulk:'||old.organization_id::text||':'||coalesce(auth.uid()::text,'');
  v_trusted_reverse boolean := current_user in ('postgres','supabase_admin','supabase_migrations_admin')
    and coalesce(pg_catalog.current_setting('finora.voucher_reverse_authorized',true),'') =
      old.id||':'||old.organization_id::text||':'||coalesce(auth.uid()::text,'');
  v_actor text := coalesce(auth.uid()::text,'');
  v_actor_reopen boolean := current_user in ('postgres','supabase_admin','supabase_migrations_admin')
    and coalesce(pg_catalog.current_setting('finora.voucher_reopen_authorized',true),'')
    = old.id||':'||coalesce(auth.uid()::text,'');
  v_reopen_keys text[] := array[
    'status','finalNumber','postedAt','postedBy','reviewedBy','finalizedBy',
    'finalizedAt','officialDate','adjustmentApprovedBy','statusReason','date',
    'returnedToDraftAt','returnedToDraftBy','reopenedAt','reopenedBy','statusChangedAt',
    'reversalVoucherId','reversedAt','reversalOf','correctionReversalId'
  ]::text[];
begin
  if tg_op='DELETE' then
    if old.collection='journalVouchers' and old_status in ('posted','reversed') then
      raise exception 'posted/reversed journal voucher is immutable';
    end if;
    return old;
  end if;
  if old.collection <> 'journalVouchers' or old_status not in ('posted','reversed') then
    return new;
  end if;

  new_status := new.data->>'status';
  -- A posted voucher may become reversed only through the SECURITY DEFINER
  -- transition gateway. The GUC binds the exact voucher, organization and JWT actor;
  -- the matching reversal draft must already exist in the same tenant and fiscal scope.
  if old_status='posted' and new_status='reversed'
     and v_trusted_reverse
     and (old.data - array['status','reversalVoucherId','reversedAt','statusChangedAt']) is not distinct from
         (new.data - array['status','reversalVoucherId','reversedAt','statusChangedAt'])
     and coalesce(new.data->>'reversalVoucherId','')<>''
     and coalesce(new.data->>'reversedAt','')<>''
     and coalesce(new.data->>'statusChangedAt','')<>''
     and exists (
       select 1
         from public.records rev
        where rev.collection='journalVouchers'
          and rev.id=new.data->>'reversalVoucherId'
          and rev.organization_id=old.organization_id
          and rev.owner_id=old.owner_id
          and coalesce(rev.data->>'companyId','')=coalesce(old.data->>'companyId','')
          and coalesce(rev.data->>'fiscalYearId','')=coalesce(old.data->>'fiscalYearId','')
          and rev.data->>'status'='draft'
          and rev.data->>'voucherType'='reversal'
          and rev.data->>'sourceType'='reversal'
          and rev.data->>'sourceId'=old.id
          and rev.data->>'reversalOf'=old.id
          and rev.data->>'isReversal'='true'
     ) then
    return new;
  end if;

  -- Bulk reopen remains restricted to trusted SECURITY DEFINER owner workflows.
  -- Single reopen is bound to the exact voucher and JWT actor, not a generic GUC.
  if new_status='draft'
     and nullif(old.data->>'finalNumber','') is not null
     and nullif(new.data->>'finalNumber','') is null
     and (old.data - v_reopen_keys) is not distinct from (new.data - v_reopen_keys)
     and (
       v_trusted_reopen
       or (
         v_actor_reopen
         and v_actor<>''
         and new.data->>'returnedToDraftBy'=v_actor
         and coalesce(new.data->>'returnedToDraftAt','')<>''
       )
     ) then
    return new;
  end if;

  if new.data = old.data then return new; end if;
  raise exception 'posted/reversed journal voucher is immutable';
end
$fn$;

create or replace function public.finora_voucher_transition(
  p_voucher_id text,
  p_action     text,
  p_reason     text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
  v_rec       record;
  v_from      text;
  v_to        text;
  v_caps      text[];
  v_preparer  uuid;
  v_reviewer  uuid;
  v_req_rev   boolean;
  v_req_sep   boolean;
  v_final     text;
  v_reversal  text;
  v_matches   integer := 0;
  v_rows      integer := 0;
  v_source_rows integer := 0;
  v_prev_reverse text;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_action not in ('submit','review','reject','finalize','reverse','return_to_draft') then
    raise exception 'FINORA_OPERATION_INVALID: %', p_action;
  end if;
  if p_action='reverse' and coalesce(btrim(p_reason),'')='' then
    raise exception 'FINORA_REVERSAL_REASON_REQUIRED';
  end if;
  if p_action in ('reject','return_to_draft')
     and coalesce(btrim(p_reason),'')='' then
    raise exception 'FINORA_REASON_REQUIRED';
  end if;

  -- شناسهٔ سند در records به‌تنهایی کلید سراسری نیست؛ ردیف قابل‌دسترسی باید
  -- دقیقاً یکی باشد. اگر شناسه در دو سازمان عضو مشترک تکرار شده باشد، مبهم است.
  select count(*)::integer into v_matches
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active');
  if v_matches=0 then
    if exists(select 1 from public.records r where r.collection='journalVouchers' and r.id=p_voucher_id) then
      raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
    end if;
    raise exception 'FINORA_VOUCHER_NOT_FOUND';
  end if;
  if v_matches>1 then raise exception 'FINORA_VOUCHER_ID_AMBIGUOUS'; end if;

  select r.organization_id as org,
         r.owner_id as row_owner,
         coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'fiscalYearId','') as fiscal,
         coalesce(r.data->>'status','') as status,
         nullif(r.data->>'createdBy','')::uuid as created_by,
         nullif(r.data->>'reviewedBy','')::uuid as reviewed_by,
         coalesce(r.data->>'sourceType','manual') as source_type,
         coalesce(r.data->>'sourceId','') as source_id,
         coalesce(r.data->>'voucherType','') as voucher_type,
         coalesce(r.data->>'isReversal','false')='true' as is_reversal
    into v_rec
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active')
   for update of r;

  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  if (v_rec.source_type='reversal') is distinct from v_rec.is_reversal
     or (v_rec.voucher_type='reversal') is distinct from v_rec.is_reversal
     or (v_rec.is_reversal and v_rec.source_id='') then
    raise exception 'FINORA_REVERSAL_VOUCHER_INVALID';
  end if;

  -- منابع عملیاتی فقط وقتی از صف گردش دفتر عبور می‌کنند که قراردادشان صریحاً
  -- سند موقتِ ثبت چک باشد؛ سایر رخدادهای چک و منابع فروش/خرید/خزانه در دروازهٔ خود می‌مانند.
  if not (
       (v_rec.source_type='manual' and v_rec.source_id='')
    or (v_rec.source_type='reversal' and v_rec.is_reversal)
    or (v_rec.source_type='cheque_event' and v_rec.voucher_type='cheque'
        and v_rec.source_id like '%:registration' and not v_rec.is_reversal)
  ) then
    raise exception 'FINORA_SOURCE_WORKFLOW_USE_ORIGIN';
  end if;
  if v_rec.source_type='cheque_event' and not exists (
    select 1 from public.records c
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques'
       and c.id=split_part(v_rec.source_id,':',1)
       and coalesce(c.data->>'companyId','')=v_rec.company
       and c.data->>'journalVoucherId'=p_voucher_id
  ) then
    raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID';
  end if;
  if p_action='reverse' and v_rec.source_type='cheque_event' then
    raise exception 'FINORA_SOURCE_WORKFLOW_USE_ORIGIN: برگشت چک از گردش وضعیت خود چک انجام می‌شود';
  end if;

  v_from := v_rec.status;
  v_to := case p_action
            when 'submit' then 'submitted'
            when 'review' then 'reviewed'
            when 'reject' then 'rejected'
            when 'finalize' then 'posted'
            when 'reverse' then 'reversed'
            when 'return_to_draft' then 'draft'
          end;
  v_caps := public.finora_voucher_action_capabilities(p_action);

  v_req_rev := public.finora_voucher_workflow_setting(v_rec.org,v_rec.company,'requireReview');
  v_req_sep := public.finora_voucher_workflow_setting(v_rec.org,v_rec.company,'requireSeparateFinalizer');
  v_preparer := coalesce(v_rec.created_by,v_rec.row_owner);
  v_reviewer := v_rec.reviewed_by;

  if not public.finora_voucher_transition_allowed(v_from,v_to) then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: % → %',v_from,v_to;
  end if;

  -- گراف SQL یک استثنای draft→posted برای برگشت دارد؛ این استثنا نباید
  -- به سند عادی تبدیل به مسیر پرش از submit شود.
  if p_action='finalize' and v_from='draft' and not v_rec.is_reversal then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: draft → posted فقط برای سند برگشت';
  end if;
  if p_action='reverse' and v_rec.is_reversal then
    raise exception 'FINORA_REVERSAL_NOT_REVERSIBLE';
  end if;

  -- ترتیب عمدی: ابتدا SoD، سپس اختیار.
  if p_action in ('review','reject') and v_req_rev
     and v_preparer is not null and v_uid=v_preparer then
    raise exception 'FINORA_SOD_SELF_APPROVAL: بازبین نمی‌تواند تهیه‌کنندهٔ همان سند باشد';
  end if;
  if p_action in ('finalize','reverse') and v_req_sep
     and v_preparer is not null and v_uid=v_preparer then
    raise exception 'FINORA_SOD_SELF_APPROVAL: قطعی‌کننده نمی‌تواند تهیه‌کنندهٔ همان سند باشد';
  end if;

  if not public.finora_voucher_has_any(v_rec.org,v_uid,'accounting',v_caps) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:%',array_to_string(v_caps,'|');
  end if;

  if p_action='finalize' then
    if v_req_rev and v_from<>'reviewed' then
      raise exception 'FINORA_VOUCHER_REVIEW_REQUIRED: قطعی‌سازی فقط پس از بازبینی';
    end if;
    if v_reviewer is not null and v_reviewer=v_uid then
      raise exception 'FINORA_SOD_SELF_APPROVAL: قطعی‌کننده نمی‌تواند همان بازبین باشد';
    end if;
    v_final := public.finora_voucher_assign_final_number_for(p_voucher_id,v_rec.org,v_rec.row_owner);
  end if;

  if p_action='return_to_draft' then
    if v_preparer is not null and v_uid<>v_preparer
       and not public.finora_voucher_has_any(v_rec.org,v_uid,'accounting',array['configure','finalize']) then
      raise exception 'FINORA_SOD_RETURN_FORBIDDEN: فقط تهیه‌کننده یا مدیر مالی';
    end if;
  end if;

  if p_action='reverse' then
    -- Bind the immutable-record exception to this exact transition. A caller may
    -- set arbitrary custom GUCs, but cannot satisfy the trigger's trusted-current_user
    -- check; only this SECURITY DEFINER gateway sets the matching binding.
    v_prev_reverse := pg_catalog.current_setting('finora.voucher_reverse_authorized',true);
    perform pg_catalog.set_config(
      'finora.voucher_reverse_authorized',
      p_voucher_id||':'||v_rec.org::text||':'||v_uid::text,
      true);

    v_reversal := public.finora_post_reversal_event(p_voucher_id,v_rec.org,v_rec.row_owner,p_reason);
    update public.records
       set data=data||jsonb_build_object(
         'status','reversed','reversalVoucherId',v_reversal,
         'reversedAt',now()::text,'statusChangedAt',now()::text)
     where collection='journalVouchers' and id=p_voucher_id
       and owner_id=v_rec.row_owner and organization_id=v_rec.org;
    get diagnostics v_rows=row_count;
    perform pg_catalog.set_config(
      'finora.voucher_reverse_authorized',coalesce(v_prev_reverse,''),true);
    if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

    insert into public.finora_voucher_events
      (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
    values (v_rec.row_owner,v_rec.company,p_voucher_id,v_from,'reversed','reverse',btrim(p_reason),v_uid);
    return jsonb_build_object('ok',true,'from',v_from,'to','reversed','reversalVoucherId',v_reversal);
  end if;

  update public.records
     set data=data||jsonb_build_object(
       'status',v_to,
       'reviewedBy',case when p_action='review' then v_uid::text
                        else coalesce(v_rec.reviewed_by::text,'') end,
       'finalizedBy',case when p_action='finalize' then v_uid::text else null end,
       'statusReason',coalesce(p_reason,''),
       'statusChangedAt',now()::text)
   where collection='journalVouchers' and id=p_voucher_id
     and owner_id=v_rec.row_owner and organization_id=v_rec.org;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

  if v_rec.source_type='cheque_event' then
    update public.records c
       set data=(c.data-'accountingPostedAt')||jsonb_build_object(
         'journalVoucherId',p_voucher_id,
         'accountingStatus',case when p_action='finalize' then 'posted' else 'draft' end,
         'documentStatus',case when p_action='finalize' then 'posted' else 'draft' end)
         ||case when p_action='finalize' then jsonb_build_object('accountingPostedAt',now()::text)
                else '{}'::jsonb end
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques' and c.id=split_part(v_rec.source_id,':',1)
       and coalesce(c.data->>'companyId','')=v_rec.company
       and c.data->>'journalVoucherId'=p_voucher_id;
    get diagnostics v_source_rows=row_count;
    if v_source_rows<>1 then raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID'; end if;
  end if;

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_from,v_to,p_action,
          nullif(btrim(coalesce(p_reason,'')),''),v_uid);

  return jsonb_build_object('ok',true,'from',v_from,'to',v_to,'finalNumber',coalesce(v_final,''));
end $$;

comment on function public.finora_voucher_transition(text,text,text) is
  'دروازهٔ گردش سروری با قفل ردیف، SoD، مرز سازمان، نوع سند و جلوگیری از پرش draft→posted.';

-- ---------------------------------------------------------------------------
-- ۱.۵) سازندهٔ برگشت: منبع و نوع سند باید صریحاً reversal باشند.
-- نسخهٔ قبلی نوع/منبع سند اصل را کپی می‌کرد؛ UI آن را مثل سند دستی نشان می‌داد.
-- ---------------------------------------------------------------------------

comment on function public.finora_guard_posted_journal() is
  'Posted/reversed voucher immutability; posted-to-reversed is allowed only for a trusted, voucher/org/actor-bound server transition with a matching tenant-scoped reversal draft.';

comment on function public.finora_voucher_transition(text,text,text) is
  'دروازهٔ گردش سروری با قفل ردیف، SoD، مرز سازمان و استثنای برگشتِ مقید به voucher/org/actor و سند برگشت معتبر.';
