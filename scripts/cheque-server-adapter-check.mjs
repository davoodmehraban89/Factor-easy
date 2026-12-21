// آزمون قرارداد آداپتر چک (js/cheque-server-adapter.js) — ADR-018.
// هدف: اثبات اینکه کلاینت دیگر وضعیت را نمی‌نویسد و فقط مسیر مجاز سرور را صدا می‌زند.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = process.cwd();
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({ id, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + detail : ''}`);
};

// شبیه‌ساز موتور: همان قراردادی که posting-engine-client.js می‌دهد
function makeWindow(opts = {}) {
  const calls = [];
  const engine = {
    chequeTransitionAllowed: (from, to, dir) => {
      const g = {
        registered: ['deposited', 'cleared', 'cancelled', 'endorsed'],
        deposited: ['cleared', 'bounced', 'cancelled'],
        bounced: ['returned', 'redeposited'],
        redeposited: ['cleared', 'bounced'],
        cleared: ['settled'],
        endorsed: ['cleared', 'bounced'],
      };
      // همان محدودیت جهت که سرور دارد — وگرنه گیت بالا را نمی‌گیرد
      const dirOk = (to !== 'deposited' && to !== 'endorsed') || dir === 'received';
      return dirOk && (g[from] || []).includes(to);
    },
    chequeTransition: async (input) => {
      calls.push(input);
      if (opts.throwOnTransition) throw new Error(opts.throwOnTransition);
      return opts.transitionResult || { ok: true, toStatus: input.to, voucherId: 'V1' };
    },
  };
  const sandbox = { console };
  sandbox.window = sandbox;
  if (!opts.noEngine) sandbox.FinoraPostingEngine = engine;
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(root, 'js', 'cheque-server-adapter.js'), 'utf8');
  new vm.Script(src, { filename: 'js/cheque-server-adapter.js' }).runInContext(sandbox);
  return { sandbox, calls };
}

const goodForm = { direction: 'inbound', sayad_id: '123', amount: 500000, bank: 'ملت', due_date: '1405/08/01' };

async function main() {
  // CLQ-01: چک تازه همیشه registered متولد می‌شود، حتی اگر فرم وضعیت دیگری بدهد
  {
    const { sandbox } = makeWindow();
    const rec = sandbox.FinoraChequeAdapter.initialChequeRecord(Object.assign({}, goodForm, { status: 'cancelled' }));
    check('CLQ-01', 'چک تازه همیشه registered متولد می‌شود (وضعیت فرم نادیده گرفته می‌شود)',
      rec.status === 'registered', 'status=' + rec.status);
  }

  // CLQ-01b: نگاشت جهت — جهت رابط کاربری باید به واژگان سرور ترجمه شود
  {
    const { sandbox } = makeWindow();
    const adp = sandbox.FinoraChequeAdapter;
    const map = { inbound: 'received', outbound: 'paid', received: 'received', paid: 'paid', '': '', junk: '' };
    const bad = Object.keys(map).filter((k) => adp.toServerDirection(k) !== map[k]);
    check('CLQ-01b', 'جهت inbound/outbound به received/paid سرور نگاشت می‌شود',
      bad.length === 0, bad.length ? 'wrong: ' + bad.join(',') : 'all ok');
  }

  // CLQ-01c: با جهت inbound، دکمهٔ «خواباندن» باید مجاز باشد (باگ واقعی: رد می‌شد)
  {
    const { sandbox } = makeWindow();
    const adp = sandbox.FinoraChequeAdapter;
    const ok = adp.canChangeStatus('registered', 'deposited', 'inbound');
    const deniedOutbound = adp.canChangeStatus('registered', 'deposited', 'outbound');
    check('CLQ-01c', 'خواباندن برای چک دریافتی مجاز و برای پرداختی نامجاز است',
      ok === true && deniedOutbound === false, 'inbound=' + ok + ' outbound=' + deniedOutbound);
  }

  // CLQ-02: ورودی نامعتبر رد می‌شود
  {
    const { sandbox } = makeWindow();
    const adp = sandbox.FinoraChequeAdapter;
    let a = false, b = false;
    try { adp.initialChequeRecord(Object.assign({}, goodForm, { amount: 0 })); } catch (e) { a = /INPUT_INVALID/.test(e.message); }
    try { adp.initialChequeRecord(Object.assign({}, goodForm, { sayad_id: '' })); } catch (e) { b = /INPUT_INVALID/.test(e.message); }
    check('CLQ-02', 'مبلغ صفر و شناسهٔ صیادی خالی رد می‌شوند', a && b, 'amount=' + a + ' sayad=' + b);
  }

  // CLQ-03: تغییر وضعیت فقط موتور سرور را صدا می‌زند
  {
    const { sandbox, calls } = makeWindow();
    await sandbox.FinoraChequeAdapter.changeChequeStatus('CHQ1', 'deposited', { from: 'registered', direction: 'inbound', reason: 'x' });
    check('CLQ-03', 'تغییر وضعیت از مسیر سرور (chequeTransition) انجام می‌شود',
      calls.length === 1 && calls[0].chequeId === 'CHQ1' && calls[0].from === 'registered' && calls[0].to === 'deposited' && calls[0].direction === 'received',
      JSON.stringify(calls[0]));
  }

  // CLQ-04: نبود موتور = خطای صریح، نه نوشتن محلی
  {
    const { sandbox } = makeWindow({ noEngine: true });
    let code = '';
    try { await sandbox.FinoraChequeAdapter.changeChequeStatus('CHQ1', 'deposited', { from: 'registered', direction: 'inbound' }); }
    catch (e) { code = (String(e.message).match(/FINORA_[A-Z_]+/) || [''])[0]; }
    check('CLQ-04', 'نبود موتور، خطای صریح می‌دهد (نوشتن محلی جایگزین نمی‌شود)',
      code === 'FINORA_ENGINE_UNAVAILABLE', code);
  }

  // CLQ-05: خطای سرور به بیرون منتقل می‌شود، پنهان نمی‌شود
  {
    const { sandbox } = makeWindow({ throwOnTransition: 'FINORA_CHEQUE_TERMINAL_STATE: settled' });
    let code = '';
    try { await sandbox.FinoraChequeAdapter.changeChequeStatus('CHQ1', 'deposited', { from: 'registered', direction: 'inbound' }); }
    catch (e) { code = (String(e.message).match(/FINORA_[A-Z_]+/) || [''])[0]; }
    check('CLQ-05', 'خطای سرور بلند می‌شود، نه بلعیده', code === 'FINORA_CHEQUE_TERMINAL_STATE', code);
  }

  // CLQ-06: پاسخ ok:false سرور، موفقیت تلقی نمی‌شود
  {
    const { sandbox } = makeWindow({ transitionResult: { ok: false } });
    let failed = false;
    try { await sandbox.FinoraChequeAdapter.changeChequeStatus('CHQ1', 'deposited', { from: 'registered', direction: 'inbound' }); }
    catch (e) { failed = /TRANSITION_FAILED/.test(e.message); }
    check('CLQ-06', 'پاسخ ok:false سرور، موفقیت تلقی نمی‌شود', failed, String(failed));
  }

  // CLQ-07: پیش‌بینی محلی از گراف سرور می‌آید و «نمی‌دانم» را «مجاز» نمی‌خواند
  {
    const { sandbox } = makeWindow();
    const adp = sandbox.FinoraChequeAdapter;
    const allowed = adp.canChangeStatus('registered', 'cleared', 'inbound');
    const denied = adp.canChangeStatus('settled', 'registered', 'inbound');
    const { sandbox: noEng } = makeWindow({ noEngine: true });
    const unknown = noEng.FinoraChequeAdapter.canChangeStatus('registered', 'deposited', 'inbound');
    check('CLQ-07', 'پیش‌بینی محلی درست است و بدون موتور «مجاز» نمی‌گوید',
      allowed === true && denied === false && unknown === false,
      'allowed=' + allowed + ' denied=' + denied + ' unknown=' + unknown);
  }

  // CLQ-08: چک تعیین‌تکلیف‌شده قابل ویرایش نیست
  {
    const { sandbox } = makeWindow();
    const adp = sandbox.FinoraChequeAdapter;
    let blocked = false;
    try { adp.applyEditableFields({ status: 'cleared' }, goodForm); } catch (e) { blocked = /LOCKED/.test(e.message); }
    const editable = adp.isChequeEditable('registered') && !adp.isChequeEditable('cleared') && !adp.isChequeEditable('settled');
    check('CLQ-08', 'چک تعیین‌تکلیف‌شده قابل بازنویسی نیست', blocked && editable, 'blocked=' + blocked);
  }

  // CLQ-09: ویرایش فیلدها، وضعیت را تغییر نمی‌دهد
  {
    const { sandbox } = makeWindow();
    const out = sandbox.FinoraChequeAdapter.applyEditableFields(
      { id: 'C1', status: 'registered', bank: 'قدیم' },
      { bank: 'جدید', status: 'cancelled' });
    check('CLQ-09', 'ویرایش فیلدها وضعیت را دست نمی‌زند (status از فرم گرفته نمی‌شود)',
      out.bank === 'جدید' && out.status === 'registered', 'bank=' + out.bank + ' status=' + out.status);
  }

  // CLQ-10: در کد اجرایی کلاینت، هیچ نوشتن مستقیم وضعیت از dropdown نمانده
  {
    const ops = fs.readFileSync(path.join(root, 'js', 'operations.js'), 'utf8');
    const fn = ops.slice(ops.indexOf('window.commitSaveCheque'), ops.indexOf('window.changeChequeStatus'));
    const leaksStatus = /status:\s*\$\(\s*['"]chq-status-input['"]\s*\)/.test(fn)
      || /chq-status-input['"]\s*\)\.value/.test(fn.replace(/resetCheque/g, ''));
    const usesAdapter = /FinoraChequeAdapter/.test(fn);
    check('CLQ-10', 'commitSaveCheque وضعیت را از dropdown نمی‌خواند و از آداپتر استفاده می‌کند',
      !leaksStatus && usesAdapter, 'leak=' + leaksStatus + ' adapter=' + usesAdapter);
  }

  // CLQ-11b: جدول دکمه‌های UI با گراف سرور هم‌خوان است
  // (اگر رابط کاربری انتقالی پیشنهاد دهد که سرور رد می‌کند، کاربر پیام خطا می‌گیرد
  //  و گمان می‌کند برنامه خراب است — این گیت جلوی آن را می‌گیرد)
  {
    const ops = fs.readFileSync(path.join(root, 'js', 'operations.js'), 'utf8');
    const block = ops.slice(ops.indexOf('const CHEQUE_NEXT'), ops.indexOf('function chequeEventButtons'));
    const pairs = [...block.matchAll(/^\s*(\w+):\s*\[([^\]]+)\]/gm)].map((m) => ({
      from: m[1],
      to: m[2].split(',').map((x) => x.trim().replace(/['"\s]/g, '')).filter(Boolean),
    }));
    const serverGraph = {
      registered: ['deposited', 'cleared', 'cancelled', 'endorsed'],
      deposited: ['cleared', 'bounced', 'cancelled'],
      bounced: ['returned', 'redeposited'],
      redeposited: ['cleared', 'bounced'],
      cleared: ['settled'],
      endorsed: ['cleared', 'bounced'],
    };
    const bogus = [];
    for (const p of pairs) {
      if (!serverGraph[p.from]) { bogus.push(p.from + ' (وضعیت ناشناخته)'); continue; }
      for (const to of p.to) {
        if (!serverGraph[p.from].includes(to)) bogus.push(p.from + '→' + to);
      }
    }
    const missing = [];
    for (const from of Object.keys(serverGraph)) {
      const ui = (pairs.find((x) => x.from === from) || {to: []}).to.slice().sort().join(',');
      if (ui !== serverGraph[from].slice().sort().join(',')) missing.push(from);
    }
    check('CLQ-11b', 'دکمه‌های رابط کاربری دقیقاً همان انتقال‌های مجاز سرور را نشان می‌دهند',
      bogus.length === 0 && missing.length === 0,
      'bogus=' + bogus.join('|') + ' mismatch=' + missing.join('|'));
  }

  // CLQ-11c: انتقال‌هایی که دلیل می‌خواهند در UI هم دلیل می‌گیرند
  {
    const ops = fs.readFileSync(path.join(root, 'js', 'operations.js'), 'utf8');
    const must = ['bounced', 'cancelled', 'returned', 'redeposited'];
    const declared = (ops.match(/CHEQUE_NEEDS_REASON\s*=\s*\[([^\]]+)\]/) || [, ''])[1]
      .split(',').map((x) => x.trim().replace(/['"\s]/g, '')).filter(Boolean);
    const missing = must.filter((m) => !declared.includes(m));
    const prompts = /prompt\(/.test(ops.slice(ops.indexOf('requestChequeEvent'), ops.indexOf('window.renderCheques')));
    check('CLQ-11c', 'ابطال/برگشت/عودت در UI دلیل اجباری می‌گیرند',
      missing.length === 0 && prompts, 'missing=' + missing.join(',') + ' prompt=' + prompts);
  }

  // CLQ-11d: تاریخچه خواندنی است و مسیر ویرایش/حذف رویداد در UI نیست
  {
    const ops = fs.readFileSync(path.join(root, 'js', 'operations.js'), 'utf8');
    const reads = /renderChequeHistory/.test(ops) && /openChequeHistory/.test(ops);
    const edits = /(update|delete)\s+public\.finora_cheque_events/i.test(ops);
    check('CLQ-11d', 'تاریخچهٔ چک نمایش داده می‌شود و UI مسیر ویرایش/حذف رویداد ندارد',
      reads && !edits, 'reads=' + reads + ' editPath=' + edits);
  }

  // CLQ-11e: تاریخچه از سرور خوانده می‌شود و منبع نمایش صادقانه اعلام می‌شود
  {
    const ops = fs.readFileSync(path.join(root, 'js', 'operations.js'), 'utf8');
    const readsServer = /from\(\s*'finora_cheque_events'\s*\)/.test(ops);
    const declaresSource = /منبع: سرور/.test(ops) && /در دسترس نیست/.test(ops);
    const fallsBack = /mirror/.test(ops);
    check('CLQ-11e', 'تاریخچه از سرور خوانده می‌شود، بازگشت به آینه دارد و منبع را اعلام می‌کند',
      readsServer && declaresSource && fallsBack,
      'server=' + readsServer + ' source=' + declaresSource + ' fallback=' + fallsBack);
  }

  // CLQ-11: dropdown وضعیت در HTML غیرفعال است و ادعای درست دارد
  {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const m = html.match(/<select id="chq-status-input"[^>]*>/);
    const disabled = !!m && /\bdisabled\b/.test(m[0]);
    check('CLQ-11', 'فهرست وضعیت در فرم غیرفعال است (کاربر گمان نمی‌کند می‌تواند وضعیت بگذارد)',
      disabled, m ? m[0].slice(0, 60) : 'not found');
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n================ SUMMARY ================`);
  console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
  if (failed.length) failed.forEach((f) => console.log(' - ' + f.id));
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.log('HARNESS_ERROR: ' + e.message); process.exit(2); });
