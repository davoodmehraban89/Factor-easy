// آزمون قرارداد آداپتور کلاینت موتور ثبت اتمیک (js/posting-engine-client.js).
// شبیه‌ساز sb.rpc رفتار واقعی finora_post_event را بازتولید می‌کند؛ هیچ شبکه‌ای صدا زده نمی‌شود.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = process.cwd();
const source = fs.readFileSync(path.join(root, 'js', 'posting-engine-client.js'), 'utf8');
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({ id, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + detail : ''}`);
};

function makeWindow(rpcImpl) {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    sb: { rpc: rpcImpl },
    // globals موجود در برنامهٔ واقعی که آداپتور به آن‌ها تکیه می‌کند
    afCompanyId: () => 'CO1',
    getJalaliNumeric: () => '1405/05/12',
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  new vm.Script(source, { filename: 'js/posting-engine-client.js' }).runInContext(sandbox);
  return sandbox;
}

const goodEvent = {
  companyId: 'CO1',
  fiscalYearId: 'FY1',
  date: '1405/05/12',
  description: 'فروش نقدی',
  voucherType: 'sale',
  sourceType: 'sale',
  sourceId: 'INV-1',
  lines: [
    { accountId: 'ACC-CASH', debit: 1000, credit: 0 },
    { accountId: 'ACC-REV', debit: 0, credit: 1000 },
  ],
};

async function main() {
  // 1) مسیر موفق: نام تابع و پاکت پارامتر باید دقیق مطابق RPC باشد
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, idempotent: false, voucherId: 'JV1', number: '1', debit: 1000, credit: 1000, txnId: 'T1' }, error: null };
    });
    const r = await w.FinoraPostingEngine.postEvent(goodEvent);
    check('CLI-01', 'فراخوانی با نام درست RPC انجام می‌شود', captured.fn === 'finora_post_event', captured.fn);
    check('CLI-02', 'پارامتر در قالب p_event بسته‌بندی می‌شود', !!captured.args.p_event && captured.args.p_event.companyId === 'CO1');
    check('CLI-03', 'خروجی سرور بدون تغییر به مصرف‌کننده می‌رسد',
      r.voucherId === 'JV1' && r.number === '1' && r.ok === true);
    check('CLI-04', 'آرتیکل‌ها نرمال‌سازی می‌شوند (عدد + تفصیلی آرایه)',
      Array.isArray(captured.args.p_event.lines) && captured.args.p_event.lines[0].dimensions.length === 0);
  }

  // 2) خطای سرور با کد FINORA_* باید به Error با همان کد تبدیل شود، نه سکوت
  {
    const w = makeWindow(async () => ({ data: null, error: { message: 'FINORA_UNBALANCED: 1000 vs 999' } }));
    let err = null;
    try { await w.FinoraPostingEngine.postEvent(goodEvent); } catch (e) { err = e; }
    check('CLI-05', 'خطای سرور به Error با کد FINORA_* تبدیل می‌شود', err && err.code === 'FINORA_UNBALANCED', err && err.code);
    check('CLI-06', 'خطا به‌عنوان finoraEngine علامت‌گذاری می‌شود', err && err.finoraEngine === true);
  }

  // 3) پیش‌شرط‌های محلی: سند ناقص نباید به شبکه برود
  {
    let called = false;
    const w = makeWindow(async () => { called = true; return { data: { ok: true }, error: null }; });
    let err = null;
    try { await w.FinoraPostingEngine.postEvent({ ...goodEvent, lines: [{ accountId: 'A', debit: 1, credit: 0 }] }); } catch (e) { err = e; }
    check('CLI-07', 'سند تک‌آرتیکل قبل از شبکه رد می‌شود', err && err.code === 'FINORA_MIN_TWO_LINES' && !called, err && err.code);
    let err2 = null;
    try { await w.FinoraPostingEngine.postEvent({ ...goodEvent, date: '1405-05-12' }); } catch (e) { err2 = e; }
    check('CLI-08', 'تاریخ بدشکل قبل از شبکه رد می‌شود', err2 && err2.code === 'FINORA_DATE_FORMAT');
    let err3 = null;
    try { await w.FinoraPostingEngine.postEvent({ ...goodEvent, fiscalYearId: '' }); } catch (e) { err3 = e; }
    check('CLI-09', 'نبود سال مالی رد می‌شود', err3 && err3.code === 'FINORA_FISCAL_YEAR_REQUIRED');
  }

  // 4) محیط فاقد موتور: خطای صریح، نه ساخت سند محلی
  {
    const sandbox = { console, setTimeout, clearTimeout, afCompanyId: () => 'CO1', getJalaliNumeric: () => '1405/05/12' };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    new vm.Script(source, { filename: 'posting-engine-client.js' }).runInContext(sandbox);
    let err = null;
    try { await sandbox.FinoraPostingEngine.postEvent(goodEvent); } catch (e) { err = e; }
    check('CLI-10', 'بدون کلاینت Supabase، خطای صریح ENGINE_UNAVAILABLE می‌دهد',
      err && err.code === 'FINORA_ENGINE_UNAVAILABLE', err && err.code);
  }

  // 5) مهلت: پاسخ کند نباید کاربر را معلق نگه دارد
  {
    const w = makeWindow(() => new Promise(() => {}));
    let err = null;
    try { await w.FinoraPostingEngine.postEvent(goodEvent, { timeoutMs: 60 }); } catch (e) { err = e; }
    check('CLI-11', 'تایم‌اوت با کد FINORA_ENGINE_TIMEOUT برمی‌گردد', err && err.code === 'FINORA_ENGINE_TIMEOUT', err && err.code);
  }

  // 5a2) ارقام فارسی در تاریخ باید به ASCII تبدیل شوند (سرور فقط ASCII می‌پذیرد)
  {
    let captured=null;
    const w=makeWindow(async(fn,args)=>{captured=args;return {data:{ok:true,idempotent:false,voucherId:'JV1',number:'1',debit:1000,credit:1000,txnId:'T'},error:null};});
    await w.FinoraPostingEngine.postEvent({...goodEvent,date:'۱۴۰۵/۰۵/۱۲'});
    check('CLI-28','تاریخ با ارقام فارسی پیش از ارسال ASCII می‌شود',captured.p_event.date==='1405/05/12',captured.p_event.date);
  }

  // 5b) قرارداد اتمیک منبع: هرگز «موفقیت» را بدون تأیید پیوند منبع نمی‌پذیرد
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, idempotent: false, sourceLinked: true, voucherId: 'JV9', number: '7', debit: 1000, credit: 1000 }, error: null };
    });
    const r = await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, sourceCollection: 'invoices' });
    check('CLI-15', 'رخداد منبع با نام درست RPC و مجموعهٔ منبع فرستاده می‌شود',
      captured.fn === 'finora_post_source_event' && captured.args.p_event.sourceCollection === 'invoices'
      && captured.args.p_event.sourceId === 'INV-1', captured.fn);
    check('CLI-16', 'پیوند تأییدشدهٔ منبع به مصرف‌کننده اتمیک اعلام می‌شود',
      r.atomic === true && r.sourceLinked === true && r.voucherId === 'JV9');
    let err = null;
    try { await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent }); } catch (e) { err = e; }
    check('CLI-17', 'نبود مجموعهٔ منبع پیش از شبکه رد می‌شود', err && err.code === 'FINORA_SOURCE_REQUIRED', err && err.code);
  }
  {
    // سروری که سند را می‌سازد ولی پیوند منبع را تأیید نمی‌کند = موفقیت جعلی
    const w = makeWindow(async () => ({ data: { ok: true, voucherId: 'JV9', number: '7' }, error: null }));
    let err = null;
    try { await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, sourceCollection: 'invoices' }); } catch (e) { err = e; }
    check('CLI-18', 'نبود تأیید پیوند منبع، موفقیت تلقی نمی‌شود',
      err && err.code === 'FINORA_SOURCE_LINK_UNCONFIRMED', err && err.code);
  }
  {
    const w = makeWindow(async () => ({ data: null, error: { message: 'FINORA_SOURCE_EVENT_CONFLICT: replay differs' } }));
    let err = null;
    try { await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, sourceCollection: 'invoices' }); } catch (e) { err = e; }
    check('CLI-19', 'تناقض تکرار منبع با کد سرور به کاربر می‌رسد',
      err && err.code === 'FINORA_SOURCE_EVENT_CONFLICT', err && err.code);
  }

  // 5b2) ویرایش منبع/سند پیش‌نویس: قرارداد، کدها و «بدون تأیید = بدون موفقیت»
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, edited: true, voucherId: 'JV1', number: '7', status: 'draft', debit: 1000, credit: 1000, sourceVersion: 3 }, error: null };
    });
    const r = await w.FinoraPostingEngine.updateSourceEvent({ ...goodEvent, sourceCollection: 'invoices', voucherId: 'JV1', sourceData: { note: 'x' } });
    check('CLI-23', 'ویرایش با نام درست RPC و پاکت درست فرستاده می‌شود',
      captured.fn === 'finora_update_source_event' && captured.args.p_event.sourceCollection === 'invoices'
      && captured.args.p_event.voucherId === 'JV1' && captured.args.p_event.sourceData.note === 'x', captured.fn);
    check('CLI-24', 'ویرایش تأییدشده اتمیک و با نسخهٔ تازه برمی‌گردد', r.atomic === true && r.sourceVersion === 3);
  }
  {
    const w = makeWindow(async () => ({ data: { ok: true }, error: null }));
    let err = null;
    try { await w.FinoraPostingEngine.updateSourceEvent({ ...goodEvent, sourceCollection: 'invoices', voucherId: 'JV1' }); } catch (e) { err = e; }
    check('CLI-25', 'پاسخ بدون تأیید ویرایش، موفقیت تلقی نمی‌شود',
      err && err.code === 'FINORA_SOURCE_EDIT_UNCONFIRMED', err && err.code);
    let err2 = null;
    try { await w.FinoraPostingEngine.updateSourceEvent({ ...goodEvent, voucherId: 'JV1' }); } catch (e) { err2 = e; }
    check('CLI-26', 'ویرایش بدون مجموعهٔ منبع پیش از شبکه رد می‌شود', err2 && err2.code === 'FINORA_SOURCE_REQUIRED', err2 && err2.code);
  }
  {
    const w = makeWindow(async () => ({ data: null, error: { message: 'FINORA_SOURCE_LINK_NOT_DRAFT: JV1 status=posted' } }));
    let err = null;
    try { await w.FinoraPostingEngine.updateSourceEvent({ ...goodEvent, sourceCollection: 'invoices', voucherId: 'JV1' }); } catch (e) { err = e; }
    check('CLI-27', 'ویرایش سند قطعی با کد سرور رد می‌شود',
      err && err.code === 'FINORA_SOURCE_LINK_NOT_DRAFT', err && err.code);
  }

  // 5c) حسابرسی یکپارچگی: فقط‌خواندنی، فقط کدهای شناخته‌شده، بدون نتیجهٔ ساختگی
  {
    let captured = null;
    const w = makeWindow(async (fn) => {
      captured = fn;
      return { data: [
        { code: 'SOURCE_POSTED_WITHOUT_LINK', companyId: 'CO1', recordId: 'INV-1', detail: 'posted without link' },
        { code: '', companyId: 'CO1', recordId: 'X' },
      ], error: null };
    });
    const list = await w.FinoraPostingEngine.ledgerIntegrityFindings();
    check('CLI-20', 'حسابرسی با نام درست RPC و بدون پارامتر فراخوانی می‌شود',
      captured === 'finora_ledger_integrity_findings', String(captured));
    check('CLI-21', 'فقط یافته‌های دارای کد به مصرف‌کننده می‌رسند',
      Array.isArray(list) && list.length === 1 && list[0].code === 'SOURCE_POSTED_WITHOUT_LINK' && list[0].recordId === 'INV-1');
  }
  {
    const w = makeWindow(async () => ({ data: null, error: null }));
    let err = null;
    try { await w.FinoraPostingEngine.ledgerIntegrityFindings(); } catch (e) { err = e; }
    check('CLI-22', 'پاسخ بدشکل سرور «بدون یافته» تلقی نمی‌شود', err && err.code === 'FINORA_RPC_FAILED', err && err.code);
  }

  // 6) برگشت: دلیل اجباری، نام RPC درست، پارامترهای درست
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, reversalVoucherId: 'JV2', reversalNumber: '2' }, error: null };
    });
    let err = null;
    try { await w.FinoraPostingEngine.reverseVoucher('JV1', '   '); } catch (e) { err = e; }
    check('CLI-12', 'برگشت بدون دلیل رد می‌شود', err && err.code === 'FINORA_REVERSAL_REASON_REQUIRED');
    const r = await w.FinoraPostingEngine.reverseVoucher('JV1', 'اشتباه مبلغ', '1405/05/13');
    check('CLI-13', 'برگشت با نام و پارامترهای درست RPC', captured.fn === 'finora_reverse_voucher'
      && captured.args.p_voucher_id === 'JV1' && captured.args.p_reason === 'اشتباه مبلغ');
    check('CLI-14', 'کد سند جبرانی برمی‌گردد', r.reversalVoucherId === 'JV2');
  }

  // 7) preflight نباید استثنا پرتاب کند
  {
    const w = makeWindow(async () => ({ data: { ok: true }, error: null }));
    const ok = w.FinoraPostingEngine.preflight(goodEvent);
    const bad = w.FinoraPostingEngine.preflight({ ...goodEvent, lines: [] });
    check('CLI-15', 'preflight برای سند سالم ok می‌دهد', ok.ok === true);
    check('CLI-16', 'preflight برای سند ناسالم کد برمی‌گرداند بدون پرتاب', bad.ok === false && !!bad.code, bad.code);
  }

  // 8) هیچ‌گاه سند محلی نمی‌سازد (نبود اثر جانبی روی datastore)
  {
    let datastoreTouched = false;
    const w = makeWindow(async () => ({ data: { ok: false }, error: null }));
    w.datastore = new Proxy({}, { set() { datastoreTouched = true; return true; }, get() { return undefined; } });
    try { await w.FinoraPostingEngine.postEvent(goodEvent); } catch (_) {}
    check('CLI-17', 'آداپتور هیچ نوشتن محلی (datastore) انجام نمی‌دهد', datastoreTouched === false);
  }

  // 9) تخصیص R2/G08 — پیش‌بررسی سمت کلاینت
  {
    const w = makeWindow(async () => ({ data: { ok: true }, error: null }));
    const E = w.FinoraPostingEngine;
    const okAlloc = E.checkAllocation({invoiceId: 'INV-1', amount: 600000, alreadyAllocated: 0, settleable: 1000000});
    check('CLI-18', 'تخصیص داخل سقف، ماندهٔ باقی‌مانده را برمی‌گرداند',
      okAlloc.ok === true && okAlloc.remaining === 400000, 'remaining=' + okAlloc.remaining);
    let over = null;
    try { E.checkAllocation({invoiceId: 'INV-1', amount: 600000, alreadyAllocated: 600000, settleable: 1000000}); } catch (e) { over = e; }
    check('CLI-19', 'تخصیص بیش از مانده با کد روشن رد می‌شود',
      over && over.code === 'FINORA_ALLOCATION_EXCEEDS_INVOICE', over && over.code);
    let noInv = null;
    try { E.checkAllocation({amount: 100, settleable: 1000}); } catch (e) { noInv = e; }
    check('CLI-20', 'تخصیص بدون شناسهٔ فاکتور رد می‌شود', noInv && noInv.code === 'FINORA_INVOICE_ID_REQUIRED');
    let zero = null;
    try { E.checkAllocation({invoiceId: 'INV-1', amount: 0, settleable: 1000}); } catch (e) { zero = e; }
    check('CLI-21', 'تخصیص غیرمثبت رد می‌شود', zero && zero.code === 'FINORA_ALLOCATION_POSITIVE_REQUIRED');
    let ghost = null;
    try { E.checkAllocation({invoiceId: 'X', amount: 10, settleable: 0}); } catch (e) { ghost = e; }
    check('CLI-22', 'فاکتور با سقف صفر (ناموجود) رد می‌شود', ghost && ghost.code === 'FINORA_INVOICE_NOT_FOUND');
  }

  // 10) چرخهٔ چک (R3/G10)
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => { captured = {fn, args}; return {data: {ok: true, from: 'registered', to: 'deposited'}, error: null}; });
    const E = w.FinoraPostingEngine;
    const r = await E.chequeTransition({chequeId: 'C1', from: 'registered', to: 'deposited', direction: 'received'});
    check('CLI-23', 'انتقال مجاز چک با نام RPC درست فراخوانی می‌شود',
      captured.fn === 'finora_cheque_transition' && captured.args.p_to_status === 'deposited');
    check('CLI-24', 'نتیجهٔ سرور به مصرف‌کننده می‌رسد', r.ok === true);
    const cases = [
      // نکته: «cleared» پایانی نیست (فقط settled/returned/cancelled)؛ انتقال معکوسش
      // صرفاً در گراف نیست، پس کد درست INVALID است نه TERMINAL.
      [{chequeId: 'C1', from: 'cleared', to: 'deposited'}, 'FINORA_CHEQUE_TRANSITION_INVALID'],
      [{chequeId: 'C1', from: 'settled', to: 'cleared'}, 'FINORA_CHEQUE_TERMINAL_STATE'],
      [{chequeId: 'C1', from: 'registered', to: 'cleared', direction: 'x'}, null],
      [{chequeId: 'C1', from: 'registered', to: 'registered'}, 'FINORA_CHEQUE_NO_TRANSITION'],
      [{chequeId: 'C1', from: 'bounced', to: 'deposited'}, 'FINORA_CHEQUE_TRANSITION_INVALID'],
      [{chequeId: 'C1', from: 'deposited', to: 'bounced'}, 'FINORA_CHEQUE_REASON_REQUIRED'],
      [{from: 'registered', to: 'cleared'}, 'FINORA_CHEQUE_ID_REQUIRED'],
    ];
    let allOk = true, detail = [];
    for (const [inp, expected] of cases) {
      const pre = E.preflightCheque(inp);
      const got = pre.ok ? null : pre.code;
      if (got !== expected) { allOk = false; detail.push(JSON.stringify([inp.from, inp.to, got, expected])); }
    }
    check('CLI-25', 'پیش‌بررسی چک همان قواعد سرور را آینه می‌کند (۵ سناریو)', allOk, allOk ? 'all match' : detail.join(' '));
    let threw = null;
    try { await E.chequeTransition({chequeId: 'C1', from: 'deposited', to: 'bounced'}); } catch (e) { threw = e; }
    check('CLI-26', 'انتقال نامجاز به شبکه نمی‌رود و کد می‌دهد',
      threw && threw.code === 'FINORA_CHEQUE_REASON_REQUIRED', threw && threw.code);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nTOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
  if (failed.length) {
    console.log('FAILED: ' + failed.map((f) => f.id).join(', '));
    process.exit(1);
  }
}

main().catch((e) => { console.log('HARNESS_ERROR: ' + (e && e.message)); process.exit(2); });
