import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

test('seed validates balances, scopes copies and restricts reversible removal to the authorized owner',async()=>{
  const db=new PGlite();
  const owner='00000000-0000-4000-8000-000000000001', other='00000000-0000-4000-8000-000000000002';
  const org='10000000-0000-4000-8000-000000000001';
  try{
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;create schema private;
      create table auth.users(id uuid primary key);create table public.organizations(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select current_setting('fixture.uid')::uuid $$;
      create function private.can_access_record(uuid,text,uuid,jsonb,text) returns boolean language sql stable as
        $$ select $3=auth.uid() and ($5='read' or current_setting('fixture.write')='on') $$;
      create function private.collection_module(text) returns text language sql as $$ select 'finance'::text $$;
      create function private.organization_has_module_entitlement(uuid,text,boolean) returns boolean language sql as $$ select true $$;
      grant usage on schema auth,private to authenticated;
      create table public.records(organization_id uuid,owner_id uuid,collection text,id text,data jsonb);
      grant select on public.records to authenticated;
      insert into auth.users values ('${owner}'),('${other}'); insert into public.organizations values ('${org}');
    `);
    for(const [collection,id,data] of [
      ['companies','A',{name:'A'}],['companies','B',{name:'B'}],
      ['accounts','X',{code:'1',companyId:'A'}],['accounts','Y',{code:'2',companyId:'A'}],
      ['journalVouchers','V',{status:'posted',companyId:'A',totalDebit:80}],
      ['journalLines','D',{voucherId:'V',companyId:'A',accountId:'X',debit:80,credit:0}],
      ['journalLines','C',{voucherId:'V',companyId:'A',accountId:'Y',credit:70,debit:0}],
      ['cheques','Q',{companyId:'A',status:'registered',amount:80}]
    ])await db.query('insert into public.records values ($1,$2,$3,$4,$5)',[org,owner,collection,id,data]);
    await db.exec(await readFile('supabase/migrations/20261212120000_finora_working_books.sql','utf8'));
    const snapshot=await readFile('scripts/working-book/snapshot.sql','utf8');
    const seed=(await readFile('scripts/working-book/seed.psql','utf8'))
      .replace(/^\\set ON_ERROR_STOP on$/m,'').replace('\\ir snapshot.sql',()=>snapshot)
      .replaceAll(":'org'","'"+org+"'").replaceAll(":'owner'","'"+owner+"'");
    await assert.rejects(db.exec(seed),/Unbalanced/);
    await db.exec('rollback');
    assert.equal((await db.query('select * from finora_working_books')).rows.length,0);
    await db.exec("update records set data=jsonb_set(data,'{credit}','80') where id='C'");
    const originals=(await db.query('select * from records order by id')).rows;
    await db.exec(seed);
    assert.equal((await db.query('select * from finora_working_books')).rows.length,2);
    assert.deepEqual((await db.query('select distinct status from finora_working_drafts')).rows,[{status:'draft'}]);
    await db.exec(`set role authenticated;set fixture.uid='${other}';set fixture.write='on'`);
    assert.equal((await db.query('select * from finora_working_drafts')).rows.length,0);
    await db.exec(`set fixture.uid='${owner}';set fixture.write='off'`);
    assert.equal((await db.query('select * from finora_working_drafts')).rows.length,2);
    const remove="update finora_working_drafts set removed=true where source_id='Q' returning source_id";
    assert.equal((await db.query(remove)).rows.length,0);
    await db.exec("set fixture.write='on'");
    assert.equal((await db.query(remove)).rows.length,1);
    await assert.rejects(db.exec("update finora_working_drafts set status='posted'"),/permission denied/);
    await assert.rejects(db.exec('delete from finora_working_drafts'),/permission denied/);
    await db.exec("update finora_working_drafts set removed=false where source_id='Q'");
    assert.equal((await db.query('select * from finora_working_drafts where not removed')).rows.length,2);
    await db.exec('reset role');
    await assert.rejects(db.exec(seed),/duplicate key/);await db.exec('rollback');
    assert.deepEqual((await db.query('select * from records order by id')).rows,originals);
  }finally{await db.close();}
});
