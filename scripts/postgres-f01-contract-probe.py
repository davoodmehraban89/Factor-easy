#!/usr/bin/env python3
"""Real-PostgreSQL evidence probe for the invoice finalization contract.

Runs ONLY a private, throwaway cluster created under a temporary directory and
deleted afterwards (Unix socket, no network listener, synthetic users/data).
It is not Supabase, not production, and not a substitute for browser acceptance.

Part A documents the current repository behaviour (baseline gaps F01/F02).
Part B exercises the proposed not-applied contract migration on the same engine.

Usage:  python3 scripts/postgres-f01-contract-probe.py
Set PG_BIN if initdb/pg_ctl/psql are not at /usr/lib/postgresql/17/bin.
"""
import json, os, shutil, subprocess, tempfile, threading, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PG_BIN = os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin')
OWNER = '11111111-1111-1111-1111-111111111111'
OTHER = '22222222-2222-2222-2222-222222222222'
FY = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
FAILURES = []


def binary(name):
    candidate = Path(PG_BIN) / name
    found = str(candidate) if candidate.exists() else shutil.which(name)
    if not found:
        raise RuntimeError(f'{name} missing: set PG_BIN to a local PostgreSQL bin directory')
    return found


def check(condition, label, detail=''):
    print(('PASS ' if condition else 'FAIL ') + label + (f'  [{detail}]' if detail else ''), flush=True)
    if not condition:
        FAILURES.append(label)


def main():
    with tempfile.TemporaryDirectory(prefix='finora-pg-') as base:
        data, sock = Path(base) / 'data', Path(base) / 'socket'
        sock.mkdir(mode=0o700)
        run = lambda args: subprocess.run(args, check=True, text=True,
                                         stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        run([binary('initdb'), '-D', str(data), '-A', 'trust', '--no-locale', '--encoding=UTF8'])
        run([binary('pg_ctl'), '-D', str(data), '-l', str(Path(base) / 'postgres.log'),
             '-o', f"-c listen_addresses='' -k {sock} -p 55439", '-w', 'start'])
        env = dict(os.environ, PGHOST=str(sock), PGPORT='55439',
                   PGUSER=os.environ.get('USER', 'user'), PGDATABASE='postgres')
        psql = [binary('psql'), '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1']

        def sql(statement, ok=True):
            p = subprocess.run(psql, input=statement, text=True, env=env,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if ok and p.returncode:
                raise RuntimeError(p.stderr)
            return p

        try:
            sql('''
create role anon nologin; create role authenticated nologin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('finora.test.uid',true),'')::uuid $$;
create function public.has_active_license() returns boolean language sql stable as $$ select coalesce(current_setting('finora.test.license',true),'on')='on' $$;
create table public.records(owner_id uuid not null default auth.uid(),collection text not null,id text not null,data jsonb not null,updated_at timestamptz not null default now(),organization_id uuid,primary key(owner_id,collection,id));
create table public.profiles(id uuid primary key, username text, role text, organization_id uuid);
grant usage on schema auth,public to authenticated;
grant select,insert,update,delete on public.records to authenticated;
-- Deliberately simplified synthetic policy (owner-only), NOT production RBAC.
alter table public.records enable row level security;
create policy synthetic_owner on public.records to authenticated using(owner_id=auth.uid()) with check(owner_id=auth.uid());
''')
            for filename in [
                '20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql',
                '20261206150000_finora_sync_upsert_guard_compatible.sql',
                '20261206000000_finora_atomic_posting_engine.sql',
                '20260929193348_posted_source_immutability_guard.sql',
                '20260929221754_iran_enterprise_financial_controls.sql',
                '20261206140000_finora_birth_not_posted.sql',
            ]:
                sql((ROOT / 'supabase/migrations' / filename).read_text())
            sql(f"""
insert into public.records(owner_id,collection,id,data) values
 ('{OWNER}','companies','C1','{{}}'), ('{OWNER}','companies','C2','{{}}'),
 ('{OWNER}','fiscalYears','{FY}','{{"status":"open"}}'),
 ('{OWNER}','accounts','A1','{{"companyId":"C1","postingAllowed":true}}'),
 ('{OWNER}','accounts','A2','{{"companyId":"C1","postingAllowed":true}}'),
 ('{OWNER}','invoices','I1','{{"companyId":"C1","grandTotal":100,"accountingStatus":"draft"}}'),
 ('{OWNER}','invoices','I2','{{"companyId":"C1","grandTotal":50,"accountingStatus":"draft"}}');
""")
            def as_user(uid):
                return f"set role authenticated; set finora.test.uid='{uid}'; "

            def ledger_event(source='I1', company='C1', amount=100, date='1405/01/01'):
                return {'companyId': company, 'fiscalYearId': FY, 'date': date,
                        'description': 'synthetic sale', 'sourceType': 'sale', 'sourceId': source,
                        'sourceVersion': 1,
                        'lines': [{'accountId': 'A1', 'debit': amount, 'credit': 0},
                                  {'accountId': 'A2', 'debit': 0, 'credit': amount}]}

            def call(event, fn='finora_post_event'):
                return 'select public.' + fn + "('" + json.dumps(event, separators=(',', ':')) + "'::jsonb);"

            def call_source(event, ok=True):
                return sql(as_user(OWNER) + call(dict(event, sourceCollection='invoices'),
                                                 'finora_post_source_event'), ok)

            def scalar(statement):
                return sql(statement).stdout.strip()

            def jload(process):
                return json.loads(process.stdout.strip())

            def expect_error(make_statement, code, label):
                p = sql(make_statement(), ok=False)
                matched = p.returncode != 0 and code in (p.stderr + p.stdout)
                check(matched, label, code if matched else (p.stderr + p.stdout).strip()[:200])

            print('\n== Part A — current repository behaviour (baseline gaps) ==')
            expect_error(lambda: as_user(OWNER) + call(ledger_event()),
                         'permission denied for function finora_ledger_validate_lines',
                         'A1 authenticated cannot execute the revoked helper (privilege gap)')
            # Temporary grants inside this throwaway cluster, to inspect logic only.
            sql('grant execute on function public.finora_ledger_validate_lines(uuid,text,jsonb), public.finora_ledger_next_number(uuid,text,uuid) to authenticated;')

            first = subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, text=True, env=env, bufsize=1)
            first.stdin.write(as_user(OWNER) + 'begin; ' + call(ledger_event()) + " select 'LOCK_HELD'; select pg_sleep(2); commit;\n")
            first.stdin.close()
            result1 = first.stdout.readline().strip()
            check(first.stdout.readline().strip() == 'LOCK_HELD', 'A2 first transaction holds the source lock',
                  '' if result1 else first.stderr.read())
            second = {}

            def run_second():
                started = time.monotonic()
                second['response'] = jload(sql(as_user(OWNER) + call(ledger_event())))
                second['elapsed'] = time.monotonic() - started

            thread = threading.Thread(target=run_second)
            thread.start(); thread.join(timeout=15)
            committed = first.wait(timeout=5)
            one, two = json.loads(result1), second.get('response', {})
            check(not thread.is_alive() and committed == 0 and second.get('elapsed', 0) > 1
                  and one.get('voucherId') == two.get('voucherId') and two.get('idempotent') is True,
                  'A3 ledger engine serializes two sessions on the source',
                  f"blocked={second.get('elapsed', 0):.2f}s")
            counts = scalar("select string_agg(collection||'='||c, ',' order by collection) from (select collection,count(*) c from public.records where collection in ('journalVouchers','journalLines','enterpriseAudit') group by collection) t;")
            check(counts == 'enterpriseAudit=1,journalLines=2,journalVouchers=1', 'A4 one voucher, two lines, one audit row', counts)
            invoice = json.loads(scalar("select data from public.records where collection='invoices' and id='I1';"))
            check(invoice.get('accountingStatus') == 'draft' and not invoice.get('journalVoucherId'),
                  'A5 GAP: source stays draft and unlinked after a posted voucher')
            replay = jload(sql(as_user(OWNER) + call(ledger_event(amount=999))))
            check(replay.get('idempotent') is True and replay.get('debit') == 100,
                  'A6 GAP: changed payload replay is reported successful')
            cross = jload(sql(as_user(OWNER) + call(ledger_event(company='C2'))))
            check(cross.get('voucherId') == one.get('voucherId'),
                  'A7 GAP: cross-company replay returns the other company voucher')
            missing = jload(sql(as_user(OWNER) + call(ledger_event(source='MISSING'))))
            check(missing.get('ok') is True, 'A8 GAP: ledger posts for a source that does not exist')
            sql(f"alter table public.records disable trigger user; update public.records set data=data||'{{\"journalVoucherId\":\"{one['voucherId']}\"}}'::jsonb where id='I1' and collection='invoices'; alter table public.records enable trigger user;")
            expect_error(lambda: as_user(OWNER) + "update public.records set data=data||'{\"grandTotal\":200}'::jsonb where collection='invoices' and id='I1';",
                         'immutable', 'A9 posted-linked source edit is rejected by the guard')
            # Cleanup between parts needs the row guards out of the way; this is a
            # throwaway cluster and the reset is not part of any tested contract.
            sql('set session_replication_role = replica; delete from public.records; set session_replication_role = origin;')
            sql(f"""
insert into public.records(owner_id,collection,id,data) values
 ('{OWNER}','companies','C1','{{}}'), ('{OWNER}','companies','C2','{{}}'),
 ('{OWNER}','fiscalYears','{FY}','{{"status":"open"}}'),
 ('{OWNER}','accounts','A1','{{"companyId":"C1","postingAllowed":true}}'),
 ('{OWNER}','accounts','A2','{{"companyId":"C1","postingAllowed":true}}'),
 ('{OWNER}','invoices','I1','{{"companyId":"C1","grandTotal":100,"accountingStatus":"draft"}}'),
 ('{OWNER}','invoices','I2','{{"companyId":"C1","grandTotal":50,"accountingStatus":"draft"}}');
""")

            print('\n== Part B — proposed contract migration (NOT applied anywhere) ==')
            for filename in ['20261206160000_finora_posting_helper_privileges.sql',
                             '20261206170000_finora_post_source_event.sql',
                             '20261206180000_finora_ledger_integrity_audit.sql',
                             '20261206190000_finora_source_event_draft_lifecycle.sql']:
                sql((ROOT / 'supabase/migrations' / filename).read_text())
            # B1: two sessions, one contract call, same source.
            holder = subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, text=True, env=env, bufsize=1)
            contract = dict(ledger_event(), sourceCollection='invoices')
            holder.stdin.write(as_user(OWNER) + 'begin; ' + call(contract, 'finora_post_source_event') + " select 'LOCK_HELD'; select pg_sleep(2); commit;\n")
            holder.stdin.close()
            held = holder.stdout.readline().strip()
            check(holder.stdout.readline().strip() == 'LOCK_HELD', 'B1 contract call holds the row lock',
                  '' if held else holder.stderr.read())
            late = {}

            def run_late():
                started = time.monotonic()
                late['response'] = jload(call_source(contract))
                late['elapsed'] = time.monotonic() - started

            thread = threading.Thread(target=run_late)
            thread.start(); thread.join(timeout=15)
            holder_rc = holder.wait(timeout=5)
            first_result, late_result = json.loads(held), late.get('response', {})
            check(not thread.is_alive() and holder_rc == 0, 'B2 second session finishes after the first commits',
                  holder.stderr.read() if holder_rc else '')
            check(late.get('elapsed', 0) > 1 and late_result.get('idempotent') is True
                  and late_result.get('voucherId') == first_result.get('voucherId'),
                  'B3 concurrent second finalization is serialized, one voucher',
                  f"blocked={late.get('elapsed', 0):.2f}s")
            counts = scalar("select string_agg(collection||'='||c, ',' order by collection) from (select collection,count(*) c from public.records where collection in ('journalVouchers','journalLines','enterpriseAudit') group by collection) t;")
            check(counts == 'enterpriseAudit=1,journalLines=2,journalVouchers=1', 'B4 exactly one voucher/lines/audit for two sessions', counts)
            source = json.loads(scalar("select data from public.records where collection='invoices' and id='I1';"))
            check(source.get('accountingStatus') == 'posted'
                  and source.get('journalVoucherId') == first_result.get('voucherId'),
                  'B5 source is posted and linked in the same transaction')
            numbers = scalar("select string_agg(data->>'number', ',') from public.records where collection='journalVouchers';")
            expect_error(lambda: as_user(OWNER) + call(dict(contract, lines=[{'accountId': 'A1', 'debit': 999, 'credit': 0}, {'accountId': 'A2', 'debit': 0, 'credit': 999}]), 'finora_post_source_event'),
                         'FINORA_SOURCE_EVENT_CONFLICT', 'B6 replay with a different payload is a conflict')
            expect_error(lambda: as_user(OWNER) + call(dict(contract, companyId='C2'), 'finora_post_source_event'),
                         'FINORA_SOURCE_COMPANY_MISMATCH', 'B7 cross-company finalization is refused')
            expect_error(lambda: as_user(OWNER) + call(dict(ledger_event(source='MISSING'), sourceCollection='invoices'), 'finora_post_source_event'),
                         'FINORA_SOURCE_NOT_FOUND', 'B8 missing source is refused')
            expect_error(lambda: as_user(OTHER) + call(contract, 'finora_post_source_event'),
                         'FINORA_SOURCE_NOT_FOUND', 'B9 another owner cannot reach the tenant source (RLS)')
            expect_error(lambda: as_user(OWNER) + call(dict(ledger_event(source='I2'), sourceCollection='invoices'), 'finora_post_source_event'),
                         'FINORA_SOURCE_AMOUNT_MISMATCH', 'B10 ledger must mirror the source amount')
            before = scalar("select count(*) from public.records where collection='journalVouchers';")
            check(before == '1', 'B11 amount mismatch leaves no voucher behind', before)
            expect_error(lambda: as_user(OWNER) + call(contract, 'finora_post_source_event') + as_user(OWNER) +
                         "update public.records set data=data||'{\"grandTotal\":200}'::jsonb where collection='invoices' and id='I1';",
                         'immutable', 'B12 posted source stays immutable after the contract')
            fresh = jload(call_source(dict(ledger_event(source='I2'), sourceCollection='invoices',
                                           lines=[{'accountId': 'A1', 'debit': 50, 'credit': 0},
                                                  {'accountId': 'A2', 'debit': 0, 'credit': 50}])))
            numbers_after = scalar("select string_agg(data->>'number', ',' order by data->>'number') from public.records where collection='journalVouchers';")
            check(fresh.get('ok') is True and numbers_after == '1,2',
                  'B13 a second independent source gets the next number, no duplicate', numbers_after)
            print('\n== Part C — read-only ledger integrity audit (not applied anywhere) ==')
            def findings(uid=OWNER):
                rows = sql(as_user(uid) + "select code||'|'||record_id from public.finora_ledger_integrity_findings() order by 1;").stdout.strip()
                return [r for r in rows.splitlines() if r]

            check(findings() == [], 'C1 consistent data after the contract produces no findings', str(findings()))

            # Legacy/corrupt shapes are inserted only in this throwaway cluster, with the
            # row guards disabled so the audit itself is what is being measured.
            # Duplicate numbers cannot exist while ux_finora_journal_number is in place
            # (the database blocks them), so the index is dropped to simulate data that
            # predates it; it is restored after the seeded rows are removed.
            sql('drop index public.ux_finora_journal_number;')
            sql(f"""
set session_replication_role = replica;
insert into public.records(owner_id,collection,id,data) values
 ('{OWNER}','invoices','L1','{{"companyId":"C1","grandTotal":10,"accountingStatus":"posted"}}'),
 ('{OWNER}','invoices','L2','{{"companyId":"C1","grandTotal":10,"accountingStatus":"draft","journalVoucherId":"JV-ORPHAN"}}'),
 ('{OWNER}','invoices','L3','{{"companyId":"C1","grandTotal":10,"accountingStatus":"draft","journalVoucherId":"JVDUP1"}}'),
 ('{OWNER}','invoices','L4','{{"companyId":"C1","grandTotal":10,"accountingStatus":"posted","journalVoucherId":"JVDUP2"}}'),
 ('{OWNER}','journalVouchers','JVDUP1','{{"companyId":"C1","fiscalYearId":"{FY}","number":"77","status":"posted","sourceType":"sale","sourceId":"L3","totalDebit":10,"totalCredit":10,"postingEngine":"legacy"}}'),
 ('{OWNER}','journalVouchers','JVDUP2','{{"companyId":"C1","fiscalYearId":"{FY}","number":"77","status":"posted","sourceType":"sale","sourceId":"L4","totalDebit":10,"totalCredit":10}}'),
 ('{OWNER}','journalLines','JL-A','{{"companyId":"C1","voucherId":"JVDUP1","lineNo":1,"accountId":"A1","debit":10,"credit":0}}'),
 ('{OWNER}','journalLines','JL-B','{{"companyId":"C2","voucherId":"JVDUP1","lineNo":2,"accountId":"A2","debit":0,"credit":10}}'),
 ('{OWNER}','journalLines','JL-C','{{"companyId":"C1","voucherId":"JVDUP2","lineNo":1,"accountId":"A1","debit":7,"credit":0}}');
set session_replication_role = origin;
""")
            count_before = scalar('select count(*) from public.records;')
            codes = findings()
            count_after = scalar('select count(*) from public.records;')
            expected = {
                'SOURCE_POSTED_WITHOUT_LINK|L1',
                'SOURCE_LINK_INVALID|L2',
                'SOURCE_LINKED_BUT_DRAFT|L3',
                'VOUCHER_NUMBER_DUPLICATE|JVDUP1',
                'VOUCHER_LINE_COMPANY_MISMATCH|JVDUP1',
                'VOUCHER_AUDIT_MISSING|JVDUP1',
                'VOUCHER_LINES_UNBALANCED|JVDUP2',
                'VOUCHER_LINE_SUM_MISMATCH|JVDUP2',
                'VOUCHER_WITHOUT_LINES|JVDUP2',
            }
            missing = sorted(expected - set(codes))
            check(not missing, 'C2 every seeded inconsistency is reported with its code and record', ','.join(missing))
            allowed = {'SOURCE_POSTED_WITHOUT_LINK', 'SOURCE_LINK_INVALID', 'SOURCE_LINKED_BUT_DRAFT',
                       'VOUCHER_NUMBER_DUPLICATE', 'VOUCHER_LINE_COMPANY_MISMATCH', 'VOUCHER_AUDIT_MISSING',
                       'VOUCHER_LINES_UNBALANCED', 'VOUCHER_LINE_SUM_MISMATCH', 'VOUCHER_WITHOUT_LINES'}
            unknown = sorted({c.split('|')[0] for c in codes} - allowed)
            check(not unknown, 'C3 no code outside the documented contract', ','.join(unknown))
            check(count_before == count_after, 'C4 audit writes nothing', f'{count_before} -> {count_after}')
            check(findings(OTHER) == [], 'C5 another user sees no findings (RLS)', str(findings(OTHER)))

            # Remove the seeded legacy rows and prove the database itself refuses the
            # duplicate that the audit reported (the index goes back and rejects it).
            sql("""set session_replication_role = replica;
delete from public.records where id in ('L1','L2','L3','L4','JVDUP1','JVDUP2','JL-A','JL-B','JL-C');
set session_replication_role = origin;""")
            sql("create unique index ux_finora_journal_number on public.records(owner_id,(data->>'companyId'),(data->>'fiscalYearId'),(data->>'number')) where collection='journalVouchers' and data->>'status' in ('posted','reversed');")
            duplicate = sql(f"set session_replication_role = replica; insert into public.records(owner_id,collection,id,data) values ('{OWNER}','journalVouchers','DUPA','{{\"companyId\":\"C1\",\"fiscalYearId\":\"{FY}\",\"number\":\"1\",\"status\":\"posted\"}}');", ok=False)
            sql('set session_replication_role = origin;')
            check(duplicate.returncode != 0 and 'ux_finora_journal_number' in duplicate.stderr,
                  'C6 restored unique index rejects the duplicate the audit would report')
            expect_error(lambda: as_user(OWNER) + "delete from public.records where collection='invoices' and id='I1';",
                         'immutable', 'C7 audit availability does not weaken the immutability guards')
            check(findings() == [], 'C8 clean state again produces no findings', str(findings()))

            print('\n== Part D — five-session stampede and edit-vs-finalize (proposed contract) ==')
            # Two independent sources finalised by five sessions each, all at once.
            # The contract must yield exactly one posted voucher per source and no
            # duplicate numbers; no session may report a distinct voucher.
            sql("""set session_replication_role = replica;
insert into public.records(owner_id,collection,id,data) values
 ('%s','invoices','S1','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","accountingVersion":1}'),
 ('%s','invoices','S2','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","accountingVersion":1}');
set session_replication_role = origin;""" % (OWNER, OWNER))

            def finalize(source, results, idx):
                payload = dict(ledger_event(source=source), sourceCollection='invoices')
                try:
                    results[idx] = jload(sql(as_user(OWNER) + call(payload, 'finora_post_source_event')))
                except Exception as exc:          # noqa: BLE001 - recorded as an error result
                    results[idx] = {'error': str(exc)[:160]}

            for source in ('S1', 'S2'):
                results = {}
                threads = [threading.Thread(target=finalize, args=(source, results, i)) for i in range(5)]
                started = time.monotonic()
                for t in threads: t.start()
                for t in threads: t.join(timeout=30)
                elapsed = time.monotonic() - started
                finals = [r for r in results.values() if r.get('ok') is True]
                voucher_ids = {r.get('voucherId') for r in finals}
                errors = [r.get('error') or r.get('code') for r in results.values() if r.get('ok') is not True]
                check(len(finals) == 5 and len(voucher_ids) == 1 and not errors,
                      f'D  five sessions on {source} agree on exactly one voucher',
                      f'{len(finals)}/5 ok, unique={len(voucher_ids)}, errors={len(errors)}, {elapsed:.2f}s')
            numbers = scalar("select string_agg(data->>'number', ',' order by (data->>'number')::int) from public.records where collection='journalVouchers';")
            check(numbers == '1,2,3,4', 'D  voucher numbers remain unique and sequential', numbers)
            posted_sources = scalar("select string_agg(id||':'||coalesce(data->>'accountingStatus',''), ',' order by id) from public.records where collection='invoices' and id in ('S1','S2');")
            check(posted_sources == 'S1:posted,S2:posted', 'D  both sources posted exactly once', posted_sources)
            lines_per_voucher = scalar("select string_agg(c::text, ',') from (select count(*) c from public.records where collection='journalLines' group by data->>'voucherId' order by 1) t;")
            check(lines_per_voucher == '2,2,2,2', 'D  no voucher has duplicated lines', lines_per_voucher)

            # Concurrent edit and finalize on the same attached draft.
            sql("""set session_replication_role = replica;
insert into public.records(owner_id,collection,id,data) values
 ('%s','invoices','S3','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","accountingVersion":1,"journalVoucherId":"JV-DRAFT"}'),
 ('%s','journalVouchers','JV-DRAFT','{"companyId":"C1","fiscalYearId":"%s","number":"99","status":"draft","sourceType":"sale","sourceId":"S3","sourceVersion":1,"totalDebit":100,"totalCredit":100}');
set session_replication_role = origin;""" % (OWNER, OWNER, FY))
            race = {}

            def finalizer():
                payload = dict(ledger_event(source='S3'), sourceCollection='invoices')
                try: race['finalize'] = jload(sql(as_user(OWNER) + call(payload, 'finora_post_source_event')))
                except Exception as exc: race['finalize'] = {'error': str(exc)[:160]}

            def editor():
                payload = {'companyId': 'C1', 'sourceCollection': 'invoices', 'sourceId': 'S3',
                           'date': '1405/01/01', 'lines': [{'accountId': 'A1', 'debit': 120, 'credit': 0},
                                                           {'accountId': 'A2', 'debit': 0, 'credit': 120}]}
                try: race['edit'] = jload(sql(as_user(OWNER) + call(payload, 'finora_update_source_event')))
                except Exception as exc: race['edit'] = {'error': str(exc)[:160]}

            t1, t2 = threading.Thread(target=finalizer), threading.Thread(target=editor)
            t1.start(); t2.start(); t1.join(30); t2.join(30)
            fin, edt = race.get('finalize', {}), race.get('edit', {})
            draft = json.loads(scalar("select data from public.records where collection='journalVouchers' and id='JV-DRAFT';"))
            source3 = json.loads(scalar("select data from public.records where collection='invoices' and id='S3';"))
            # Row lock ⇒ the two operations cannot interleave. Both may succeed in
            # sequence (edit first, then finalize); what must never happen is a mix:
            # a posted voucher still carrying the editor's lines, or two vouchers.
            draft_lines = scalar("select count(*) from public.records where collection='journalLines' and data->>'voucherId'='JV-DRAFT';")
            s3_vouchers = scalar("select count(*) from public.records where collection='journalVouchers' and data->>'sourceId'='S3';")
            serialised = (
                s3_vouchers == '1' and draft_lines == '2'
                and source3.get('accountingStatus') == 'posted'
                and draft.get('status') == 'posted'
                and float(draft.get('totalDebit') or 0) == 100.0          # finalize payload wins atomically
                and not (edt.get('ok') is True and draft.get('status') == 'draft'
                         and float(draft.get('totalDebit') or 0) not in (100.0, 120.0))
            )
            check(serialised,
                  'D  edit and finalize serialise atomically (no mixed lines, no second voucher)',
                  f"finalize={fin.get('ok', fin.get('code'))}, edit={edt.get('ok', edt.get('code'))}, "
                  f"status={draft.get('status')}, total={draft.get('totalDebit')}, lines={draft_lines}, vouchers={s3_vouchers}")
            remaining = findings()
            check(remaining == [], 'D  audit after the stampede reports no inconsistency', ','.join(remaining))

            print('\nRESULT: ' + ('ALL CHECKS PASSED' if not FAILURES else 'FAILURES: ' + str(FAILURES)))
            print('SCOPE: private PostgreSQL 17 cluster; selected repo migrations + synthetic schema/RLS/users; not Supabase or production.')
        finally:
            run([binary('pg_ctl'), '-D', str(data), '-m', 'immediate', '-w', 'stop'])
    return 1 if FAILURES else 0


if __name__ == '__main__':
    raise SystemExit(main())
