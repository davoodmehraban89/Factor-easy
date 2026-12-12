-- An owner-scoped draft workspace. Source records, posting and approvals are independent.
create table public.finora_working_books (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  owner_id uuid not null references auth.users(id),
  company_id text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, owner_id, company_id)
);
create table public.finora_working_drafts (
  book_id uuid not null references public.finora_working_books(id) on delete restrict,
  source_collection text not null check (source_collection in ('invoices','purchases','journalVouchers','cheques','payments','expenses')),
  source_id text not null,
  status text not null default 'draft' check (status='draft'),
  snapshot jsonb not null check (jsonb_typeof(snapshot)='object'),
  removed boolean not null default false,
  primary key (book_id,source_collection,source_id)
);
alter table public.finora_working_books enable row level security;
alter table public.finora_working_drafts enable row level security;
revoke all on public.finora_working_books,public.finora_working_drafts from public,anon,authenticated;
grant select on public.finora_working_books,public.finora_working_drafts to authenticated;
grant update(removed) on public.finora_working_drafts to authenticated;
create policy workbook_owner on public.finora_working_books for select to authenticated using (
  owner_id=(select auth.uid()) and exists (
    select 1 from public.records c where c.collection='companies'
    and c.organization_id=finora_working_books.organization_id and c.owner_id=finora_working_books.owner_id
    and c.id=finora_working_books.company_id
  ) and private.can_access_record(organization_id,'journalVouchers',owner_id,
       jsonb_build_object('companyId',company_id),'read')
);
create policy workbook_draft_read on public.finora_working_drafts for select to authenticated using (
  exists (select 1 from public.finora_working_books b where b.id=book_id and
    private.can_access_record(b.organization_id,source_collection,b.owner_id,
      jsonb_build_object('companyId',b.company_id),'read'))
);
create policy workbook_draft_remove on public.finora_working_drafts for update to authenticated using (
  exists (select 1 from public.finora_working_books b where b.id=book_id and
    private.organization_has_module_entitlement(b.organization_id, private.collection_module(source_collection),true) and
    private.can_access_record(b.organization_id,source_collection,b.owner_id,
      jsonb_build_object('companyId',b.company_id),'delete'))
) with check (exists (select 1 from public.finora_working_books b where b.id=book_id));
