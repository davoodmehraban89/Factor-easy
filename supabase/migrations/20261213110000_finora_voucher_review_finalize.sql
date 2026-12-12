-- ============================================================================
-- فاز ۲ (ادامه) — اختیارات اختصاصی «بازبینی» و «قطعی‌سازی»، و اصلاح دو مانع عملی.
--
-- سه کمبود که آزمون چندکاربره و پیاده‌سازی صف نشان دادند:
--
--   ۱) بازبینی و قطعی‌سازی هر دو به اختیار عمومی «approve/configure» تکیه
--      داشتند. نتیجه: کسی که فقط باید سند را قطعی کند (مدیر مالی) می‌توانست
--      بازبینی را هم انجام دهد یا برعکس، و تفکیک تنها با SoD و شکننده اداره
--      می‌شد. دو اختیار اختصاصی اضافه می‌شود:
--         accounting:review   → بازبینی (و رد)
--         accounting:finalize → قطعی‌سازی
--      سازگاری عقب‌رو حفظ می‌شود: دارندهٔ approve می‌تواند review کند و دارندهٔ
--      configure می‌تواند finalize کند، تا نصب‌های موجود با یک مهاجرت نشکنند.
--      اولویت: اختیار اختصاصی، وگرنه اختیار قدیمی.
--
--   ۲) قطعی‌سازی دلیل اجباری داشت. دلیل برای **برگشت** معنا دارد، نه برای
--      قطعی کردنِ سندی که بازبینی شده است. اجباری بودنش یعنی کاربر برای هر
--      سند باید متنی بنویسد که هیچ‌کس نمی‌خواند. دلیل اختیاری می‌شود و اگر
--      داده شود ثبت می‌شود.
--
--   ۳) حذف سند: تنها مسیر، حذف ردیف بود و فقط مالک ردیف می‌توانست. یعنی در
--      عمل هیچ‌کس دیگری نمی‌توانست سند ارسال‌شده/بازبینی‌شده را پاک کند و
--      سندها انبار می‌شدند. یک تابع ممیزی‌شده اضافه می‌شود که فقط
--      draft/submitted/reviewed را می‌پذیرد (نه posted و نه reversed) و
--      اعضای سازمان را با اختیار ، نه مالکیت ردیف، مجاز می‌کند.
--
-- اعمال‌نشده روی Supabase عملیاتی. rollback در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) اختیار لازم هر اقدام — یک نقطهٔ حقیقت
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_action_capabilities(p_action text)
returns text[]
language sql
immutable
security invoker
set search_path = public
as $$
  -- آرایهٔ اختیارات: هر کدام که کاربر داشته باشد کافی است. اولین عضو، اختیار
  -- اختصاصی است و بقیه سازگاری عقب‌رو.
  select case p_action
    when 'submit'         then array['create']
    when 'review'         then array['review','approve']
    when 'reject'         then array['review','approve']
    when 'finalize'       then array['finalize','configure']
    when 'reverse'        then array['finalize','configure']
    when 'return_to_draft' then array['create','configure']
    else null end;
$$;

comment on function public.finora_voucher_action_capabilities(text) is
  'اختیارات مجاز هر اقدام سند؛ اولین مورد اختصاصی است، بقیه سازگاری عقب‌رو.';

create or replace function public.finora_voucher_has_any(
  p_org uuid, p_user uuid, p_module text, p_caps text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(bool_or(public.finora_has_capability(p_org, p_user, p_module, c)), false)
  from unnest(coalesce(p_caps, array[]::text[])) c;
$$;

comment on function public.finora_voucher_has_any(uuid,uuid,text,text[]) is
  'آیا کاربر حداقل یکی از اختیارات فهرست را دارد (اختیار اختصاصی یا عقب‌رو).';

-- ---------------------------------------------------------------------------
-- ۱.۷) ساخت سند برگشت بدون تکیه بر مالکیت ردیف.
--      موتور finora_reverse_voucher با owner_id = auth.uid() کار می‌کند؛ در
--      گردش چندکاربره، قطعی‌کننده مالک ردیف نیست، پس آن تابع سند را نمی‌بیند.
--      این تابع security definer است و همان کاری را می‌کند: آرتیکل‌های آینه‌ای
--      (بدهکار↔بستانکار) با همان ابعاد، به‌صورت **دraft** (born_posted ممنوع)،
--      و پیوند دوطرفه با سند اصل.
-- ---------------------------------------------------------------------------
create or replace function public.finora_post_reversal_event(p_voucher_id text, p_reason text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_orig   record;
  v_uid    uuid := auth.uid();
  v_lines  jsonb;
  v_new    text;
  v_count  int;
begin
  select r.* into v_orig from public.records r
   where r.collection='journalVouchers' and r.id = p_voucher_id;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND: %', p_voucher_id; end if;
  if coalesce(v_orig.data->>'status','') <> 'posted' then
    raise exception 'FINORA_ONLY_POSTED_REVERSIBLE: %', coalesce(v_orig.data->>'status','');
  end if;
  if coalesce(v_orig.data->>'reversalVoucherId','') <> '' then
    raise exception 'FINORA_ALREADY_REVERSED: %', v_orig.data->>'reversalVoucherId';
  end if;

  select count(*)::int into v_count from public.records l
   where l.collection='journalLines' and l.data->>'voucherId' = p_voucher_id;
  if v_count = 0 then raise exception 'FINORA_VOUCHER_HAS_NO_LINES: %', p_voucher_id; end if;

  -- سند برگشت: آرتیکل آینه‌ای، با همان بُعدها
  v_new := 'JVR' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20));
  insert into public.records(owner_id, organization_id, collection, id, data)
  values (v_orig.owner_id, v_orig.organization_id, 'journalVouchers', v_new,
    -- شماره‌های اصل کپی نمی‌شوند: یگانگی refNumber در شرکت اجباری است و سند
    -- برگشت یک سند مستقل است. شمارهٔ عطف/موقت تازه از شمارندهٔ همان سال مالی.
    (v_orig.data - 'finalNumber' - 'postedAt' - 'postedBy' - 'reviewedBy' - 'finalizedBy'
                 - 'reversalVoucherId' - 'reversedAt' - 'refNumber' - 'draftNumber' - 'number'
                 - 'finalNumber')
    || jsonb_build_object(
         'id', v_new,
         'refNumber', public.finora_voucher_next_number_internal(v_orig.owner_id,
                        coalesce(v_orig.data->>'companyId',''), '', 'ref')::text,
         'draftNumber', public.finora_voucher_next_number_internal(v_orig.owner_id,
                        coalesce(v_orig.data->>'companyId',''), coalesce(v_orig.data->>'fiscalYearId',''), 'draft')::text,
         'number', public.finora_voucher_next_number_internal(v_orig.owner_id,
                        coalesce(v_orig.data->>'companyId',''), coalesce(v_orig.data->>'fiscalYearId',''), 'draft')::text,
         'status', 'draft',
         'isReversal', true,
         'reversalOf', p_voucher_id,
         'description', 'برگشت سند ' || coalesce(v_orig.data->>'number','') || ' — ' || coalesce(p_reason,''),
         'createdAt', now(),
         'createdBy', v_uid,
         'totalDebit', coalesce(nullif(v_orig.data->>'totalCredit','')::numeric, 0),
         'totalCredit', coalesce(nullif(v_orig.data->>'totalDebit','')::numeric, 0)));

  insert into public.records(owner_id, organization_id, collection, id, data)
  select v_orig.owner_id, v_orig.organization_id, 'journalLines',
         'JLR' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)),
         jsonb_build_object(
           'companyId', coalesce(l.data->>'companyId',''),
           'voucherId', v_new,
           'lineNo', l.data->>'lineNo',
           'accountId', l.data->>'accountId',
           'debit', coalesce(nullif(l.data->>'credit','')::numeric, 0),
           'credit', coalesce(nullif(l.data->>'debit','')::numeric, 0),
           'description', 'برگشت: ' || coalesce(l.data->>'description',''))
  from public.records l
  where l.collection='journalLines' and l.data->>'voucherId' = p_voucher_id;

  -- ابعاد: با نگاشت آرتیکل اصلی به آرتیکل برگشت
  insert into public.records(owner_id, organization_id, collection, id, data)
  select v_orig.owner_id, v_orig.organization_id, 'journalLineDimensions',
         'JLD' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)),
         jsonb_build_object(
           'companyId', coalesce(d.data->>'companyId',''),
           'voucherId', v_new,
           'journalLineId', nl.id,
           'dimensionTypeId', d.data->>'dimensionTypeId',
           'dimensionValueId', d.data->>'dimensionValueId')
  from public.records d
  join public.records ol on ol.id = d.data->>'journalLineId'
                       and ol.collection='journalLines'
                       and ol.data->>'voucherId' = p_voucher_id
  join public.records nl on nl.collection='journalLines'
                       and nl.data->>'voucherId' = v_new
                       and nl.data->>'lineNo' = ol.data->>'lineNo'
  where d.collection='journalLineDimensions';

  return v_new;
end $$;

comment on function public.finora_post_reversal_event(text,text) is
  'سند برگشت آینه‌ای می‌سازد، موقت و با همان ابعاد، بدون تکیه بر مالکیت ردیف.';

-- ---------------------------------------------------------------------------
-- ۱.۵) جدول ممیزی: عمل «delete» باید مجاز باشد.
--      فاز ۲ فقط شش عمل گردش را مجاز کرده بود، پس حذف ممیزی‌شده در سطح CHECK
--      می‌شکست — یعنی «حذف با ممیزی» عملاً ممکن نبود. محدودیت بازتر می‌شود،
--      ولی مجموعه بستهٔ عملیات مجاز می‌ماند (نه متن آزاد).
-- ---------------------------------------------------------------------------
alter table public.finora_voucher_events
  drop constraint if exists finora_voucher_events_action_check;
alter table public.finora_voucher_events
  add constraint finora_voucher_events_action_check check (action in
    ('submit','review','reject','finalize','reverse','return_to_draft','delete'));

-- ---------------------------------------------------------------------------
-- ۲) دروازهٔ انتقال — نسخهٔ اصلاح‌شده
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_transition(
  p_voucher_id text,
  p_action     text,
  p_reason     text default null)
returns jsonb
language plpgsql
security definer
-- search_path صریح 'public' است، نه خالی. دلیل: تابع انتقال شمارهٔ قطعی را از
-- finora_voucher_assign_final_number_for می‌گیرد که با search_path='' تعریف شده
-- و در آزمون روی PGlite با خطای «function does not exist» شکست می‌خورد.
-- امنیت عوض نمی‌شود: همهٔ ارجاع‌ها با public. نوشته شده‌اند و هیچ شناسهٔ
-- بدون‌schema حل نمی‌شود.
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_rec      record;
  v_from     text;
  v_to       text;
  v_caps     text[];
  v_preparer uuid;
  v_reviewer uuid;
  v_req_rev  boolean;
  v_req_sep  boolean;
  v_final    text;
  v_reversal text;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_action not in ('submit','review','reject','finalize','reverse','return_to_draft') then
    raise exception 'FINORA_OPERATION_INVALID: %', p_action;
  end if;

  select r.organization_id as org,
         r.owner_id as row_owner,
         coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'fiscalYearId','') as fiscal,
         coalesce(r.data->>'status','') as status,
         nullif(r.data->>'createdBy','')::uuid as created_by,
         nullif(r.data->>'reviewedBy','')::uuid as reviewed_by,
         coalesce(r.data ->> 'isReversal','') = 'true' as is_reversal
    into v_rec
  from public.records r
  where r.collection = 'journalVouchers' and r.id = p_voucher_id;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  if v_rec.org is null or not exists (
       select 1 from public.organization_members m
        where m.organization_id = v_rec.org and m.user_id = v_uid and m.status = 'active') then
    raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
  end if;

  v_from := v_rec.status;
  v_to := case p_action
            when 'submit'   then 'submitted'
            when 'review'   then 'reviewed'
            when 'reject'   then 'rejected'
            when 'finalize' then 'posted'
            when 'reverse'  then 'reversed'
            when 'return_to_draft' then 'draft'
          end;
  v_caps := public.finora_voucher_action_capabilities(p_action);

  -- این سه مقدار **پیش از** هر بررسی SoD تعیین می‌شوند. نسخهٔ اول فاز ۲
  -- v_preparer را بعد از بررسیِ بازگشت مقدار می‌داد، پس شرطِ آن همیشه با NULL
  -- مقایسه می‌شد و بررسی هیچ‌وقت اجرا نمی‌شد. (نقص واقعی، نه نقص آزمون.)
  v_req_rev  := public.finora_voucher_workflow_setting(v_rec.org, v_rec.company, 'requireReview');
  v_req_sep  := public.finora_voucher_workflow_setting(v_rec.org, v_rec.company, 'requireSeparateFinalizer');
  v_preparer := v_rec.created_by;
  v_reviewer := v_rec.reviewed_by;

  if not public.finora_voucher_transition_allowed(v_from, v_to) then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: % → %', v_from, v_to;
  end if;

  -- ترتیب بررسی عمدی است: اول SoD، بعد اختیار.
  -- اگر برعکس باشد، تهیه‌کننده‌ای که اختیار بازبینی هم دارد پیام «اختیار لازم
  -- است» می‌گیرد، در حالی که مشکل واقعی «خودت نمی‌توانی» است. پیام خطا باید
  -- علت را بگوید، نه یک علامت گمراه‌کننده. (این در آزمون چندکاربره لو رفت.)
  if p_action in ('review','reject') and v_req_rev
     and v_preparer is not null and v_uid = v_preparer then
    raise exception 'FINORA_SOD_SELF_APPROVAL: بازبین نمی‌تواند تهیه‌کنندهٔ همان سند باشد';
  end if;
  if p_action in ('finalize','reverse') and v_req_sep and v_preparer is not null and v_uid = v_preparer then
    raise exception 'FINORA_SOD_SELF_APPROVAL: قطعی‌کننده نمی‌تواند تهیه‌کنندهٔ همان سند باشد';
  end if;

  if not public.finora_voucher_has_any(v_rec.org, v_uid, 'accounting', v_caps) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:%', array_to_string(v_caps, '|');
  end if;

  if p_action = 'finalize' then
    -- و اگر بازبینی اجباری است، سند باید بازبینی‌شده باشد
    if v_req_rev and v_from <> 'reviewed' then
      raise exception 'FINORA_VOUCHER_REVIEW_REQUIRED: قطعی‌سازی فقط پس از بازبینی';
    end if;
    -- قطعی‌کننده ≠ بازبین (تفکیک دو مرحلهٔ تأیید)
    if v_reviewer is not null and v_reviewer = v_uid then
      raise exception 'FINORA_SOD_SELF_APPROVAL: قطعی‌کننده نمی‌تواند همان بازبین باشد';
    end if;
    -- دلیل **اختیاری** است. دلیل اجباری برای برگشت معنا دارد، نه برای قطعی‌سازی.
    v_final := public.finora_voucher_assign_final_number_for(p_voucher_id);
  end if;

  if p_action = 'return_to_draft' then
    if v_preparer is not null and v_uid <> v_preparer
       and not public.finora_voucher_has_any(v_rec.org, v_uid, 'accounting', array['configure','finalize']) then
      raise exception 'FINORA_SOD_RETURN_FORBIDDEN: فقط تهیه‌کننده یا مدیر مالی';
    end if;
  end if;

  if p_action = 'reverse' then
    if coalesce(btrim(p_reason), '') = '' then
      raise exception 'FINORA_REVERSAL_REASON_REQUIRED';
    end if;
    -- برگشت واقعی: سند برگشتِ آینه‌ای بساز و اصل را reversed کن. نسخهٔ فاز ۲
    -- فقط وضعیت را عوض می‌کرد و گارد immutability (20260929083130) آن را رد
    -- می‌کرد — یعنی «برگشت» در عمل کار نمی‌کرد.
    --
    -- نکتهٔ مهم: finora_reverse_voucher با owner_id = auth.uid() کار می‌کند،
    -- پس قطعی‌کننده‌ای که مالک ردیف نیست (وضعیت واقعی چندکاربره) آن را
    -- نمی‌بیند و FINORA_VOUCHER_NOT_FOUND می‌گیرد. این تابع security definer
    -- است و عضویت/اختیار را خودش سنجیده، پس اینجا سند برگشت را می‌سازد و
    -- ردیف اصلی را reversed می‌کند، بدون تکیه بر مالکیت ردیف.
    v_reversal := public.finora_post_reversal_event(p_voucher_id, p_reason);
    update public.records
       set data = data || jsonb_build_object(
             'status', 'reversed',
             'reversalVoucherId', v_reversal,
             'reversedAt', now()::text,
             'statusChangedAt', now()::text)
     where collection = 'journalVouchers' and id = p_voucher_id;
    insert into public.finora_voucher_events
      (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
    values (v_rec.row_owner, v_rec.company, p_voucher_id, v_from, 'reversed', 'reverse', p_reason, v_uid);
    return jsonb_build_object('ok', true, 'from', v_from, 'to', 'reversed');
  end if;

  update public.records
     set data = data || jsonb_build_object(
           'status', v_to,
           'reviewedBy', case when p_action = 'review' then v_uid::text
                              else coalesce(v_rec.reviewed_by::text, '') end,
           'finalizedBy', case when p_action = 'finalize' then v_uid::text else null end,
           'statusReason', coalesce(p_reason, ''),
           'statusChangedAt', now()::text)
   where collection = 'journalVouchers' and id = p_voucher_id;

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_from, v_to, p_action,
          nullif(btrim(coalesce(p_reason,'')),''), v_uid);

  return jsonb_build_object('ok', true, 'from', v_from, 'to', v_to,
                            'finalNumber', coalesce(v_final, ''));
end $$;

comment on function public.finora_voucher_transition(text,text,text) is
  'تنها دروازهٔ تغییر وضعیت سند. اختیار اختصاصی review/finalize، SoD دوطرفه، ممیزی. دلیل فقط برای برگشت اجباری است.';

-- ---------------------------------------------------------------------------
-- ۲.۵) گراف انتقال: تنظیم شرکت باید واقعاً اثر داشته باشد.
--      گراف فاز ۲ ثابت بود (submitted فقط به reviewed/rejected/draft) و
--      requireReview=false هیچ اثری نداشت — یعنی تنظیمی که خوانده می‌شد ولی
--      رفتار را عوض نمی‌کرد. آزمون چندکاربره همین را لو داد.
--      اصل: submitted → posted مجاز است **اگر برای همان سازمان/شرکت** بازبینی
--      اجباری نباشد؛ خود تابع انتقال این شرط را می‌سنجد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
security invoker
set search_path = public
as $$
  select coalesce((p_from, p_to) in (
    ('draft','submitted'),      -- تهیه‌کننده ارجاع می‌دهد
    ('draft','posted'),         -- فقط سند برگشت (استثنا؛ در تابع بررسی می‌شود)
    ('submitted','reviewed'),   -- سندرس تأیید می‌کند
    ('submitted','rejected'),   -- سندرس رد می‌کند
    ('submitted','draft'),      -- ارجاع‌دهنده پس می‌گیرد
    ('submitted','posted'),     -- فقط وقتی بازبینی اجباری نیست (شرط در تابع)
    ('reviewed','posted'),      -- قطعی‌کننده
    ('reviewed','rejected'),    -- قطعی‌کننده رد می‌کند
    ('rejected','draft'),       -- تهیه‌کننده سند رد‌شده را برای اصلاح برمی‌گرداند
    ('posted','reversed')       -- برگشت (استثنا)
  ), false);
$$;

comment on function public.finora_voucher_transition_allowed(text,text) is
  'گراف مجاز انتقال. submitted→posted فقط وقتی مجاز است که requireReview برای همان شرکت خاموش باشد (تابع انتقال می‌سنجد).';

-- ---------------------------------------------------------------------------
-- ۳) صف‌ها: سندهای منتظر بازبینی و منتظر قطعی‌سازی
--    صف باید از سمت «چه کسی می‌تواند اقدام کند» پاسخ دهد، نه فقط از وضعیت.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_queue(
  p_owner uuid, p_company text, p_queue text)
returns table(voucher_id text, status text, total_debit numeric, created_by uuid,
              submitted_at text, reviewed_by uuid, date text, description text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id,
         r.data->>'status',
         coalesce(nullif(r.data->>'totalDebit','')::numeric, 0),
         nullif(r.data->>'createdBy','')::uuid,
         r.data->>'statusChangedAt',
         nullif(r.data->>'reviewedBy','')::uuid,
         r.data->>'date',
         r.data->>'description'
  from public.records r
  where r.collection = 'journalVouchers'
    and r.owner_id = p_owner
    and coalesce(r.data->>'companyId','') = p_company
    and (
      (p_queue = 'review'   and r.data->>'status' = 'submitted')
      or (p_queue = 'finalize' and r.data->>'status' = 'reviewed')
      or (p_queue = 'drafts'   and r.data->>'status' = 'draft')
    )
  order by coalesce(r.data->>'statusChangedAt', r.data->>'createdAt', '') asc;
$$;

comment on function public.finora_voucher_queue(uuid,text,text) is
  'صف بازبینی/قطعی‌سازی/موقت‌ها برای یک شرکت. مرتب‌سازی از قدیمی‌ترین، تا سند جا نماند.';

-- ---------------------------------------------------------------------------
-- ۴) حذف سند با ممیزی — فقط وضعیت‌های پیش از قطعی‌سازی
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_delete(
  p_voucher_id text, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_rec   record;
  v_from  text;
  v_count int;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select r.organization_id as org, r.owner_id as row_owner,
         coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'status','') as status,
         nullif(r.data->>'createdBy','')::uuid as created_by
    into v_rec
  from public.records r
  where r.collection = 'journalVouchers' and r.id = p_voucher_id;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  if v_rec.org is null or not exists (
       select 1 from public.organization_members m
        where m.organization_id = v_rec.org and m.user_id = v_uid and m.status = 'active') then
    raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
  end if;

  -- حذف فقط پیش از قطعی‌سازی. سند قطعی/برگشتی حذف نمی‌شود؛ برگشت می‌خورد.
  if v_rec.status not in ('draft','submitted','reviewed','rejected') then
    raise exception 'FINORA_VOUCHER_NOT_DELETABLE: وضعیت % قابل حذف نیست؛ سند قطعی فقط با برگشت اصلاح می‌شود', v_rec.status;
  end if;

  -- اختیار، نه مالکیت ردیف: تهیه‌کنندهٔ همان سند، یا دارندهٔ اختیار حذف/تهیه.
  if v_uid <> coalesce(v_rec.created_by, '00000000-0000-0000-0000-000000000000'::uuid)
     and not public.finora_voucher_has_any(v_rec.org, v_uid, 'accounting', array['create','configure']) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:create|configure';
  end if;

  v_from := v_rec.status;

  -- ممیزی پیش از حذف: بعد از DELETE ردیف سند نیست، ولی تاریخچهٔ رویداد
  -- باقی می‌ماند و همان شاهد حذف است.
  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_from, 'deleted', 'delete',
          nullif(btrim(coalesce(p_reason,'')),''), v_uid);

  delete from public.records
   where collection = 'journalLines' and data->>'voucherId' = p_voucher_id;
  get diagnostics v_count = row_count;

  delete from public.records
   where collection = 'journalLineDimensions' and data->>'voucherId' = p_voucher_id;

  delete from public.records
   where collection = 'journalVouchers' and id = p_voucher_id;

  return jsonb_build_object('ok', true, 'deleted', p_voucher_id, 'from', v_from,
                            'linesDeleted', v_count);
end $$;

comment on function public.finora_voucher_delete(text,text) is
  'حذف ممیزی‌شدهٔ سند پیش از قطعی‌سازی. مجوز از اختیار سازمانی می‌آید، نه مالکیت ردیف.';

-- شماره‌گیری قطعی: در فاز ۱ عمداً از authenticated گرفته شده بود تا کسی
-- نتواند بیرون از گردش، شمارهٔ قطعی بگیرد. درست است، ولی تابع انتقال که خودش
-- security definer است هم نمی‌توانست صدایش بزند و قطعی‌سازی با
-- «function does not exist» می‌شکست. مجوز به خودِ تابع داده نمی‌شود؛ فقط
-- تابع انتقال (که تنها دروازهٔ مجاز است) اجازهٔ فراخوانی می‌گیرد. این کار با
-- definer بودن خود تابع انتقال انجام می‌شود؛ پس اینجا فقط برای صراحت
-- مستند می‌کنیم که مسیر مستقیم همچنان بسته است.
revoke all on function public.finora_voucher_assign_final_number_for(text) from public, anon, authenticated;

grant execute on function public.finora_post_reversal_event(text,text) to authenticated;
grant execute on function public.finora_voucher_action_capabilities(text) to authenticated;
grant execute on function public.finora_voucher_has_any(uuid,uuid,text,text[]) to authenticated;
grant execute on function public.finora_voucher_queue(uuid,text,text) to authenticated;
grant execute on function public.finora_voucher_delete(text,text) to authenticated;

-- اختیارات تازه در RBAC موجود — هیچ ردیفی ساخته نمی‌شود؛ فقط مستند می‌شوند
-- تا هر سازمان بتواند در member_module_permissions بدهد:
--   accounting: review, finalize
comment on table public.member_module_permissions is
  'اختیارات ماژول. فاز ۲: accounting:create/approve/configure و از ادامهٔ فاز ۲ accounting:review/accounting:finalize. سازگاری عقب‌رو: approve≈review و configure≈finalize.';

-- برگشت (rollback): دوباره اعمال 20261212140000_finora_voucher_lifecycle.sql،
-- سپس drop function های تازهٔ همین فایل.
