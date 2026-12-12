-- ============================================================================
-- فاز ۱ — backfill سه شماره برای اسناد موجود (idempotent، تکرارپذیر)
--
-- ⚠️ اعمال‌نشده روی Supabase عملیاتی. اجرای واقعی با مالک.
--
-- قرارداد (تصمیم مالک): به اسناد موجود عطف و شمارهٔ موقت داده می‌شود، به ترتیب
-- زمان ایجاد، و شمارنده روی بیشترین مقدار تنظیم می‌شود. برای سندِ posted موجود،
-- شمارهٔ قطعی = همان `number` قدیمی. اسناد draft شمارهٔ قطعی نمی‌گیرند.
--
-- این تابع idempotent است: بار دوم هیچ شمارهٔ تازه‌ای صادر نمی‌کند.
-- ============================================================================

create or replace function public.finora_voucher_backfill_numbers(p_owner uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid        uuid := auth.uid();
  v_rec        record;
  v_ref        integer;
  v_draft      integer;
  v_max_ref    integer := 0;
  v_count      integer := 0;
  v_skipped    integer := 0;
  v_per_fy     jsonb := '{}'::jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_owner is null or p_owner <> v_uid then raise exception 'FINORA_OWNER_MISMATCH'; end if;

  -- اسناد به ترتیب زمان ایجاد؛ سند بی‌تاریخ آخر صف می‌رود.
  for v_rec in
    select r.id,
           coalesce(r.data->>'companyId','')    as company,
           coalesce(r.data->>'fiscalYearId','') as fiscal,
           coalesce(r.data->>'refNumber','')    as ref_no,
           coalesce(r.data->>'draftNumber','')  as draft_no,
           coalesce(r.data->>'finalNumber','')  as final_no,
           coalesce(r.data->>'number','')       as legacy_no,
           coalesce(r.data->>'status','')       as status,
           coalesce(nullif(r.data->>'createdAt',''), '9999') as sort_key
      from public.records r
     where r.collection = 'journalVouchers' and r.owner_id = v_uid
     -- ترتیب ایجاد: createdAt اگر بود، وگرنه شمارهٔ قدیمی، وگرنه شناسه.
     -- (جدول records ستون created_at ندارد؛ تاریخ در خود داده است.)
     order by coalesce(nullif(r.data->>'createdAt',''), '9999'),
              case when coalesce(r.data->>'number','') ~ '^[0-9]{1,9}$'
                   then (r.data->>'number')::int else 999999 end,
              r.id
  loop
    -- سند بی‌شرکت قابل شماره‌گذاری نیست؛ صریح رد می‌شود (نه حدس)
    if v_rec.company = '' then
      raise exception 'FINORA_COMPANY_REQUIRED: voucher % بدون companyId', v_rec.id;
    end if;

    if v_rec.ref_no <> '' and v_rec.draft_no <> '' then
      v_skipped := v_skipped + 1;
      v_max_ref := greatest(v_max_ref, v_rec.ref_no::integer);
      continue;
    end if;

    -- عطف: پیوسته در همهٔ سال‌ها؛ از شمارندهٔ موجود ادامه می‌دهد
    if v_rec.ref_no = '' then
      v_ref := public.finora_voucher_next_number(v_uid, v_rec.company, v_rec.fiscal, 'ref');
    else
      v_ref := v_rec.ref_no::integer;
    end if;

    if v_rec.draft_no = '' then
      v_draft := public.finora_voucher_next_number(v_uid, v_rec.company, v_rec.fiscal, 'draft');
    else
      v_draft := v_rec.draft_no::integer;
    end if;

    update public.records
       set data = data || jsonb_build_object('refNumber', v_ref::text, 'draftNumber', v_draft::text)
     where collection = 'journalVouchers' and id = v_rec.id and owner_id = v_uid;

    -- سند posted موجود: شمارهٔ قطعی = شمارهٔ قدیمی (تصمیم مالک)
    if v_rec.status in ('posted','reversed') and v_rec.final_no = '' and v_rec.legacy_no ~ '^[0-9]{1,9}$' then
      update public.records
         set data = data || jsonb_build_object('finalNumber', v_rec.legacy_no)
       where collection = 'journalVouchers' and id = v_rec.id and owner_id = v_uid;
      perform public.finora_voucher_counter_set(v_uid, v_rec.company, v_rec.fiscal, 'final', v_rec.legacy_no::integer);
    end if;

    v_count := v_count + 1;
    v_max_ref := greatest(v_max_ref, v_ref);
  end loop;

  return jsonb_build_object('ok', true, 'numbered', v_count, 'alreadyNumbered', v_skipped,
                            'maxRefSeen', v_max_ref);
end $$;

comment on function public.finora_voucher_backfill_numbers(uuid) is
  'فاز ۱: عطف/موقت به اسناد موجود به ترتیب ایجاد؛ برای posted موجود، قطعی = number قدیمی. idempotent.';

revoke all on function public.finora_voucher_backfill_numbers(uuid) from public, anon;
grant execute on function public.finora_voucher_backfill_numbers(uuid) to authenticated;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_voucher_backfill_numbers(uuid);
-- توجه: شماره‌های نوشته‌شده در data حذف نمی‌شوند (دادهٔ سندی است، نه schema).
-- اگر لازم شد، حذفشان باید با اسکریپت مستقل و مجوز جداگانه باشد.
-- ============================================================================
