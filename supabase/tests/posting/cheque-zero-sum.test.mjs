// ============================================================================
// چک جمع‌صفر — بُعد COUNTERPARTY فقط روی سطر کنترل طرف‌حساب.
//
// این آزمون عمداً **مدل واقعی** را می‌سنجد: چک در records، سند از راه
// finora_cheque_register_draft، و مانده از راه finora_counterparty_balance —
// همان توابعی که در عملیات اجرا می‌شوند. نه یک شیء در حافظه.
//
// هستهٔ آزمون سه چیز است، و هر سه باید هم‌زمان درست باشند:
//   ۱) ماندهٔ طرف‌حساب برای چک ثبت‌شده **غیرصفر** است و **برابر مبلغ چک**
//      با علامت درست. اگر بُعد روی هر دو سطر بنشیند، این عدد دو برابر می‌شود
//      و آزمون قرمز می‌شود — همان باگی که مالک گزارش داد.
//   ۲) در حالت **فقط قطعی** (include_drafts=false) مانده صفر است تا سند
//      قطعی نشود. یعنی سند موقت در گزارش رسمی شمرده نمی‌شود.
//   ۳) مجموع **بدهکار و بستانکارِ سطرهای دارای بُعد** با هم برابر است و
//      جمعِ کل سند صفر می‌ماند. «جمع‌صفر» یعنی این، نه «بُعد همه‌جا هست».
//
// آزمون‌های پیشین «صفر بودن» را می‌پذیرفتند؛ اینجا **صفر قرمز است**.
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards,
  installProfilesSchema, installOrganizationSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');

const ORG = '0f000000-0000-4000-8000-000000000001';
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const CO = 'CO-A';
const FY = '55555555-5555-4555-8555-555555555551';
const CONTACT = 'DV-CUST-1';
const AMOUNT = 1500000;

// پایهٔ ثبت سند + گاردهای واقعی + فاز ۳/۴ چک + مهاجرت جمع‌صفر.
const MIGS = [
  '20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql',
  '20261206150000_finora_sync_upsert_guard_compatible.sql',
  '20261206000000_finora_atomic_posting_engine.sql',
  '20260929193348_posted_source_immutability_guard.sql',
  '20260929221754_iran_enterprise_financial_controls.sql',
  '20261206140000_finora_birth_not_posted.sql',
  '20261206160000_finora_posting_helper_privileges.sql',
  '20261206170000_finora_post_source_event.sql',
  '20261211050000_finora_post_event_direction_guard.sql',
  '20261211080000_finora_post_event_direction_lowest_layer.sql',
  '20261211110000_finora_post_event_draft_mode.sql',
  // چک: دفتر، اثر انتقال، ثبت موقت، و اصلاح جمع‌صفر
  '20261206040000_finora_cheque_ledger.sql',
  '20261213090000_finora_cheque_post_effect_phase3.sql',
  '20261213100000_finora_cheque_registration_draft.sql',
  '20261213160000_finora_cheque_zero_sum.sql',
];

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  test(`${id} — ${title}`, () => {
    assert.ok(ok, `${id} ${title}${detail ? ' | ' + detail : ''}`);
  });
};
const msg = (e) => String((e && e.message) || e).split('\n')[0];
const attempt = async (fn) => {
  try { return {ok: true, value: await fn()}; }
  catch (e) { return {ok: false, error: msg(e)}; }
};

let db = null;

async function boot() {
  if (db) { await db.close(); }
  db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db);
  await installOrganizationSchema(db);
  for (const f of MIGS) await db.exec(M(f));
  await setSession(db, {uid: OWNER, license: 'on'});

  // دادهٔ پایه: سازمان، شرکت، سال مالی، بُعد COUNTERPARTY و حساب‌های چارت.
  await db.query(`insert into public.organizations(id,owner_user_id,name) values($1,$2,'org')`,
    [ORG, OWNER]);
  await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status)
                  values($1,$2,true,'active')`, [ORG, OWNER]);

  // درج پایه با role replica تا گارد «تولد فقط پیش‌نویس» دادهٔ موجود را نگیرد.
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1,$2,'companies',$3,'{"id":"CO-A","name":"شرکت الف"}'::jsonb),
    ($1,$2,'fiscalYears',$4,'{"id":"FY1","companyId":"CO-A","status":"open","startDate":"1405/01/01"}'::jsonb),
    ($1,$2,'accounts','ACC-REC','{"companyId":"CO-A","code":"1114","name":"اسناد دریافتنی","active":"true","postingAllowed":true}'::jsonb),
    ($1,$2,'accounts','ACC-CTRL-REC','{"companyId":"CO-A","code":"1102","name":"کنترل دریافتنی","active":"true","postingAllowed":true}'::jsonb),
    ($1,$2,'accounts','ACC-CTRL-PAY','{"companyId":"CO-A","code":"2101","name":"کنترل پرداختنی","active":"true","postingAllowed":true}'::jsonb),
    ($1,$2,'accounts','ACC-PAY','{"companyId":"CO-A","code":"2111","name":"اسناد پرداختنی","active":"true","postingAllowed":true}'::jsonb),
    ($1,$2,'accounts','ACC-BANK','{"companyId":"CO-A","code":"1101","name":"صندوق و بانک","active":"true","postingAllowed":true}'::jsonb),
    ($1,$2,'dimensionTypes','DT-CP','{"code":"COUNTERPARTY","companyId":"CO-A","name":"طرف‌حساب"}'::jsonb),
    ($1,$2,'dimensionValues',$5,'{"id":"DV-CUST-1","dimensionTypeId":"DT-CP","companyId":"CO-A","active":"true","name":"مشتری الف"}'::jsonb)
  `, [OWNER, ORG, CO, FY, CONTACT]);
  await db.exec('set session_replication_role = origin;');
}

async function seedCheque({id = 'CHQ-1', direction = 'received', contact = CONTACT} = {}) {
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
                  values($1,$2,'cheques',$3,$4::jsonb)`,
    [OWNER, ORG, id, JSON.stringify({
      id, ownerUserId: OWNER, companyId: CO, fiscalYearId: FY,
      direction, contactId: contact, amount: AMOUNT, status: 'registered',
      date: '1405/09/01', number: 'CH-001',
    })]);
  await db.exec('set session_replication_role = origin;');
}

const balance = async (includeDrafts, contact = CONTACT) => (await db.query(
  `select * from public.finora_counterparty_balance($1,$2,$3,$4)`,
  [OWNER, CO, contact, includeDrafts])).rows[0];

// سطرهای سند با ابعادشان — برای اثبات «بُعد فقط روی یک سطر».
async function voucherLines(voucherId) {
  return (await db.query(
    `select l.id, l.data->>'accountId' acct, a.data->>'code' code,
            coalesce(nullif(l.data->>'debit','')::numeric,0) debit,
            coalesce(nullif(l.data->>'credit','')::numeric,0) credit,
            (select count(*)::int from public.records d
              where d.collection='journalLineDimensions' and d.data->>'journalLineId'=l.id) dims
       from public.records l
       left join public.records a on a.owner_id=l.owner_id and a.collection='accounts'
        and a.id = l.data->>'accountId'
      where l.collection='journalLines' and l.data->>'voucherId'=$1
      order by coalesce(nullif(l.data->>'lineNo','')::int,0), l.id`, [voucherId])).rows;
}

async function main() {
  // ================= ۱) چک دریافتنی =================
  await boot();
  await seedCheque({id: 'CHQ-REC', direction: 'received'});

  const reg = await attempt(() => db.query(
    `select public.finora_cheque_register_draft('CHQ-REC','1405/09/01') r`));
  check('ZS-01', 'ثبت چک دریافتنی سند موقت می‌سازد',
    reg.ok && reg.value.rows[0].r.status === 'draft', reg.ok ? '' : reg.error);

  const vId = reg.ok ? reg.value.rows[0].r.voucherId : null;
  const lines = vId ? await voucherLines(vId) : [];
  const dimLines = lines.filter((l) => Number(l.dims) > 0);
  const ctrlRec = lines.find((l) => l.code === '1102');   // کنترل دریافتنی
  const notesRec = lines.find((l) => l.code === '1114');  // اسناد دریافتنی

  check('ZS-02', 'سند ثبت چک دقیقاً دو سطر دارد',
    lines.length === 2, `سطرها=${lines.length}`);
  check('ZS-03', 'بُعد COUNTERPARTY روی **یک** سطر است، نه هر دو',
    dimLines.length === 1, `سطرهای بُعددار=${dimLines.length}`);
  check('ZS-04', 'بُعد روی سطر کنترل دریافتنی نشسته، نه روی اسناد دریافتنی',
    dimLines.length === 1 && dimLines[0].code === '1102'
    && Number(notesRec?.dims || 0) === 0,
    `بُعددار=${dimLines.map((l) => l.code).join(',')} اسناد دریافتنی dims=${notesRec?.dims}`);
  check('ZS-05', 'سطر کنترل دریافتنی بستانکار است (چک دریافتنی)',
    ctrlRec && Number(ctrlRec.credit) === AMOUNT,
    `credit=${ctrlRec?.credit}`);

  const inc = await balance(true);
  check('ZS-06', 'ماندهٔ طرف‌حساب با include_drafts **غیرصفر** و برابر مبلغ چک است',
    Number(inc.balance) !== 0 && Math.abs(Number(inc.balance)) === AMOUNT,
    `balance=${inc.balance} (انتظار ±${AMOUNT}؛ صفر یعنی بُعد روی هیچ سطری نیست، دو برابر یعنی روی هر دو سطر)`);

  // علامت درست: بستانکار کنترل دریافتنی ⇒ ماندهٔ بستانکار ⇒ منفی در قرارداد
  // (debit − credit). «درست» یعنی دقیقاً −مبلغ، نه +مبلغ.
  check('ZS-07', 'علامت مانده درست است: چک دریافتنی ماندهٔ بستانکار می‌دهد',
    Number(inc.balance) === -AMOUNT,
    `balance=${inc.balance}؛ اگر +${AMOUNT} بود، جهت کنترل برعکس شده است`);

  check('ZS-08', 'در حالت **فقط قطعی** تا قطعی‌سازی مانده صفر است (سند موقت شمرده نمی‌شود)',
    Number((await balance(false)).balance) === 0,
    `final-only=${(await balance(false)).balance}`);

  // جمع‌صفر واقعی: جمع بدهکار = جمع بستانکار در کل سند، و در سطرهای بُعددار هم.
  const totalDr = lines.reduce((s, l) => s + Number(l.debit), 0);
  const totalCr = lines.reduce((s, l) => s + Number(l.credit), 0);
  check('ZS-09', 'جمع سند صفر است (بدهکار = بستانکار)',
    totalDr === totalCr && totalDr === AMOUNT, `Dr=${totalDr} Cr=${totalCr}`);

  const dimDr = dimLines.reduce((s, l) => s + Number(l.debit), 0);
  const dimCr = dimLines.reduce((s, l) => s + Number(l.credit), 0);
  check('ZS-10', 'سطرهای بُعددار هیچ‌کدام صفر-جمعِ ساختگی ندارند: فقط یک سطر و یک سمت',
    dimLines.length === 1 && (dimDr === 0) !== (dimCr === 0),
    `سطر بُعددار Dr=${dimDr} Cr=${dimCr}`);

  // ================= ۱.۵) سنجهٔ منفی: سندی که هیچ سمت کنترل ندارد =================
  // اگر نگاشت نقش‌ها عوض شود و هیچ سطری به حساب کنترل طرف‌حساب نخورد، ثبت چک
  // باید صریح شکست بخورد — نه اینکه سند «موفق» بی‌بُعد بسازد و دفتر طرف‌حساب
  // بی‌صدا خالی بمانَد.
  await db.exec(`
    create or replace function public.finora_test_try_register(p_id text)
    returns text language plpgsql security invoker as $$
    begin perform public.finora_cheque_register_draft(p_id, '1405/09/01'); return 'ok';
    exception when others then return SQLERRM; end $$;
  `);
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1,$2,'cheques','CHQ-BADDIR','{"id":"CHQ-BADDIR","companyId":"CO-A","fiscalYearId":"FY1","direction":"sideways","contactId":"DV-CUST-1","amount":100,"status":"registered"}'::jsonb)`,
    [OWNER, ORG]);
  await db.exec('set session_replication_role = origin;');
  const badDir = (await db.query(`select public.finora_test_try_register('CHQ-BADDIR') e`)).rows[0].e;
  check('ZS-11b', 'جهت ناشناخته صریح رد می‌شود (بی‌سند و بی‌بُعد نمی‌ماند)',
    /FINORA_CHEQUE_DIRECTION_INVALID/.test(badDir), badDir);

  // نقش‌ها درست‌اند ولی سمت طرف‌حساب محاسبه نمی‌شود ⇒ کد اختصاصی.
  const sideNull = (await db.query(
    `select public.finora_cheque_counterparty_side('received','receivable','payable') s`)).rows[0].s;
  check('ZS-11c', 'ثبت چک دریافتنی سمت طرف‌حساب دارد؛ نگاشت ناقص سمت نمی‌دهد',
    sideNull === null, `side=${sideNull}`);
  const missingSide = (await db.query(
    `select public.finora_cheque_counterparty_side('received','counterpartyReceivable','receivable') s`)).rows[0].s;
  check('ZS-11d', 'قاعدهٔ سمت بر اساس نقش حساب است، نه جهت چک (جهت درست + نقش جابه‌جا)',
    missingSide === 'debit' || missingSide === null,
    `side=${missingSide}`);

  // نگاشت تنظیمات: اگر شرکت نقش طرف‌حساب را به همان حساب اسناد دریافتنی
  // نگاشت کند، سند ساخته می‌شود ولی بُعد روی همان سطر می‌نشیند — و باز هم یک
  // سطر، نه دو. سنجه دقیقاً همین را می‌خواهد: نگاشت داده است، قاعدهٔ «یک سطر»
  // قاعدهٔ کد.
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
                  values($1,$2,'settings','settings',$3::jsonb)`, [OWNER, ORG, JSON.stringify({
    id: 'settings', ownerUserId: OWNER,
    chequeAccounts: {receivable: '1114', counterpartyReceivable: '1114'},
  })]);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
                  values($1,$2,'cheques','CHQ-MAPPED','{"id":"CHQ-MAPPED","companyId":"CO-A","direction":"received","contactId":"DV-CUST-1","amount":100,"status":"registered"}'::jsonb)`,
    [OWNER, ORG]);
  await db.exec('set session_replication_role = origin;');

  const mapped = (await db.query(`select public.finora_test_try_register('CHQ-MAPPED') e`)).rows[0].e;
  const mappedV = mapped === 'ok'
    ? (await db.query(`select data->>'id' v from public.records where collection='journalVouchers'
                        and data->>'sourceId'='CHQ-MAPPED:registration'`)).rows[0]?.v
    : null;
  const mappedLines = mappedV ? await voucherLines(mappedV) : [];
  check('ZS-11e', 'حتی وقتی شرکت نقش طرف‌حساب را به همان حساب نگاشت کرده، بُعد یک سطر است نه دو',
    mapped === 'ok' && mappedLines.filter((l) => Number(l.dims) > 0).length === 1,
    `${mapped} | سطرهای بُعددار=${mappedLines.filter((l) => Number(l.dims) > 0).length}`);

  // شمارش سطر بُعد: عدد واقعی، نه ثابت.
  check('ZS-11f', 'خروجی ثبت، تعداد واقعی سطرهای بُعددار را می‌دهد (۱)',
    reg.ok && reg.value.rows[0].r.counterpartyDimensionLines === 1,
    reg.ok ? String(reg.value.rows[0].r.counterpartyDimensionLines) : reg.error);

  // حالتی که عدد ثابت ۱ آن را پنهان می‌کرد: سمت درست است ولی نوع/مقدار بُعد
  // در پایگاه نیست، پس ابعادی نوشته نمی‌شود. خروجی باید ۰ بگوید.
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
                  values($1,$2,'cheques','CHQ-NODIM','{"id":"CHQ-NODIM","companyId":"CO-A","direction":"received","contactId":"GHOST-CONTACT","amount":50,"status":"registered"}'::jsonb)`,
    [OWNER, ORG]);
  await db.exec('set session_replication_role = origin;');
  await db.exec(`
    create or replace function public.finora_test_try_register_nodim(p_id text)
    returns text language plpgsql security invoker as $$
    begin perform public.finora_cheque_register_draft(p_id, '1405/09/01'); return 'ok';
    exception when others then return SQLERRM; end $$;
  `);
  const noDim = (await db.query(`select public.finora_test_try_register_nodim('CHQ-NODIM') e`)).rows[0].e;
  check('ZS-11g', 'طرف‌حساب بی‌بُعد رد می‌شود، نه اینکه سند بی‌بُعد بسازد',
    /FINORA_CHEQUE_CONTACT_DIMENSION_MISSING/.test(noDim), noDim);

  // و تابع شمارش خودش درست جواب می‌دهد (منبع حقیقت گزارش).
  const counts = (await db.query(
    `select public.finora_cheque_dimension_line_count('credit','[{"a":1}]'::jsonb) c1,
            public.finora_cheque_dimension_line_count('credit','[]'::jsonb) c2,
            public.finora_cheque_dimension_line_count(null,'[{"a":1}]'::jsonb) c3`)).rows[0];
  check('ZS-11h', 'شمارش سطر بُعد: ۱ با بُعد، ۰ بی‌بُعد، ۰ بی‌سمت',
    Number(counts.c1) === 1 && Number(counts.c2) === 0 && Number(counts.c3) === 0,
    `${counts.c1}/${counts.c2}/${counts.c3}`);

  // ================= ۱.۹) ظهرنویسی: هیچ طرف‌حسابی لمس نمی‌شود =================
  // قاعدهٔ ledger برای registered→endorsed (چک دریافتنی): بدهکار «اسناد
  // پرداختنی» (۲۱۱۱)، بستانکار «اسناد دریافتنی» (۱۱۱۴). هیچ‌کدام کنترل
  // طرف‌حساب نیستند، پس بُعدی نوشته نمی‌شود.
  //
  // پیامد حسابداری: تأمین‌کننده‌ای که چک به او ظهرنویسی شده در دفتر
  // طرف‌حساب **دیده نمی‌شود** — بدهی به او در جای دیگری ثبت نمی‌شود. این را
  // عمداً تغییر ندادم؛ تصمیم حسابداری است، نه اصلاح کد.
  const endorsedSide = (await db.query(
    `select public.finora_cheque_counterparty_side('received','payable','receivable') s`)).rows[0].s;
  check('ZS-11i', 'ظهرنویسی امروز هیچ سطر طرف‌حساب ندارد (طرف‌حساب تأمین‌کننده ثبت نمی‌شود)',
    endorsedSide === null, `side=${endorsedSide}`);

  // ================= ۲) قطعی‌سازی: ماندهٔ رسمی تازه حرکت می‌کند =================
  // سند را واقعاً قطعی می‌کنیم تا ثابت شود «صفر» به‌خاطر سند موقت بود، نه
  // به‌خاطر اینکه بُعد کار نمی‌کند.
  await db.query(`update public.records
                     set data = data || '{"status":"posted"}'::jsonb
                   where collection='journalVouchers' and id=$1`, [vId]);

  const fin = await balance(false);
  check('ZS-11', 'پس از قطعی‌سازی، ماندهٔ فقط‌قطعی همان مبلغ با همان علامت است',
    Number(fin.balance) === -AMOUNT, `final-only=${fin.balance}`);
  check('ZS-12', 'شمارش سطر بُعددار در مانده ۱ است، نه ۲ (مبلغ دو بار شمرده نمی‌شود)',
    Number(fin.line_count) === 1, `line_count=${fin.line_count}`);

  // ================= ۳) چک پرداختنی =================
  await boot();
  await seedCheque({id: 'CHQ-PAY', direction: 'paid'});
  const regPay = await attempt(() => db.query(
    `select public.finora_cheque_register_draft('CHQ-PAY','1405/09/01') r`));
  const payV = regPay.ok ? regPay.value.rows[0].r.voucherId : null;
  const payLines = payV ? await voucherLines(payV) : [];
  const payDim = payLines.filter((l) => Number(l.dims) > 0);
  const ctrlPay = payLines.find((l) => l.code === '2101');
  const notesPay = payLines.find((l) => l.code === '2111');

  check('ZS-13', 'چک پرداختنی: بُعد فقط روی سطر کنترل پرداختنی',
    payDim.length === 1 && payDim[0].code === '2101'
    && Number(notesPay?.dims || 0) === 0,
    `بُعددار=${payDim.map((l) => l.code).join(',')}`);
  check('ZS-14', 'سطر کنترل پرداختنی بدهکار است (چک پرداختنی)',
    ctrlPay && Number(ctrlPay.debit) === AMOUNT, `debit=${ctrlPay?.debit}`);

  const payBal = await balance(true);
  check('ZS-15', 'ماندهٔ طرف‌حساب چک پرداختنی غیرصفر و **مثبت** است (بدهکار)',
    Number(payBal.balance) === AMOUNT, `balance=${payBal.balance}`);

  // ================= ۴) انتقال چک: وصول نقدی بُعد نمی‌گیرد =================
  await boot();
  await seedCheque({id: 'CHQ-MOVE', direction: 'received'});
  await db.query(`select public.finora_cheque_register_draft('CHQ-MOVE','1405/09/01')`);

  // registered → cleared (دریافتنی): بانک بدهکار / اسناد دریافتنی بستانکار.
  // این انتقال طرف‌حساب را لمس نمی‌کند، پس سندش بی‌بُعد است و مانده تکان
  // نمی‌خورد.
  const cleared = await attempt(() => db.query(
    `select public.finora_cheque_post_effect('CHQ-MOVE','registered','cleared','1405/09/05') r`));
  check('ZS-16', 'اثر دفتری وصول چک ساخته می‌شود',
    cleared.ok && cleared.value.rows[0].r.ok === true, cleared.ok ? '' : cleared.error);

  const clearedV = cleared.ok ? cleared.value.rows[0].r.voucherId : null;
  const clearedLines = clearedV ? await voucherLines(clearedV) : [];
  check('ZS-17', 'انتقال نقدیِ چک هیچ سطری بُعد طرف‌حساب نمی‌گیرد (طرف‌حساب عوض نمی‌شود)',
    clearedLines.length === 2 && clearedLines.every((l) => Number(l.dims) === 0),
    `سطرهای بُعددار=${clearedLines.filter((l) => Number(l.dims) > 0).length}`);
  check('ZS-18', 'خروجی صریح می‌گوید سمت طرف‌حساب ندارد',
    cleared.ok && cleared.value.rows[0].r.counterpartySide === null
    && cleared.value.rows[0].r.counterpartyDimensionLines === 0,
    cleared.ok ? JSON.stringify({side: cleared.value.rows[0].r.counterpartySide}) : cleared.error);

  const afterClear = await balance(true);
  check('ZS-19', 'مانده پس از وصول همان یک مبلغ اولیه است، نه دو برابر',
    Number(afterClear.balance) === -AMOUNT, `balance=${afterClear.balance}`);

  // ================= ۵) جمع‌صفر در سطح سندِ ثبت =================
  // قاعدهٔ کنترل: جمع بُعدهای نوشته‌شده در یک سند باید همان اثر طرف‌حسابِ آن
  // سند باشد — نه دو برابر. اینجا سند ثبت چک دقیقاً یک سطر بُعددار دارد، پس
  // اثر ابعاد = −مبلغ، و همان عدد چیزی است که دفتر طرف‌حساب گزارش می‌کند.
  //
  // ⚠️ نکته‌ای که هنگام نوشتن همین آزمون پیدا شد و عمداً «تست» نشده، چون یک
  // تصمیم محصول است نه رفتار: در نگاشت چارت، نقش «bank» و نقش
  // «counterpartyReceivable» هر دو به کد 1102 نگاشت می‌شوند. نتیجه اینکه
  // وصول چک، کنترل دریافتنی را به صفر می‌برد ولی دفتر طرف‌حساب را نه. یعنی
  // «جمع ماندهٔ طرف‌حساب‌ها = ماندهٔ حساب کنترل» با این چارت برقرار نیست.
  // این را تغییر ندادم چون نگاشت حساب‌ها دادهٔ هر شرکت است؛ در گزارش به مالک
  // اعلام شده.
  const regVoucherNet = (await db.query(
    `select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)
                        - coalesce(nullif(l.data->>'credit','')::numeric,0)),0) b
       from public.records l
      where l.collection='journalLines'
        and l.data->>'voucherId' in (
          select v.id from public.records v
           where v.collection='journalVouchers' and v.data->>'sourceType'='cheque_event'
             and v.data->>'sourceId' = 'CHQ-MOVE:registration')
        and exists (select 1 from public.records d
                     where d.collection='journalLineDimensions'
                       and d.data->>'journalLineId' = l.id)`)).rows[0].b;

  check('ZS-20', 'اثر ابعاد در سند ثبت چک برابر مبلغ چک است، نه دو برابر',
    Number(regVoucherNet) === -AMOUNT,
    `اثر ابعاد=${regVoucherNet} (دو برابر یعنی بُعد روی هر دو سطر نوشته شده)`);

  // و این اثر با ماندهٔ دفتر طرف‌حساب می‌خواند — همان عدد، از دو مسیر.
  check('ZS-21', 'ماندهٔ دفتر طرف‌حساب با جمع اثر ابعاد همان سند می‌خواند',
    Number(regVoucherNet) === Number(afterClear.balance),
    `ابعاد=${regVoucherNet} مانده=${afterClear.balance}`);
}

await main();
