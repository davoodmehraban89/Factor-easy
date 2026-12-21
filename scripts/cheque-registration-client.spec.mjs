// ============================================================================
// فاز ۳ (ادامه) — قرارداد کلاینت: ثبت چک سند موقت می‌سازد، دفتر طرف‌حساب
// از بُعد حساب می‌شود، و «شامل موقت / فقط قطعی» دو عدد جدا می‌دهد.
//
// این آزمون در سندباکس بدون مرورگر اجرا می‌شود (Playwright اینجا کتابخانهٔ
// سیستم ندارد) و منطق را روی datastore واقعی مرور می‌کند، نه روی mock.
// ============================================================================
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 220) : ''}`);
};

const SRC = (f) => readFileSync(new URL('../js/' + f, import.meta.url), 'utf8');

const U = 'u-1', CO = 'CO-1', FY = 'FY-1';

function makeSandbox() {
  const store = {
    contacts: [{id: 'CT1', ownerUserId: U, name: 'طرف حساب آزمون', companyId: CO}],
    companies: [{id: CO, ownerUserId: U, name: 'شرکت', entityType: 'legal'}],
    fiscalYears: [{id: FY, ownerUserId: U, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'}],
    accounts: [
      {id: 'A-NR', ownerUserId: U, companyId: CO, code: '1114', title: 'اسناد دریافتنی', active: true, postingAllowed: true, systemRole: ''},
      {id: 'A-NP', ownerUserId: U, companyId: CO, code: '2111', title: 'اسناد پرداختنی', active: true, postingAllowed: true, systemRole: ''},
      {id: 'A-RC', ownerUserId: U, companyId: CO, code: '1102', title: 'حساب‌های دریافتنی', active: true, postingAllowed: true, systemRole: 'receivable_control'},
      {id: 'A-PC', ownerUserId: U, companyId: CO, code: '2101', title: 'حساب‌های پرداختنی', active: true, postingAllowed: true, systemRole: 'payable_control'},
      {id: 'A-CASH', ownerUserId: U, companyId: CO, code: '1101', title: 'صندوق و بانک', active: true, postingAllowed: true, systemRole: 'cash_default'},
    ],
    dimensionTypes: [{id: 'DT-CP', ownerUserId: U, companyId: CO, code: 'COUNTERPARTY', title: 'طرف حساب', sourceEntity: 'contact', maxDepth: 1, active: true}],
    dimensionValues: [{id: 'CT1', ownerUserId: U, companyId: CO, dimensionTypeId: 'DT-CP', title: 'طرف حساب آزمون', depth: 1, active: true}],
    journalVouchers: [], journalLines: [], journalLineDimensions: [], accountDimensionRules: [],
    cheques: [], payments: [], invoices: [], purchases: [], expenses: [],
    voucherNumberPreview: [], voucherFinalPreview: [],
    settings: {default_company_id: CO, default_currency: 'IRR'},
  };
  const saved = {n: 0};
  // سرورِ آزمون جدا از datastore مرورگر: RPC روی این مخزن دوردست می‌نویسد
  // و فقط pullAll اجازه دارد snapshot را به کلاینت برگرداند.
  const remote = {vouchers: [], lines: [], dimensions: [], rules: []};
  let remoteSequence = 0;
  const sandbox = {
    console: {log() {}, warn() {}, error() {}},
    datastore: store,
    currentUser: {id: U, username: 'u'},
    requireWrite: () => true,
    saveDatastore: () => { saved.n++; },
    runSync: async () => true,
    FinoraPostingEngine: {
      registerChequeDraft: async (chequeId) => {
        const cheque = store.cheques.find(x => x.id === chequeId);
        if (!cheque) throw new Error('cheque missing');
        const prior = remote.vouchers.find(v => v.sourceType === 'cheque_event'
          && v.sourceId === chequeId + ':registration');
        if (prior) return {voucherId: prior.id, idempotent: true};
        const incoming = ['inbound','received'].includes(cheque.direction);
        const note = store.accounts.find(a => a.code === (incoming ? '1114' : '2111'));
        const control = store.accounts.find(a => a.code === (incoming ? '1102' : '2101'));
        if (!note || !control) throw new Error('حساب اسناد دریافتنی/پرداختنی تعریف نشده است.');
        const id = 'REMOTE-V-' + (++remoteSequence);
        const amount = Number(cheque.amount);
        const voucher = {id, ownerUserId: U, companyId: CO, fiscalYearId: FY,
          status: 'draft', sourceType: 'cheque_event', sourceId: chequeId + ':registration',
          date: cheque.date, issueDate: cheque.date, totalDebit: amount, totalCredit: amount};
        const noteLine = {ownerUserId: U, companyId: CO, id: id + '-L1', voucherId: id, accountId: note.id,
          debit: incoming ? amount : 0, credit: incoming ? 0 : amount};
        const controlLine = {ownerUserId: U, companyId: CO, id: id + '-L2', voucherId: id, accountId: control.id,
          debit: incoming ? 0 : amount, credit: incoming ? amount : 0};
        remote.vouchers.push(voucher);
        remote.lines.push(noteLine, controlLine);
        if (cheque.contactId) {
          const type = store.dimensionTypes.find(t => t.code === 'COUNTERPARTY');
          if (type) {
            remote.dimensions.push({ownerUserId: U, companyId: CO, id: id + '-D1', voucherId: id,
              journalLineId: controlLine.id, dimensionTypeId: type.id,
              dimensionValueId: cheque.contactId});
            remote.rules.push({ownerUserId: U, companyId: CO, id: id + '-R1', accountId: control.id,
              dimensionTypeId: type.id});
          }
        }
        remote.cheques = remote.cheques || {};
        remote.cheques[chequeId] = {...cheque, journalVoucherId: id, accountingStatus: 'draft'};
        return {voucherId: id, idempotent: false};
      },
    },
    pullAll: async () => {
      store.journalVouchers = remote.vouchers.map(v => ({...v}));
      store.journalLines = remote.lines.map(v => ({...v}));
      store.journalLineDimensions = remote.dimensions.map(v => ({...v}));
      store.accountDimensionRules = remote.rules.map(v => ({...v}));
      store.cheques = store.cheques.map(q => remote.cheques?.[q.id] ? {...q, ...remote.cheques[q.id]} : q);
    },
    getMyCompanies: () => store.companies,
    getMyFiscalYears: () => store.fiscalYears,
    getMyAccounts: () => store.accounts,
    getMyContacts: () => store.contacts,
    getMyDimensionTypes: () => store.dimensionTypes,
    getMyDimensionValues: () => store.dimensionValues,
    getMyJournalVouchers: () => store.journalVouchers,
    getMyJournalLines: () => store.journalLines,
    getMyJournalLineDimensions: () => store.journalLineDimensions,
    getMyCheques: () => store.cheques,
    getMyInvoices: () => store.invoices,
    getMyPurchases: () => store.purchases,
    getMyPayments: () => store.payments,
    getMyExpenses: () => store.expenses,
    getMySettings: () => store.settings,
    getMyAccountDimensionRules: () => store.accountDimensionRules,
    getMyGlobalProjects: () => [], getMyBranches: () => [],
    getMyCostCenters: () => [], getMyContracts: () => [],
    afCompanyId: () => CO,
    afId: (p) => p + '_' + Math.random().toString(36).slice(2, 10),
    afAccountTypeForCode: () => 'asset',
    afDefaultSystemRole: () => '',
    afCreateDimension: () => ({}), afEnsureFloatingSlotCompatibility: () => false,
    afEnsureAccountingP0Compatibility: () => false, afApplyTemplate: () => false,
    // همان قرارداد accounting-foundation: مقدار بُعد از منبع موجودیت حل می‌شود.
    afResolvedValues: (t) => {
      if (t.sourceEntity === 'contact') return store.contacts.map(x => ({id: x.id, title: x.name, depth: 1, postable: true}));
      return store.dimensionValues.filter(v => v.dimensionTypeId === t.id)
        .map(v => ({...v, postable: true}));
    },
    afDimensionValuePostable: () => true,
    getJalaliNumeric: () => '1405/03/01',
    // توابع کمکی عمومی که موتور سند به آن‌ها تکیه دارد (در مرورگر global هستند).
    toEnDigits: (v) => String(v ?? '').replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
      .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)),
    toFaDigits: (v) => String(v ?? ''), num: (v) => Number(v) || 0,
    parseFormattedNumber: (v) => Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0,
    today: () => '1405/03/01',
    fmt: (n) => String(n), esc: (s) => String(s ?? ''),
    alert: (m) => { sandbox.__alerts = (sandbox.__alerts || []).concat(String(m)); },
    // UI shell helper — در مرورگر واقعی وجود دارد؛ در آزمون no-op است.
    refreshAllSurfaces: () => {},
    navigateShell: () => {}, switchView: () => {}, render: () => {},
    document: {
      querySelector: () => null, getElementById: () => null,
      addEventListener() {}, removeEventListener() {},
      createElement: () => ({style: {}, setAttribute() {}, appendChild() {},
        classList: {add() {}, remove() {}}, innerHTML: ''}),
      body: {appendChild() {}},
    },
    addEventListener() {}, setTimeout, clearTimeout,
    window: null,
    __saved: saved,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of ['journal-engine.js', 'drilldown.js', 'journal-ui.js']) {
    vm.runInContext(SRC(f), sandbox, {filename: f});
  }
  return sandbox;
}

// ---------- ۱) ثبت چک دریافنی ----------
const s1 = makeSandbox();
const chqIn = {id: 'CHQ-IN', ownerUserId: U, companyId: CO, direction: 'inbound', contactId: 'CT1',
  contactName: 'طرف حساب آزمون', amount: 1500000, sayad_id: 'SAYAD-IN', bank: 'B', due_date: '1405/02/01',
  date: '1405/02/01', status: 'registered'};
s1.datastore.cheques.push(chqIn);
let vIn = null, inErr = '';
try { vIn = await s1.jeRegisterChequeDraft(chqIn); } catch (e) { inErr = String(e.message || e); }
check('CL-REG-01', 'ثبت چک دریافتی سند می‌سازد و سند موقت است',
  !!vIn && vIn.status === 'draft' && vIn.sourceType === 'cheque_event'
  && vIn.sourceId === 'CHQ-IN:registration',
  inErr || `status=${vIn?.status} sourceId=${vIn?.sourceId}`);

const linesIn = s1.datastore.journalLines.filter(l => l.voucherId === vIn?.id);
const dr = linesIn.find(l => l.accountId === 'A-NR'), cr = linesIn.find(l => l.accountId === 'A-RC');
check('CL-REG-02', 'دریافتنی: اسناد دریافتنی بدهکار و کنترل دریافتنی بستانکار است',
  Number(dr?.debit) === 1500000 && Number(cr?.credit) === 1500000,
  `1114 debit=${dr?.debit} 1102 credit=${cr?.credit}`);

const dimsIn = s1.datastore.journalLineDimensions.filter(d => d.voucherId === vIn?.id);
const notesLineIn = s1.datastore.journalLines.find(l => l.voucherId === vIn?.id && l.accountId === 'A-NR');
const controlLineIn = s1.datastore.journalLines.find(l => l.voucherId === vIn?.id && l.accountId === 'A-RC');
const dimsOn = (lineId) => dimsIn.filter(d => d.journalLineId === lineId);
check('CL-REG-03', 'بُعد طرف‌حساب فقط روی سطر کنترل است، نه روی سطر اسناد دریافتنی',
  dimsIn.length === 1 && dimsOn(controlLineIn?.id).length === 1 && dimsOn(notesLineIn?.id).length === 0
  && dimsIn[0].dimensionValueId === 'CT1',
  `dims=${dimsIn.length} روی اسناد=${dimsOn(notesLineIn?.id).length}`);
const chequeDimensionRules = s1.datastore.accountDimensionRules.filter(r => r.dimensionTypeId === 'DT-CP');
check('CL-REG-03a', 'قاعدهٔ بُعد هم فقط برای حساب کنترل ساخته می‌شود',
  chequeDimensionRules.length === 1 && chequeDimensionRules[0].accountId === 'A-RC',
  JSON.stringify(chequeDimensionRules.map(r => r.accountId)));

// ---------- ۲) idempotency ----------
const again = await s1.jeRegisterChequeDraft(chqIn);
check('CL-REG-04', 'ثبت دوبارهٔ همان چک سند دوم نمی‌سازد (idempotent)',
  again.id === vIn.id && s1.datastore.journalVouchers.length === 1,
  `vouchers=${s1.datastore.journalVouchers.length}`);

// ---------- ۳) ثبت چک پرداختی جهت معکوس ----------
const chqOut = {...chqIn, id: 'CHQ-OUT', direction: 'outbound', amount: 900000, sayad_id: 'SAYAD-OUT'};
s1.datastore.cheques.push(chqOut);
const vOut = await s1.jeRegisterChequeDraft(chqOut);
const linesOut = s1.datastore.journalLines.filter(l => l.voucherId === vOut.id);
const dr2 = linesOut.find(l => l.accountId === 'A-PC'), cr2 = linesOut.find(l => l.accountId === 'A-NP');
check('CL-REG-05', 'پرداختنی: کنترل پرداختنی بدهکار و اسناد پرداختنی بستانکار است',
  Number(dr2?.debit) === 900000 && Number(cr2?.credit) === 900000,
  `2101 debit=${dr2?.debit} 2111 credit=${cr2?.credit}`);

// ---------- ۴) دفتر طرف‌حساب: شامل موقت / فقط قطعی / اختلاف ----------
const ledgerRowsForContact = s1.FinoraCounterpartyLedger.lines('CT1', CO);
const ledgerType=s1.datastore.dimensionTypes.find(t=>t.code==='COUNTERPARTY');
const ledgerDims=s1.datastore.journalLineDimensions.filter(d=>d.dimensionTypeId===ledgerType?.id
  &&d.dimensionValueId==='CT1'&&(!d.companyId||d.companyId===CO));
const ledgerVoucherIds=new Set(s1.datastore.journalVouchers.filter(v=>v.companyId===CO).map(v=>v.id));
const ledgerLineMatches=s1.datastore.journalLines.filter(l=>ledgerDims.some(d=>d.journalLineId===l.id)
  &&ledgerVoucherIds.has(l.voucherId)&&(!l.companyId||l.companyId===CO));
console.log('CHEQUE_LEDGER_FIXTURE '+JSON.stringify({
  company:CO,companyRows:s1.datastore.companies.map(x=>x.id),type:ledgerType,
  values:s1.datastore.dimensionValues,contacts:s1.datastore.contacts,
  vouchers:s1.datastore.journalVouchers.map(v=>({id:v.id,companyId:v.companyId,status:v.status})),
  lines:s1.datastore.journalLines.map(v=>({id:v.id,voucherId:v.voucherId,companyId:v.companyId})),
  dimensions:s1.datastore.journalLineDimensions,matchingDims:ledgerDims.length,
  matchingVouchers:ledgerVoucherIds.size,matchingLines:ledgerLineMatches.length,
  ledgerRows:ledgerRowsForContact.length
}));
const withDrafts = s1.FinoraCounterpartyLedger.summary('CT1', true, CO);
const finalOnly = s1.FinoraCounterpartyLedger.summary('CT1', false, CO);
check('CL-LED-01', 'ماندهٔ «شامل موقت» غیرصفر است: ثبت چک در دفتر طرف‌حساب اثر دارد',
  withDrafts.lineCount === 2 && withDrafts.totalDebit !== withDrafts.totalCredit
  && withDrafts.balance === -600000,
  `lines=${withDrafts.lineCount} debit=${withDrafts.totalDebit} credit=${withDrafts.totalCredit} balance=${withDrafts.balance}`);
check('CL-LED-02', 'ماندهٔ «فقط قطعی» تا قطعی‌سازی صفر است',
  finalOnly.lineCount === 0 && finalOnly.balance === 0,
  `lines=${finalOnly.lineCount} balance=${finalOnly.balance}`);
check('CL-LED-03', 'اختلاف دو مانده اثر اسناد موقت است و صفر نیست',
  withDrafts.balance !== 0 && finalOnly.balance === 0
  && withDrafts.balance - finalOnly.balance === withDrafts.balance,
  `withDrafts=${withDrafts.balance} final=${finalOnly.balance}`);

// ---------- ۵) پس از قطعی‌سازی، «فقط قطعی» حرکت می‌کند ----------
s1.datastore.journalVouchers.forEach(v => { v.status = 'posted'; });
const finalAfter = s1.FinoraCounterpartyLedger.summary('CT1', false, CO);
const withAfter = s1.FinoraCounterpartyLedger.summary('CT1', true, CO);
check('CL-LED-04', 'پس از قطعی‌سازی، ماندهٔ فقط‌قطعی همان ماندهٔ قبلیِ شامل‌موقت است',
  finalAfter.lineCount === 2 && finalAfter.balance === withDrafts.balance
  && finalAfter.balance !== 0,
  `final lines=${finalAfter.lineCount} balance=${finalAfter.balance}`);

// ---------- ۵-الف) بدهی ۵۰۰ و چک پرداختنی ۱۰۰ از فرم تا گزارش ----------
const biz500Sandbox = makeSandbox();
const biz500Cheque = {...chqIn, id:'CHQ-PAY-100', direction:'outbound', amount:100, sayad_id:'SAYAD-PAY-100'};
biz500Sandbox.datastore.cheques.push(biz500Cheque);
const biz500Voucher = await biz500Sandbox.jeRegisterChequeDraft(biz500Cheque);
const biz500Retry = await biz500Sandbox.jeRegisterChequeDraft(biz500Cheque);
check('CL-BIZ-01', 'فرم چک پرداختنی ۱۰۰ را به یک سند موقت پیوند می‌دهد و retry سند دوم نمی‌سازد',
  !!biz500Voucher && biz500Voucher.status==='draft' && biz500Voucher.sourceType==='cheque_event'
    && biz500Retry.id===biz500Voucher.id && biz500Sandbox.datastore.journalVouchers.length===1,
  `voucherCount=${biz500Sandbox.datastore.journalVouchers.length} status=${biz500Voucher?.status}`);

// یک بدهی قطعی ۵۰۰ به همان شخص: بستانکار کنترل پرداختنی با بُعد طرف‌حساب.
biz500Sandbox.datastore.journalVouchers.push({
  id:'DEBT-500',ownerUserId:U,companyId:CO,status:'posted',sourceType:'manual',
  date:'1405/01/01',totalDebit:500,totalCredit:500,description:'Posted payable debt 500'
});
biz500Sandbox.datastore.journalLines.push(
  {id:'DEBT-500-DR',ownerUserId:U,companyId:CO,voucherId:'DEBT-500',accountId:'A-NP',debit:500,credit:0},
  {id:'DEBT-500-CR',ownerUserId:U,companyId:CO,voucherId:'DEBT-500',accountId:'A-PC',debit:0,credit:500}
);
biz500Sandbox.datastore.journalLineDimensions.push({
  id:'DEBT-500-DIM',ownerUserId:U,companyId:CO,voucherId:'DEBT-500',
  journalLineId:'DEBT-500-CR',dimensionTypeId:'DT-CP',dimensionValueId:'CT1'
});
const biz500WithDraft=biz500Sandbox.FinoraCounterpartyLedger.summary('CT1',true,CO);
const biz500FinalOnly=biz500Sandbox.FinoraCounterpartyLedger.summary('CT1',false,CO);
check('CL-BIZ-02', 'پیش از قطعی‌سازی: بدهی قطعی ۵۰۰ منهای چک موقت ۱۰۰ برابر ۴۰۰ است',
  biz500WithDraft.lineCount===2 && biz500WithDraft.totalDebit===100
    && biz500WithDraft.totalCredit===500 && biz500WithDraft.balance===-400,
  JSON.stringify(biz500WithDraft));
check('CL-BIZ-03', 'پیش از قطعی‌سازی: گزارش فقط قطعی همچنان بدهی ۵۰۰ را نشان می‌دهد',
  biz500FinalOnly.lineCount===1 && biz500FinalOnly.totalDebit===0
    && biz500FinalOnly.totalCredit===500 && biz500FinalOnly.balance===-500,
  JSON.stringify(biz500FinalOnly));

biz500Sandbox.datastore.journalVouchers.find(v=>v.id===biz500Voucher.id).status='posted';
const biz500AfterDrafts=biz500Sandbox.FinoraCounterpartyLedger.summary('CT1',true,CO);
const biz500AfterFinal=biz500Sandbox.FinoraCounterpartyLedger.summary('CT1',false,CO);
const biz500Contact=biz500Sandbox.datastore.contacts.find(c=>c.id==='CT1');
const biz500Dimension=biz500Sandbox.datastore.dimensionValues.find(v=>v.id==='CT1'&&v.dimensionTypeId==='DT-CP');
const biz500LedgerRows=biz500Sandbox.FinoraCounterpartyLedger.lines('CT1',CO);
check('CL-BIZ-04', 'پس از قطعی‌سازی: هر دو گزارش ماندهٔ ۴۰۰ را نشان می‌دهند',
  biz500AfterDrafts.balance===-400 && biz500AfterFinal.balance===-400
    && biz500AfterDrafts.lineCount===2 && biz500AfterFinal.lineCount===2,
  `withDrafts=${biz500AfterDrafts.balance} final=${biz500AfterFinal.balance}`);
check('CL-BIZ-05', 'فهرست اشخاص، بُعد دفتر و دو ردیف دفتر طرف‌حساب روی یک شناسه هم‌خوان‌اند',
  !!biz500Contact && !!biz500Dimension && biz500LedgerRows.length===2
    && biz500Sandbox.datastore.journalLineDimensions.filter(d=>d.dimensionValueId==='CT1'&&d.dimensionTypeId==='DT-CP').length===2,
  JSON.stringify({contact:biz500Contact?.id,dimension:biz500Dimension?.id,ledgerRows:biz500LedgerRows.length}));

// ---------- ۶) صف سندهای منتظر ----------
const s2 = makeSandbox();
// ownerUserId اجباری است: getMyJournalVouchers اسناد بی‌مالک را فیلتر می‌کند و
// بدون آن آزمون «صفر سند منتظر» می‌بیند — همان تله‌ای که یک بار گمراه‌کننده بود.
s2.datastore.journalVouchers.push(
  {id: 'V1', ownerUserId: U, companyId: CO, status: 'draft'},
  {id: 'V2', ownerUserId: U, companyId: CO, status: 'submitted'},
  {id: 'V3', ownerUserId: U, companyId: CO, status: 'reviewed'},
  {id: 'V4', ownerUserId: U, companyId: CO, status: 'posted'});
check('CL-QUEUE-01', 'تعداد سندهای منتظر قطعی‌سازی درست شمرده می‌شود',
  s2.FinoraCounterpartyLedger.pendingDraftVouchers(CO).length === 3,
  `pending=${s2.FinoraCounterpartyLedger.pendingDraftVouchers(CO).length}`);

// ---------- ۷) نشانگر موقت در فهرست ----------
const badge = s2.FinoraCounterpartyLedger.draftMarker('draft');
check('CL-QUEUE-02', 'سند موقت در فهرست نشانگر چشمی دارد',
  /badge/.test(badge) && /موقت/.test(badge), badge.slice(0, 60));

// ---------- ۸) بلوک دفتر در مرور حساب: برچسب غیررسمی و کلید نمایش ----------
const block = s2.FinoraCounterpartyLedger.block({
  ledgerWithDrafts: {balance: -500, totalDebit: 100, totalCredit: 600, lineCount: 2, draftCount: 1, pendingCount: 3, available: true},
  ledgerFinal: {balance: 0, totalDebit: 0, totalCredit: 0, lineCount: 0, draftCount: 0, pendingCount: 3, available: true},
  ledgerDifference: -500,
});
check('CL-LED-05', 'برچسب «شامل اسناد موقت – غیررسمی» و کلید نمایش هر دو در بلوک هستند',
  /شامل اسناد موقت – غیررسمی/.test(block) && /cp-ledger-toggle/.test(block)
  && /data-with-drafts/.test(block) && /data-final/.test(block) && /data-diff/.test(block),
  'label+toggle+three values');
check('CL-LED-06', 'بلوک، اختلاف اثر اسناد موقت را توضیح می‌دهد',
  /تا وقتی اسناد موقت قطعی نشوند حرکت نمی‌کند/.test(block), 'explains the diff');

// ---------- ۹) بُعد تعریف‌نشده: صریح گزارش، نه صفر گمراه‌کننده ----------
const s3 = makeSandbox();
s3.datastore.dimensionTypes = [];
const noDim = s3.FinoraCounterpartyLedger.summary('CT1', true, CO);
const noDimBlock = s3.FinoraCounterpartyLedger.block({
  ledgerWithDrafts: noDim, ledgerFinal: noDim, ledgerDifference: 0});
check('CL-LED-07', 'نبود بُعد طرف‌حساب صریح گزارش می‌شود، نه ماندهٔ صفر',
  noDim.available === false && /تعریف نشده/.test(noDimBlock),
  `available=${noDim.available}`);

// ---------- ۱۰) صف بازبینی/قطعی‌سازی از وضعیت سند پاسخ می‌دهد ----------
const s5 = makeSandbox();
[[ 'Q1','draft'],['Q2','submitted'],['Q3','submitted'],['Q4','reviewed'],['Q5','posted']]
  .forEach(([id,status])=>s5.datastore.journalVouchers.push(
    {id, ownerUserId: U, companyId: CO, status, number: id, date: '1405/03/01',
     totalDebit: 1000, description: 'سند ' + id}));
const reviewQueue = s5.jeQueueRows('submitted','review','تأیید بازبینی');
const finalQueue = s5.jeQueueRows('reviewed','finalize','قطعی‌سازی');
check('CL-QUEUE-03', 'صف بازبینی فقط سندهای ارسال‌شده را می‌شمارد',
  reviewQueue.count === 2 && /Q2/.test(reviewQueue.html) && !/Q1|Q5/.test(reviewQueue.html),
  `count=${reviewQueue.count}`);
check('CL-QUEUE-04', 'صف قطعی‌سازی فقط سندهای بازبینی‌شده را می‌شمارد',
  finalQueue.count === 1 && /Q4/.test(finalQueue.html), `count=${finalQueue.count}`);
// گردش سند در نسخهٔ جاری server-authoritative است؛ UI نباید وضعیت را
// خودش عوض کند. پاسخ RPC و بازخوانی سرور تنها منبع تغییر وضعیت‌اند.
let queueTransition = null, statusAtRpc = null;
s5.syncPending = false; s5.syncRunning = false; s5.syncLastError = null;
s5.runSync = async () => true;
s5.computeDiff = () => ({up: [], del: []});
s5.jeServerTransition = async (id, action, reason) => {
  queueTransition = {id, action, reason};
  statusAtRpc = s5.datastore.journalVouchers.find(v => v.id === id)?.status;
  return {ok: true};
};
s5.pullAll = async () => {
  // بازخوانی شبیه‌سازی‌شدهٔ وضعیت authoritative که سرور ذخیره کرده است.
  if (queueTransition?.id === 'Q2' && queueTransition.action === 'review')
    s5.datastore.journalVouchers.find(v => v.id === 'Q2').status = 'reviewed';
};
let journalRenderCount=0;
s5.renderJournal=()=>{journalRenderCount++;};
const queueTransitionOk = await s5.jeReviewUi('Q2');
check('CL-QUEUE-05', 'اقدام صف فقط از RPC سرور عبور می‌کند و وضعیت پس از بازخوانی تغییر می‌کند',
  queueTransitionOk === true && queueTransition?.id === 'Q2'
  && queueTransition.action === 'review' && queueTransition.reason === 'بازبینی شد'
  && statusAtRpc === 'submitted'
  && s5.datastore.journalVouchers.find(v => v.id === 'Q2').status === 'reviewed'
  && journalRenderCount === 1,
  `rpc=${JSON.stringify(queueTransition)} statusAtRpc=${statusAtRpc} final=${s5.datastore.journalVouchers.find(v=>v.id==='Q2')?.status}`);

// ---------- ۱۱) نمایش هر دو تاریخ ----------
// تصمیم مالک: تاریخ رسمی = روز قطعی‌سازی، تاریخ صدور حفظ و نمایش داده می‌شود.
const dateCellDiff = s5.jeDateCell({date: '1405/09/15', officialDate: '1405/09/15',
  issueDate: '1405/09/01'});
const dateCellSame = s5.jeDateCell({date: '1405/09/20', officialDate: '1405/09/20',
  issueDate: '1405/09/20'});
check('CL-DATE-01', 'وقتی تاریخ صدور با تاریخ رسمی فرق دارد، هر دو نشان داده می‌شوند',
  /1405\/09\/15/.test(dateCellDiff) && /1405\/09\/01/.test(dateCellDiff)
  && /صدور/.test(dateCellDiff),
  'رسمی + صدور');
check('CL-DATE-02', 'وقتی تاریخ‌ها یکی‌اند، فقط یک تاریخ نشان داده می‌شود (بدون شلوغی)',
  /1405\/09\/20/.test(dateCellSame) && !/صدور/.test(dateCellSame),
  'یک تاریخ');

// ---------- ۱۲) ثبت چک بدون کدینگ: خطای صریح ----------
const s4 = makeSandbox();
s4.datastore.cheques.push({...chqIn});
s4.datastore.accounts = s4.datastore.accounts.filter(a => a.id !== 'A-NR' && a.id !== 'A-RC');
let noAcct = '';
try { await s4.jeRegisterChequeDraft({...chqIn}); } catch (e) { noAcct = String(e.message || e); }
check('CL-REG-06', 'نبود حساب اسناد دریافتنی صریح خطا می‌دهد',
  /حساب اسناد دریافتنی/.test(noAcct), noAcct);

// ---------- ۱۳) آداپتر وضعیت دقیقاً با قرارداد واقعی موتور/RPC هم‌شکل است ----------
const s6 = makeSandbox();
const transitionRpcCalls = [];
s6.sb = {rpc: async (fn, args) => {
  transitionRpcCalls.push({fn, args});
  return {data:{ok:true,from:'registered',to:'deposited',toStatus:'deposited'},error:null};
}};
vm.runInContext(SRC('posting-engine-client.js'), s6, {filename:'posting-engine-client.js'});
vm.runInContext(SRC('cheque-server-adapter.js'), s6, {filename:'cheque-server-adapter.js'});
const transitionResult = await s6.FinoraChequeAdapter.changeChequeStatus(
  'CHQ-IN','deposited',{from:'registered',direction:'inbound'});
check('CL-STATUS-01', 'تغییر وضعیت از آداپتر با from/to واقعی به RPC می‌رسد',
  transitionResult?.ok===true && transitionRpcCalls.length===1
    && transitionRpcCalls[0].fn==='finora_cheque_transition'
    && transitionRpcCalls[0].args.p_cheque_id==='CHQ-IN'
    && transitionRpcCalls[0].args.p_to_status==='deposited',
  JSON.stringify(transitionRpcCalls));

let wrongDirectionError='';
try {
  await s6.FinoraChequeAdapter.changeChequeStatus(
    'CHQ-OUT','deposited',{from:'registered',direction:'outbound'});
} catch(e) { wrongDirectionError=String(e.message||e); }
check('CL-STATUS-02', 'جهت پرداختی برای خواباندن پیش از RPC رد می‌شود',
  /FINORA_CHEQUE_TRANSITION_INVALID/.test(wrongDirectionError)
    && transitionRpcCalls.length===1,
  wrongDirectionError);

let missingFromError='';
try {
  await s6.FinoraChequeAdapter.changeChequeStatus(
    'CHQ-IN','deposited',{direction:'inbound'});
} catch(e) { missingFromError=String(e.message||e); }
check('CL-STATUS-03', 'بدون وضعیت مبدأ، تغییر وضعیت به RPC فرستاده نمی‌شود',
  /FINORA_CHEQUE_STATUS_REQUIRED/.test(missingFromError)
    && transitionRpcCalls.length===1,
  missingFromError);

let invalidDirectionError='', nullFormError='';
try { s6.FinoraChequeAdapter.initialChequeRecord({direction:'typo',sayad_id:'SAYAD-X',amount:1}); }
catch(e) { invalidDirectionError=String(e.message||e); }
try { s6.FinoraChequeAdapter.initialChequeRecord(null); }
catch(e) { nullFormError=String(e.message||e); }
check('CL-INPUT-01', 'جهت ناشناخته و فرم خالی fail-closed هستند',
  /FINORA_CHEQUE_INPUT_INVALID/.test(invalidDirectionError)
    && /FINORA_CHEQUE_INPUT_INVALID/.test(nullFormError),
  invalidDirectionError+' | '+nullFormError);

const linkedDraftCheque = {status:'registered',journalVoucherId:'V-LINKED',
  accountingStatus:'draft',documentStatus:'draft',amount:1500000};
check('CL-EDIT-03', 'چک دارای سند موقت حتی با status=registered ویرایش‌پذیر نیست',
  !s6.FinoraChequeAdapter.isChequeEditable(linkedDraftCheque),
  JSON.stringify(linkedDraftCheque));
let linkedEditError='';
try { s6.FinoraChequeAdapter.applyEditableFields(linkedDraftCheque,{amount:1}); }
catch(e) { linkedEditError=String(e.message||e); }
check('CL-EDIT-04', 'ویرایش منبعِ پیوندخورده با خطای صریح متوقف می‌شود',
  /FINORA_CHEQUE_LOCKED/.test(linkedEditError), linkedEditError);
check('CL-EDIT-05', 'چک ثبت‌شدهٔ بدون پیوند همچنان قابل اصلاح است',
  s6.FinoraChequeAdapter.isChequeEditable({status:'registered'}),
  'unlinked registered cheque');
check('CL-EDIT-06', 'وضعیت accounting غیرمرتبط به‌تنهایی چک را قفل نمی‌کند',
  s6.FinoraChequeAdapter.isChequeEditable({status:'registered',accountingStatus:'none'}),
  'unlinked accountingStatus=none');

const operationsSource=readFileSync(new URL('../js/operations.js',import.meta.url),'utf8');
check('CL-DELETE-01', 'رابط حذف پیش از حذف، پیوند سند را fail-closed بررسی می‌کند',
  /window\.deleteCheque=function\(id\)[\s\S]*?isChequeEditable\(q\)/.test(operationsSource),
  'linked cheque deletion is blocked in UI');

console.log('\n================ SUMMARY ================');
const failed = results.filter(r => !r.ok);
console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
if (failed.length) failed.forEach(f => console.log(' - ' + f.id));
process.exit(failed.length ? 1 : 0);
