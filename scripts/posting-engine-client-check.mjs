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

  // 6) برگشت: دلیل اجباری، نام RPC درست، پارامترهای درست
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, to: 'reversed', reversalVoucherId: 'JV2', reversalNumber: '2' }, error: null };
    });
    let err = null;
    try { await w.FinoraPostingEngine.reverseVoucher('JV1', '   '); } catch (e) { err = e; }
    check('CLI-12', 'برگشت بدون دلیل رد می‌شود', err && err.code === 'FINORA_REVERSAL_REASON_REQUIRED');
    const r = await w.FinoraPostingEngine.reverseVoucher('JV1', 'اشتباه مبلغ', '1405/05/13');
    check('CLI-13', 'برگشت با نام و پارامترهای درست state-machine RPC', captured.fn === 'finora_voucher_transition'
      && captured.args.p_voucher_id === 'JV1' && captured.args.p_action === 'reverse'
      && captured.args.p_reason === 'اشتباه مبلغ');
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


  // ---------------------------------------------------------------------------
  // CLI-27..31: مسیر اتمیک منبع + سازگاری ارقام فارسی
  // ---------------------------------------------------------------------------
  {
    const calls = [];
    const w = makeWindow(async (fn, args) => {
      calls.push({ fn, args });
      return { data: { ok: true, sourceLinked: true, voucherId: 'V-1', number: '1', idempotent: false }, error: null };
    });
    const E = w.FinoraPostingEngine;
    // ارقام فارسی در تاریخ و مبالغ باید در مرز قرارداد به ASCII تبدیل شوند.
    const out = await E.postSourceEvent({
      companyId: 'CO-1', fiscalYearId: 'FY-1', date: '۱۴۰۵/۰۷/۱۹',
      sourceType: 'sale', sourceId: 'INV-1', sourceCollection: 'invoices',
      lines: [{ accountId: 'A1', debit: 1000, credit: 0 }, { accountId: 'A2', debit: 0, credit: 1000 }],
    });
    const sent = calls[0];
    check('CLI-27', 'ثبت منبع از تابع اتمیک سرور فینورا می‌گذرد',
      sent && sent.fn === 'finora_post_source_event', sent && sent.fn);
    check('CLI-28', 'تاریخ فارسی در مرز قرارداد به ارقام ASCII تبدیل می‌شود',
      sent && sent.args.p_event.date === '1405/07/19', sent && sent.args.p_event.date);
    check('CLI-29', 'پیوند منبع (collection/sourceId) در همان درخواست فرستاده می‌شود',
      sent && sent.args.p_event.sourceCollection === 'invoices' && sent.args.p_event.sourceId === 'INV-1',
      sent && JSON.stringify([sent.args.p_event.sourceCollection, sent.args.p_event.sourceId]));
    check('CLI-30', 'پاسخ سرور بدون نبودِ تأیید پیوند پذیرفته نمی‌شود',
      out && out.sourceLinked === true && out.voucherId === 'V-1', out && out.voucherId);
    let missing = null;
    try { await E.postSourceEvent({ companyId: 'CO-1', fiscalYearId: 'FY-1', date: '1405/07/19', sourceType: 'sale', lines: [{ accountId: 'A1', debit: 1, credit: 0 }, { accountId: 'A2', debit: 0, credit: 1 }] }); }
    catch (e) { missing = e; }
    check('CLI-31', 'منبع بدون شناسه یا نام مجموعه در کلاینت رد می‌شود (بدون درخواست شبکه)',
      missing && /FINORA_SOURCE/.test(missing.code || ''), missing && missing.code);
  }

  {
    // نبودِ تابع روی سرور نباید به مسیر غیراتمیک تبدیل شود؛ باید کد صریح بدهد.
    const w = makeWindow(async () => ({ data: null, error: { message: "Could not find the function public.finora_post_source_event(p_event) in the schema cache", code: 'PGRST202' } }));
    let err = null;
    try {
      await w.FinoraPostingEngine.postSourceEvent({ companyId: 'CO-1', fiscalYearId: 'FY-1', date: '1405/07/19',
        sourceType: 'sale', sourceId: 'INV-1', sourceCollection: 'invoices',
        lines: [{ accountId: 'A1', debit: 1, credit: 0 }, { accountId: 'A2', debit: 0, credit: 1 }] });
    } catch (e) { err = e; }
    check('CLI-32', 'قرارداد اعمال‌نشده روی سرور کد صریح FINORA_SOURCE_POSTING_NOT_APPLIED می‌دهد',
      err && err.code === 'FINORA_SOURCE_POSTING_NOT_APPLIED', err && err.code);
  }


  // ---------------------------------------------------------------------------
  // CLI-33..36: حرکت انبار از مسیر سرور
  // ---------------------------------------------------------------------------
  {
    const calls = [];
    const w = makeWindow(async (fn, args) => { calls.push({fn, args}); return { data: {ok: true, movementId: 'M-1', duplicate: false}, error: null }; });
    const E = w.FinoraPostingEngine;
    const out = await E.stockMove({warehouseCode: 'WH1', itemCode: 'SKU-1', kind: 'out', qty: 3,
      date: '۱۴۰۵/۰۷/۱۹', unitCost: 600, sourceType: 'sale', sourceId: 'INV-1', idempotencyKey: 'sale|INV-1|WH1|SKU-1|0'});
    const sent = calls[0];
    check('CLI-33', 'حرکت انبار از تابع اتمیک سرور می‌گذرد', sent && sent.fn === 'finora_stock_move', sent && sent.fn);
    check('CLI-34', 'تاریخ فارسی در مرز قرارداد انبار ASCII می‌شود',
      sent && sent.args.p_payload.date === '1405/07/19', sent && sent.args.p_payload.date);
    check('CLI-35', 'کلید idempotency و منبع همراه درخواست می‌روند',
      sent && sent.args.p_payload.idempotencyKey === 'sale|INV-1|WH1|SKU-1|0' && sent.args.p_payload.sourceId === 'INV-1',
      sent && sent.args.p_payload.idempotencyKey);
    check('CLI-36', 'پاسخ بدون تأیید سرور پذیرفته نمی‌شود', out && out.ok === true && out.movementId === 'M-1', out && out.movementId);
  }
  {
    const w = makeWindow(async () => ({data: null, error: {message: 'FINORA_STOCK_INSUFFICIENT', code: '22023'}}));
    let err = null;
    try { await w.FinoraPostingEngine.stockMove({warehouseCode: 'WH1', itemCode: 'SKU-1', kind: 'out', qty: 99, date: '1405/07/19'}); }
    catch (e) { err = e; }
    check('CLI-37', 'رد موجودی سرور به خطا تبدیل می‌شود، نه موفقیت',
      err && /STOCK_INSUFFICIENT/.test(String(err.detail || err.message || '')), err && (err.code || err.message));
  }
  {
    const w = makeWindow(async () => ({data: {ok: true, movementId: 'x'}, error: null}));
    let err = null;
    try { await w.FinoraPostingEngine.stockMove({warehouseCode: 'WH1', itemCode: 'SKU-1', kind: 'out', qty: 0, date: '1405/07/19'}); }
    catch (e) { err = e; }
    check('CLI-38', 'مقدار نامعتبر پیش از شبکه رد می‌شود', err && err.code === 'FINORA_STOCK_QTY_INVALID', err && err.code);
  }

  // ---------------------------------------------------------------------------
  // CLI-39..44: قرارداد فروش اتمیک (finora_post_sale)
  // سند و گردش انبار در یک درخواست؛ خطا یعنی هیچ نوشتنی انجام نشده است.
  // ---------------------------------------------------------------------------
  {
    const calls = [];
    const w = makeWindow(async (fn, args) => {
      calls.push({fn, args});
      return { data: {ok: true, voucherId: 'JV9', number: '9', debit: 1000, credit: 1000,
        idempotent: false, movements: [{itemCode: 'SKU-1', movementId: 'M1', duplicate: false}]}, error: null };
    });
    const out = await w.FinoraPostingEngine.postSale({
      ...goodEvent, warehouseCode: 'WH1',
      stockLines: [{itemCode: 'SKU-1', qty: 2, unitCost: 600}]
    });
    const sent = calls[0];
    check('CLI-39', 'فروش اتمیک یک درخواست به finora_post_sale می‌فرستد',
      sent && sent.fn === 'finora_post_sale', sent && sent.fn);
    check('CLI-40', 'گردش انبار و رخداد مالی در یک پاکت می‌روند',
      sent && sent.args.p_payload.warehouseCode === 'WH1'
        && Array.isArray(sent.args.p_payload.stockLines) && sent.args.p_payload.stockLines.length === 1
        && sent.args.p_payload.event.sourceId === 'INV-1',
      sent && JSON.stringify(Object.keys(sent.args.p_payload)));
    check('CLI-41', 'پاسخ سرور با حرکات انبار به مصرف‌کننده می‌رسد',
      out && out.ok === true && out.voucherId === 'JV9' && Array.isArray(out.movements)
        && out.movements[0].movementId === 'M1', out && out.voucherId);
  }
  {
    const w = makeWindow(async () => ({data: null, error: {message: 'FINORA_STOCK_INSUFFICIENT: available 0 requested 4', code: '22023'}}));
    let err = null;
    try { await w.FinoraPostingEngine.postSale({...goodEvent, warehouseCode: 'WH1', stockLines: [{itemCode: 'SKU-1', qty: 4}]}); }
    catch (e) { err = e; }
    check('CLI-42', 'رد موجودی در فروش اتمیک خطا می‌شود، نه موفقیت',
      err && /STOCK_INSUFFICIENT/.test(String(err.detail || err.message || '')), err && (err.code || err.message));
  }
  {
    const w = makeWindow(async () => ({data: null, error: {message: 'Could not find the function public.finora_post_sale', code: 'PGRST202'}}));
    let err = null;
    try { await w.FinoraPostingEngine.postSale({...goodEvent, warehouseCode: 'WH1', stockLines: []}); }
    catch (e) { err = e; }
    check('CLI-43', 'نبودِ قرارداد روی سرور صریح گزارش می‌شود (سقوط خاموش به مسیر غیراتمیک ممنوع)',
      err && err.code === 'FINORA_SALE_POSTING_NOT_APPLIED', err && err.code);
  }
  {
    const w = makeWindow(async () => ({data: {ok: true, voucherId: 'JV9'}, error: null}));
    let err = null;
    try { await w.FinoraPostingEngine.postSale({...goodEvent, stockLines: []}); }
    catch (e) { err = e; }
    check('CLI-44', 'فروش اتمیک بدون انبار پیش از شبکه رد می‌شود',
      err && err.code === 'FINORA_WAREHOUSE_UNKNOWN', err && err.code);
  }

  // ---------------------------------------------------------------- F03 (بند ۶)
  // سرور پروفایل را با نوع ثبت انتخاب می‌کند؛ اگر پاکت، نوع ثبت را نفرستد
  // ثبت با «نبود پروفایل» رد می‌شود، هرچند پروفایل همان نوع وجود دارد.
  {
    let seen = null;
    const w = makeWindow(async (fn, args) => { seen = args.p_event; return { data: { ok: true, idempotent: false, voucherId: 'JV1', number: '1', debit: 1000, credit: 1000 }, error: null }; });
    await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, sourceCollection: 'invoices' });
    check('F03-CLI-1', 'پاکت ثبت، نوع ثبت (postingKind) را صریح برای انتخاب پروفایل می‌فرستد',
      seen && seen.postingKind === 'sale', seen && seen.postingKind);
  }
  {
    let seen = null;
    const w = makeWindow(async (fn, args) => { seen = args.p_event; return { data: { ok: true, idempotent: false, voucherId: 'JV1', number: '1', debit: 1000, credit: 1000 }, error: null }; });
    await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, sourceType: 'purchase', voucherType: 'purchase', postingKind: 'purchase', sourceCollection: 'purchases' });
    check('F03-CLI-2', 'نوع ثبت صریح بر مقدار پیش‌فرض اولویت دارد',
      seen && seen.postingKind === 'purchase', seen && seen.postingKind);
  }
  {
    let seen = null;
    const w = makeWindow(async (fn, args) => { seen = args.p_event; return { data: { ok: true, idempotent: false, voucherId: 'JV1', number: '1', debit: 1000, credit: 1000 }, error: null }; });
    await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, voucherType: undefined, sourceType: 'expense', sourceCollection: 'expenses' });
    check('F03-CLI-3', 'بی‌نوعِ صریح، نوع ثبت از نوع منبع پر می‌شود (نه خالی)',
      seen && seen.postingKind === 'expense', seen && seen.postingKind);
  }

  // -------------------------------------------- F02/F03 کنترل دسترسی پیش از درخواست
  {
    let called = false;
    const w = makeWindow(async () => { called = true; return { data: { ok: true }, error: null }; });
    w.finoraAccountingWriteAllowed = () => false;      // نقش غیرمجاز
    let err = null;
    try { await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, sourceCollection: 'invoices' }); } catch (e) { err = e; }
    check('F03-CLI-4', 'نقش بی‌مجوز «ثبت»: هیچ درخواستی به سرور نمی‌رود و کد صریح برمی‌گردد',
      err && err.code === 'FINORA_CAPABILITY_REQUIRED' && !called, err && err.code);
    check('F03-CLI-5', 'پیام کنترل دسترسی فارسی و روشن است',
      err && /دسترسی/.test(String(err.persian || '')), err && err.persian);
  }
  {
    let called = false;
    const w = makeWindow(async () => { called = true; return { data: { ok: true, edited: true }, error: null }; });
    w.finoraAccountingWriteAllowed = (c) => c === 'read'; // فقط مشاهده
    let err = null;
    try { await w.FinoraPostingEngine.updateSourceEvent({ ...goodEvent, sourceCollection: 'invoices' }); } catch (e) { err = e; }
    check('F03-CLI-6', 'نقش فقط‌خواننده نمی‌تواند ویرایش سند پیوندخورده را شروع کند',
      err && err.code === 'FINORA_CAPABILITY_REQUIRED' && !called, err && err.code);
  }
  {
    let called = false;
    const w = makeWindow(async () => { called = true; return { data: { ok: true, idempotent: false, voucherId: 'JV1', number: '1', debit: 1000, credit: 1000 }, error: null }; });
    w.finoraAccountingWriteAllowed = (c) => c === 'create';
    let err = null;
    try { await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, sourceCollection: 'invoices' }); } catch (e) { err = e; }
    check('F03-CLI-7', 'نقش دارای «ایجاد» می‌تواند ثبت کند (گارد مانع کار مجاز نیست)',
      !err && called, err && err.code);
  }

  {
    let called = false;
    const w = makeWindow(async () => { called = true; return { data: { ok: true, idempotent: false, voucherId: 'JV1', number: '1', debit: 1000, credit: 1000 }, error: null }; });
    // کاربر بدون سازمان: تصمیم مالکیت/مجوز سرور است، نه گارد محلی.
    w.finoraAccountingWriteAllowed = () => true;
    let err = null;
    try { await w.FinoraPostingEngine.postSourceEvent({ ...goodEvent, sourceCollection: 'invoices' }); } catch (e) { err = e; }
    check('F03-CLI-8', 'کاربر بدون سازمان با گارد محلی بی‌دلیل بسته نمی‌شود (تصمیم سرور)',
      !err && called, err && err.code);
  }

  {
    let called = false;
    const w = makeWindow(async () => { called = true; return { data: { ok: true, voucherId: 'JV1' }, error: null }; });
    w.finoraAccountingWriteAllowed = () => false;
    let err = null;
    try { await w.FinoraPostingEngine.postSale({ ...goodEvent, warehouseCode: 'WH1', stockLines: [] }); } catch (e) { err = e; }
    check('F03-CLI-9', 'مسیر فروش اتمیک هم پیش از درخواست مجوز «ایجاد» را می‌سنجد',
      err && err.code === 'FINORA_CAPABILITY_REQUIRED' && !called, err && err.code);
  }


  // 11) گردش سه‌مرحله‌ای سند فقط از RPC سرور عبور می‌کند.
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, from: 'draft', to: 'submitted' }, error: null };
    });
    const out = await w.FinoraPostingEngine.transitionVoucher('JV-WF-1', 'submit', 'برای بازبینی');
    check('CLI-45', 'ارسال برای بازبینی فقط RPC گردش سند را فراخوانی می‌کند',
      captured.fn === 'finora_voucher_transition'
        && captured.args.p_voucher_id === 'JV-WF-1'
        && captured.args.p_action === 'submit'
        && captured.args.p_reason === 'برای بازبینی',
      captured && captured.fn);
    check('CLI-46', 'نتیجهٔ انتقال فقط با تأیید وضعیت مقصد پذیرفته می‌شود',
      out.ok === true && out.to === 'submitted' && out.atomic === true);
    check('CLI-47', 'دروازهٔ مورد انتظار UI به همان آداپتور سروری متصل است',
      w.jeServerTransition === w.FinoraPostingEngine.transitionVoucher);
  }
  {
    let called = false;
    const w = makeWindow(async (fn, args) => {
      called = true;
      return { data: { ok: true, from: 'submitted', to: 'reviewed' }, error: null };
    });
    w.finoraAccountingWriteAllowed = capability => capability === 'approve';
    const out = await w.FinoraPostingEngine.transitionVoucher('JV-WF-2', 'review', 'بازبینی شد');
    check('CLI-48', 'مجوز legacy «approve» برای بازبینی با قرارداد سرور سازگار است',
      called && out.to === 'reviewed');
  }
  {
    let called = false, err = null;
    const w = makeWindow(async () => { called = true; return { data: { ok: true, to: 'reviewed' }, error: null }; });
    w.finoraAccountingWriteAllowed = () => false;
    try { await w.FinoraPostingEngine.transitionVoucher('JV-WF-3', 'review', ''); } catch (e) { err = e; }
    check('CLI-49', 'نقش فاقد بازبینی پیش از شبکه متوقف می‌شود',
      err && err.code === 'FINORA_CAPABILITY_REQUIRED' && !called, err && err.code);
  }
  {
    const w = makeWindow(async () => ({ data: null, error: {
      message: 'Could not find the function public.finora_voucher_transition(p_action) in the schema cache',
      code: 'PGRST202'
    }}));
    let err = null;
    try { await w.FinoraPostingEngine.transitionVoucher('JV-WF-4', 'submit', ''); } catch (e) { err = e; }
    check('CLI-50', 'نبود Migration گردش، خطای صریح می‌دهد و fallback محلی ندارد',
      err && err.code === 'FINORA_VOUCHER_WORKFLOW_NOT_APPLIED', err && err.code);
  }
  {
    let called = false, err = null;
    const w = makeWindow(async () => { called = true; return { data: { ok: true, to: 'reversed' }, error: null }; });
    try { await w.FinoraPostingEngine.transitionVoucher('JV-WF-5', 'reverse', '   '); } catch (e) { err = e; }
    check('CLI-51', 'برگشت بدون دلیل پیش از شبکه رد می‌شود',
      err && err.code === 'FINORA_REVERSAL_REASON_REQUIRED' && !called, err && err.code);
  }
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, voucherId: 'JV-WF-6', to: 'draft', sourceReset: true, snapshotBytes: 120 }, error: null };
    });
    const out = await w.FinoraPostingEngine.returnVoucherToDraft('JV-WF-6', 'اصلاح در حالت آزمون');
    check('CLI-52', 'بازگشایی به RPC اختصاصی و دلیل اجباری متصل است',
      captured.fn === 'finora_voucher_return_to_draft'
        && captured.args.p_voucher_id === 'JV-WF-6'
        && captured.args.p_reason === 'اصلاح در حالت آزمون'
        && out.to === 'draft');
  }
  {
    let called = false, err = null;
    const w = makeWindow(async () => { called = true; return { data: { ok: true }, error: null }; });
    try { await w.FinoraPostingEngine.returnVoucherToDraft('JV-WF-7', '   '); } catch (e) { err = e; }
    check('CLI-53', 'بازگشایی بدون دلیل رد می‌شود', err && err.code === 'FINORA_REASON_REQUIRED' && !called);
  }
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, deleted: 'JV-WF-8', sourceReset: true, snapshotBytes: 100 }, error: null };
    });
    const out = await w.FinoraPostingEngine.deleteVoucherDirect('JV-WF-8', 'حذف پیش‌نویس آزمایشی');
    check('CLI-54', 'حذف مستقیم فقط از RPC اختصاصی و با دلیل انجام می‌شود',
      captured.fn === 'finora_voucher_direct_delete'
        && captured.args.p_voucher_id === 'JV-WF-8'
        && captured.args.p_reason === 'حذف پیش‌نویس آزمایشی'
        && out.deleted === 'JV-WF-8');
  }
  {
    const w = makeWindow(async () => ({ data: null, error: {
      message: 'Could not find the function public.finora_voucher_direct_delete(p_reason) in the schema cache',
      code: 'PGRST202'
    }}));
    let err = null;
    try { await w.FinoraPostingEngine.deleteVoucherDirect('JV-WF-9', 'حذف آزمایشی'); } catch (e) { err = e; }
    check('CLI-55', 'نبود RPC حذف، صریح گزارش می‌شود',
      err && err.code === 'FINORA_VOUCHER_DELETE_NOT_APPLIED', err && err.code);
  }


  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, deleted: 'JV-WF-11', from: 'draft', linesDeleted: 2 }, error: null };
    });
    const out = await w.FinoraPostingEngine.deleteVoucher('JV-WF-11', 'حذف پیش‌نویس');
    check('CLI-57', 'حذف عادی پیش‌نویس به RPC ممیزی‌شده و مستقل از test mode متصل است',
      captured.fn === 'finora_voucher_delete'
        && captured.args.p_voucher_id === 'JV-WF-11'
        && captured.args.p_reason === 'حذف پیش‌نویس'
        && out.deleted === 'JV-WF-11');
  }
  {
    const w = makeWindow(async () => ({ data: null, error: {
      message: 'Could not find the function public.finora_voucher_delete(p_reason) in the schema cache',
      code: 'PGRST202'
    }}));
    let err = null;
    try { await w.FinoraPostingEngine.deleteVoucher('JV-WF-12', 'حذف پیش‌نویس'); } catch (e) { err = e; }
    check('CLI-58', 'نبود RPC حذف عادی fail-closed است', err && err.code === 'FINORA_VOUCHER_DELETE_NOT_APPLIED');
  }
  {
    let captured = null;
    const w = makeWindow(async (fn, args) => {
      captured = { fn, args };
      return { data: { ok: true, from: 'rejected', to: 'draft' }, error: null };
    });
    const out = await w.FinoraPostingEngine.transitionVoucher('JV-WF-10', 'return_to_draft', 'برای اصلاح');
    check('CLI-56', 'پس‌گرفتن سند ردشده از دروازهٔ انتقال و با اختیار create/configure انجام می‌شود',
      captured.fn === 'finora_voucher_transition'
        && captured.args.p_voucher_id === 'JV-WF-10'
        && captured.args.p_action === 'return_to_draft'
        && out.to === 'draft');
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
  if (failed.length) {
    console.log('FAILED: ' + failed.map((f) => f.id).join(', '));
    process.exit(1);
  }
}

main().catch((e) => { console.log('HARNESS_ERROR: ' + (e && e.message)); process.exit(2); });
