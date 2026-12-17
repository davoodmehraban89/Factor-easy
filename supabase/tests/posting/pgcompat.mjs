// سازگاری آزمون: توابعی که Supabase فراهم می‌کند و PGlite ندارد.
// هدف: اجرای مهاجرت‌های واقعی روی Postgres 16 بدون هیچ دسترسی Production.
export async function installSupabaseCompat(db, opts = {}) {
  const owner = opts.ownerId || '11111111-1111-1111-1111-111111111111';
  await db.exec(`
    -- نقش‌های Supabase برای اینکه grant/revoke واقعی مهاجرت قابل اجرا باشد
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
    end $$;

    create schema if not exists auth;
    create schema if not exists private;

    create or replace function auth.uid() returns uuid
    language sql stable as $$ select nullif(current_setting('finora.test.uid', true), '')::uuid $$;

    create or replace function public.has_active_license() returns boolean
    language sql stable as $$ select coalesce(current_setting('finora.test.license', true), 'on') = 'on' $$;
  `);
  await setSession(db, { uid: owner, license: 'on' });
  return { owner };
}

export async function setSession(db, { uid, license = 'on' }) {
  // set_config(..., false) = سطح session (نه transaction) تا در چند دستور باقی بماند
  await db.query(`select set_config('finora.test.uid', $1, false)`, [uid || '']);
  await db.query(`select set_config('finora.test.license', $1, false)`, [license]);
}

// اسکیمای records مطابق مهاجرت سازمانی Production:
// organization_id اجباری و کلید یکتا (organization_id, collection, id) است.
export async function installRecordsSchema(db) {
  await db.exec(`
    create table if not exists public.records (
      owner_id uuid not null default auth.uid(),
      collection text not null,
      id text not null check (id ~ '^[A-Za-z0-9_-]{1,64}

    -- همان فهرست collectionهای آخرین مهاجرت مخزن (20260930025546)
    alter table public.records drop constraint if exists records_collection_check;
    alter table public.records add constraint records_collection_check check (collection = any(array[
      'companies','contacts','products','invoices','cheques','expenses','settings','purchases','payments',
      'fiscalYears','accounts','dimensionTypes','dimensionValues','accountDimensionRules','branches','projects','projectLinks','postingProfiles',
      'journalVouchers','journalLines','journalLineDimensions','contracts','contractAmendments','contractParties','contractDeductions','guarantees','guaranteeEvents','contractStatements','phase4Audit',
      'warehouses','stockMovements','inventoryCounts','fixedAssets','assetDepreciations','currencies','exchangeRates','costCenters','importBatches','integrationConnections','integrationOutbox','phase5Audit',
      'employees','employmentContracts','employeeLeave','cashboxes','pettyCashFunds','complianceRules','payrollRuns','payrollLines','employeeBenefitAccruals','pettyCashTransactions','budgets','costDrivers','costAllocations','intercompanyTransactions','enterpriseAudit',
      'officeRegistries','correspondence','correspondenceAttachments','correspondenceReferrals','correspondenceAudit','requestTypes','requests','requestActions'
    ]::text[]));

    create or replace function public.touch_updated_at() returns trigger
    language plpgsql set search_path = public as $$
    begin new.updated_at := now(); return new; end $$;
    drop trigger if exists records_touch on public.records;
    create trigger records_touch before update on public.records
      for each row execute function public.touch_updated_at();
  `);
}

// گاردهای موجود مخزن (برای اثبات اینکه مهاجرت جدید با آن‌ها تضاد ندارد)
export async function installExistingRepoGuards(db) {
  await db.exec(`
    create or replace function public.finora_guard_posted_journal()
    returns trigger language plpgsql security invoker set search_path = public as $$
    declare old_status text := old.data->>'status'; new_status text;
    begin
      if old.collection <> 'journalVouchers' or old_status not in ('posted','reversed') then
        return case when tg_op='DELETE' then old else new end;
      end if;
      if tg_op='DELETE' then raise exception 'posted/reversed journal voucher is immutable'; end if;
      new_status := new.data->>'status';
      if old_status='posted' and new_status='reversed'
         and (old.data - array['status','reversalVoucherId','reversedAt']) =
             (new.data - array['status','reversalVoucherId','reversedAt'])
         and coalesce(new.data->>'reversalVoucherId','') <> '' then
        return new;
      end if;
      if new.data = old.data then return new; end if;
      raise exception 'posted/reversed journal voucher is immutable';
    end $$;

    drop trigger if exists trg_finora_guard_posted_journal on public.records;
    create trigger trg_finora_guard_posted_journal
    before update or delete on public.records
    for each row execute function public.finora_guard_posted_journal();

    create unique index if not exists ux_finora_journal_number
    on public.records(owner_id,(data->>'companyId'),(data->>'fiscalYearId'),(data->>'number'))
    where collection='journalVouchers' and data->>'status' in ('posted','reversed');

    create unique index if not exists ux_finora_journal_source_version
    on public.records(owner_id,(data->>'companyId'),(data->>'sourceType'),(data->>'sourceId'),((coalesce(data->>'sourceVersion','1'))::integer))
    where collection='journalVouchers' and data->>'status' in ('posted','reversed') and coalesce(data->>'sourceId','') <> '';

    create unique index if not exists ux_finora_posted_source_identity
    on public.records ((coalesce(organization_id::text,owner_id::text)),(data->>'sourceType'),(data->>'sourceId'),
                       (coalesce(nullif(data->>'sourceVersion',''),'1')))
    where collection='journalVouchers' and data->>'status' in ('posted','reversed')
      and data->>'sourceType' in ('sale','purchase','receipt','payment','expense','income')
      and coalesce(data->>'sourceId','')<>'';
  `);
}

// جدول profiles (نقش کاربر) — معادل واقعی مخزن برای آزمون‌های SoD.
// ⚠️ اصلاح ۲۰۲۶-۱۲-۰۷: این هارنس پیش‌تر ستون `organization_id` را روی profiles
// می‌ساخت؛ چنین ستونی در هیچ مهاجرت مخزن وجود ندارد (سازمان در
// organization_members است). همین اختلاف باعث شد باگ واقعی مهاجرت کارتابل
// (خواندن ستون ناموجود) در آزمون PGlite دیده نشود. اکنون هارنس دقیقاً همان
// ستون‌های مخزن را می‌سازد.
export async function installProfilesSchema(db) {
  await db.exec(`
    create table if not exists public.profiles (
      id uuid primary key,
      username text,
      role text not null default 'user' check (role in ('user','admin')),
      created_at timestamptz not null default now()
    );
  `);
}

// سازمان و عضویت واقعی — همان جدول‌هایی که مهاجرت RBAC می‌سازد و سیاست‌های
// کارتابل/SoD به آن‌ها تکیه می‌کنند (نه یک ستون فرضی روی profiles).
export async function installOrganizationSchema(db) {
  await db.exec(`
    create table if not exists public.organizations (
      id uuid primary key default gen_random_uuid(),
      owner_user_id uuid not null,
      name text not null default 'org',
      status text not null default 'active',
      created_at timestamptz not null default now()
    );
    create table if not exists public.organization_members (
      id uuid primary key default gen_random_uuid(),
      organization_id uuid not null references public.organizations(id) on delete cascade,
      user_id uuid not null,
      unit_id uuid,
      position_title text,
      status text not null default 'active',
      is_owner boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (organization_id,user_id)
    );/* RBAC موجود: این چهار جدول در مهاجرت organization-rbac واقعی‌اند و فاز ۲
   مجوز را از همین‌ها می‌خواند (مدل موازی ساخته نشود). */
create table if not exists public.member_module_permissions (
  id text primary key,
  organization_id uuid not null,
  member_id uuid not null,
  module_key text not null,
  capabilities text[] not null default array['read']::text[],
  scope_type text, scope_id text, confidentiality_level integer default 0
);
create table if not exists public.organization_roles (
  id text primary key, organization_id uuid not null, role_key text, title text,
  active boolean default true, is_system boolean default false
);
create table if not exists public.organization_role_permissions (
  id text primary key, organization_id uuid not null, role_id text not null,
  module_key text not null, capabilities text[] not null default array['read']::text[],
  scope_type text, scope_id text, confidentiality_level integer default 0
);
create table if not exists public.organization_member_roles (
  id text primary key, organization_id uuid not null, member_id uuid not null,
  role_id text not null, active boolean default true
);
    create or replace function private.current_organization_ids() returns setof uuid
    language sql stable security definer set search_path = '' as $$
      select m.organization_id from public.organization_members m
       where m.user_id = (select auth.uid()) and m.status = 'active'
    $$;
    create or replace function private.default_organization_id() returns uuid
    language sql stable security definer set search_path = '' as $$
      select m.organization_id from public.organization_members m
       where m.user_id = (select auth.uid()) and m.status = 'active'
       order by m.created_at, m.organization_id limit 1
    $$;
    create or replace function private.my_organization_ids() returns setof uuid
    language sql stable security definer set search_path = '' as $$
      select m.organization_id from public.organization_members m
       where m.user_id = (select auth.uid()) and m.status = 'active'
    $$;
  `);
}
),
      data jsonb not null check (octet_length(data::text) < 1000000),
      updated_at timestamptz not null default now(),
      organization_id uuid not null,
      primary key (organization_id, collection, id)
    );

    -- همان فهرست collectionهای آخرین مهاجرت مخزن (20260930025546)
    alter table public.records drop constraint if exists records_collection_check;
    alter table public.records add constraint records_collection_check check (collection = any(array[
      'companies','contacts','products','invoices','cheques','expenses','settings','purchases','payments',
      'fiscalYears','accounts','dimensionTypes','dimensionValues','accountDimensionRules','branches','projects','projectLinks','postingProfiles',
      'journalVouchers','journalLines','journalLineDimensions','contracts','contractAmendments','contractParties','contractDeductions','guarantees','guaranteeEvents','contractStatements','phase4Audit',
      'warehouses','stockMovements','inventoryCounts','fixedAssets','assetDepreciations','currencies','exchangeRates','costCenters','importBatches','integrationConnections','integrationOutbox','phase5Audit',
      'employees','employmentContracts','employeeLeave','cashboxes','pettyCashFunds','complianceRules','payrollRuns','payrollLines','employeeBenefitAccruals','pettyCashTransactions','budgets','costDrivers','costAllocations','intercompanyTransactions','enterpriseAudit',
      'officeRegistries','correspondence','correspondenceAttachments','correspondenceReferrals','correspondenceAudit','requestTypes','requests','requestActions'
    ]::text[]));

    create or replace function public.touch_updated_at() returns trigger
    language plpgsql set search_path = public as $$
    begin new.updated_at := now(); return new; end $$;
    drop trigger if exists records_touch on public.records;
    create trigger records_touch before update on public.records
      for each row execute function public.touch_updated_at();
  `);
}

// گاردهای موجود مخزن (برای اثبات اینکه مهاجرت جدید با آن‌ها تضاد ندارد)
export async function installExistingRepoGuards(db) {
  await db.exec(`
    create or replace function public.finora_guard_posted_journal()
    returns trigger language plpgsql security invoker set search_path = public as $$
    declare old_status text := old.data->>'status'; new_status text;
    begin
      if old.collection <> 'journalVouchers' or old_status not in ('posted','reversed') then
        return case when tg_op='DELETE' then old else new end;
      end if;
      if tg_op='DELETE' then raise exception 'posted/reversed journal voucher is immutable'; end if;
      new_status := new.data->>'status';
      if old_status='posted' and new_status='reversed'
         and (old.data - array['status','reversalVoucherId','reversedAt']) =
             (new.data - array['status','reversalVoucherId','reversedAt'])
         and coalesce(new.data->>'reversalVoucherId','') <> '' then
        return new;
      end if;
      if new.data = old.data then return new; end if;
      raise exception 'posted/reversed journal voucher is immutable';
    end $$;

    drop trigger if exists trg_finora_guard_posted_journal on public.records;
    create trigger trg_finora_guard_posted_journal
    before update or delete on public.records
    for each row execute function public.finora_guard_posted_journal();

    create unique index if not exists ux_finora_journal_number
    on public.records(owner_id,(data->>'companyId'),(data->>'fiscalYearId'),(data->>'number'))
    where collection='journalVouchers' and data->>'status' in ('posted','reversed');

    create unique index if not exists ux_finora_journal_source_version
    on public.records(owner_id,(data->>'companyId'),(data->>'sourceType'),(data->>'sourceId'),((coalesce(data->>'sourceVersion','1'))::integer))
    where collection='journalVouchers' and data->>'status' in ('posted','reversed') and coalesce(data->>'sourceId','') <> '';

    create unique index if not exists ux_finora_posted_source_identity
    on public.records ((coalesce(organization_id::text,owner_id::text)),(data->>'sourceType'),(data->>'sourceId'),
                       (coalesce(nullif(data->>'sourceVersion',''),'1')))
    where collection='journalVouchers' and data->>'status' in ('posted','reversed')
      and data->>'sourceType' in ('sale','purchase','receipt','payment','expense','income')
      and coalesce(data->>'sourceId','')<>'';
  `);
}

// جدول profiles (نقش کاربر) — معادل واقعی مخزن برای آزمون‌های SoD.
// ⚠️ اصلاح ۲۰۲۶-۱۲-۰۷: این هارنس پیش‌تر ستون `organization_id` را روی profiles
// می‌ساخت؛ چنین ستونی در هیچ مهاجرت مخزن وجود ندارد (سازمان در
// organization_members است). همین اختلاف باعث شد باگ واقعی مهاجرت کارتابل
// (خواندن ستون ناموجود) در آزمون PGlite دیده نشود. اکنون هارنس دقیقاً همان
// ستون‌های مخزن را می‌سازد.
export async function installProfilesSchema(db) {
  await db.exec(`
    create table if not exists public.profiles (
      id uuid primary key,
      username text,
      role text not null default 'user' check (role in ('user','admin')),
      created_at timestamptz not null default now()
    );
  `);
}

// سازمان و عضویت واقعی — همان جدول‌هایی که مهاجرت RBAC می‌سازد و سیاست‌های
// کارتابل/SoD به آن‌ها تکیه می‌کنند (نه یک ستون فرضی روی profiles).
export async function installOrganizationSchema(db) {
  await db.exec(`
    create table if not exists public.organizations (
      id uuid primary key default gen_random_uuid(),
      owner_user_id uuid not null,
      name text not null default 'org',
      status text not null default 'active',
      created_at timestamptz not null default now()
    );
    create table if not exists public.organization_members (
      id uuid primary key default gen_random_uuid(),
      organization_id uuid not null references public.organizations(id) on delete cascade,
      user_id uuid not null,
      unit_id uuid,
      position_title text,
      status text not null default 'active',
      is_owner boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (organization_id,user_id)
    );/* RBAC موجود: این چهار جدول در مهاجرت organization-rbac واقعی‌اند و فاز ۲
   مجوز را از همین‌ها می‌خواند (مدل موازی ساخته نشود). */
create table if not exists public.member_module_permissions (
  id text primary key,
  organization_id uuid not null,
  member_id uuid not null,
  module_key text not null,
  capabilities text[] not null default array['read']::text[],
  scope_type text, scope_id text, confidentiality_level integer default 0
);
create table if not exists public.organization_roles (
  id text primary key, organization_id uuid not null, role_key text, title text,
  active boolean default true, is_system boolean default false
);
create table if not exists public.organization_role_permissions (
  id text primary key, organization_id uuid not null, role_id text not null,
  module_key text not null, capabilities text[] not null default array['read']::text[],
  scope_type text, scope_id text, confidentiality_level integer default 0
);
create table if not exists public.organization_member_roles (
  id text primary key, organization_id uuid not null, member_id uuid not null,
  role_id text not null, active boolean default true
);
    create or replace function private.current_organization_ids() returns setof uuid
    language sql stable security definer set search_path = '' as $$
      select m.organization_id from public.organization_members m
       where m.user_id = (select auth.uid()) and m.status = 'active'
    $$;
    create or replace function private.default_organization_id() returns uuid
    language sql stable security definer set search_path = '' as $$
      select m.organization_id from public.organization_members m
       where m.user_id = (select auth.uid()) and m.status = 'active'
       order by m.created_at, m.organization_id limit 1
    $$;
    create or replace function private.my_organization_ids() returns setof uuid
    language sql stable security definer set search_path = '' as $$
      select m.organization_id from public.organization_members m
       where m.user_id = (select auth.uid()) and m.status = 'active'
    $$;
  `);
}
