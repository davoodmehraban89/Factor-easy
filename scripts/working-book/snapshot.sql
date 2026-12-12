-- Set finora.workbook_org and finora.workbook_owner in the calling transaction.
-- Every entry is a copy. Source status is retained only as provenance.
create temporary table work_source on commit drop as
with scoped as (
  select collection,id,data from public.records
  where organization_id=current_setting('finora.workbook_org')::uuid
    and owner_id=current_setting('finora.workbook_owner')::uuid
), companies as (
  select id,data->>'name' as name from scoped where collection='companies'
)
select c.id as company_id,c.name as company_name,r.collection,r.id as source_id,
  jsonb_build_object(
    'number',r.data->>'number','date',r.data->>'date','due',r.data->>'due_date',
    'amount',coalesce(r.data->'grandTotal',r.data->'amount',r.data->'totalDebit'),
    'party',coalesce(r.data->>'contactName',r.data->>'supplierName'),
    'description',r.data->>'description','kind',coalesce(r.data->>'kind',r.data->>'voucherType',r.data->>'direction'),
    'sourceStatus',coalesce(r.data->>'status',r.data->>'documentStatus',r.data->>'accountingStatus'),
    'sourceVoucherId',r.data->>'journalVoucherId','sourceDocumentId',r.data->>'sourceId',
    'sourceVoucherStatus',v.data->>'status','sourceType',r.data->>'sourceType',
    'items',r.data->'items','lines',jl.lines
  ) as snapshot
from scoped r join companies c on r.data->>'companyId'=c.id
left join scoped v on v.collection='journalVouchers' and v.id=r.data->>'journalVoucherId' and v.data->>'companyId'=c.id
left join lateral (
  select jsonb_agg(jsonb_build_object('id',l.id,'code',a.data->>'code','account',a.data->>'title',
    'accountId',l.data->>'accountId','debit',l.data->'debit','credit',l.data->'credit',
    'description',l.data->>'description','contactId',l.data->>'counterpartyId','projectId',l.data->>'projectId',
    'dimensions',(select jsonb_agg(d.data order by d.id) from scoped d where d.collection='journalLineDimensions'
      and d.data->>'companyId'=c.id and d.data->>'voucherId'=r.id and d.data->>'journalLineId'=l.id))
    order by (l.data->>'lineNo')::int,l.id) as lines
  from scoped l left join scoped a on a.collection='accounts' and a.id=l.data->>'accountId' and a.data->>'companyId'=c.id
  where r.collection='journalVouchers' and l.collection='journalLines' and l.data->>'companyId'=c.id and l.data->>'voucherId'=r.id
) jl on true
where r.collection in ('invoices','purchases','journalVouchers','cheques','payments','expenses');
