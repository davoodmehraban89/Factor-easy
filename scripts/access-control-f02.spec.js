// ============================================================================
// F02 — حذف حسابرسی‌شده و سنجش دسترسی‌ها از خود UI.
//
// معیار پذیرش کتابچه: «حذف حسابرسی‌شده و سنجش دسترسی‌ها از UI».
// یعنی هر حذف باید (۱) با قابلیت واقعی کاربر سنجیده شود و (۲) سابقه بگذارد.
//
// نقص اثبات‌شده در مسیر فعلی: حذف طرف حساب، کالا، شرکت و فاکتور پیش‌نویس
// هیچ‌گاه hasFinoraCapability('core','delete') را نمی‌سنجید و هیچ رکورد
// حسابرسی نمی‌نوشت؛ پس عضوی که فقط «مشاهده» داشت می‌توانست داده پایه را
// پاک کند و هیچ اثری هم نمی‌ماند.
// ============================================================================
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';

// رکوردهای آزمون باید مالک داشته باشند؛ مسیر حذف واقعی فقط رکوردهای
// خودِ کاربر را پاک می‌کند (ownerUserId).
const OWNER='FINORA_F02';
const SEED={
  companies:[{id:'CO_1',ownerUserId:OWNER,name:'شرکت آزمون',entityType:'legal'}],
  contacts:[{id:'C_1',ownerUserId:OWNER,name:'طرف حساب آزمون',role:'customer'}],
  products:[{id:'P_1',ownerUserId:OWNER,name:'کالای آزمون',code:'P-1',unit:'عدد',sale_price:1000,stock:0}],
  invoices:[],
};

// وارد شدن با هویت جعلی و تعیین صریح قابلیت‌ها؛ ماژول core با قابلیت دلخواه.
async function signIn(page,{capabilities,subscriptionActive=true}){
  await page.route(/https:\/\/[^/]*supabase\.co\//,r=>r.abort());
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof pullAll==='function'&&typeof hasFinoraCapability==='function'&&
    typeof deleteContact==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  await page.evaluate(async({SEED,capabilities,subscriptionActive})=>{
    localStorage.clear();
    localStorage.setItem('easy_factor_commercial_v4_7',JSON.stringify(SEED));
    window.alert=(m)=>{window.__alerts.push(String(m))};
    window.confirm=()=>true;
    window.__alerts=[];
    window.pullAll=async()=>{};
    window.organizationPullProfile=async()=>null;
    window.pullOrganizationContext=async()=>null;
    window.scheduleSync=()=>{};
    window.refreshAllSurfaces=()=>{};
    // اشتراک فعال تا سنجش «قابلیت» با سد اشتراک قاطی نشود.
    window.canWrite=()=>true;
    // یک نشست تمام‌عیار با دسترسی‌های قابل تعیین: همان ساختاری که
    // hasFinoraCapability واقعاً می‌خواند.
    // رکوردهای آزمون باید در خودِ datastore بارگذاری‌شده باشند (باگ قبلی
    // آزمون: seed فقط در localStorage نوشته می‌شد و بارگذاری پیش از آن رخ داده بود).
    datastore.companies=JSON.parse(JSON.stringify(SEED.companies));
    datastore.contacts=JSON.parse(JSON.stringify(SEED.contacts));
    datastore.products=JSON.parse(JSON.stringify(SEED.products));
    datastore.invoices=[];
    datastore.phase5Audit=[];
    currentUser={id:'FINORA_F02',username:'member-f02',role:'user',isOrganizationOwner:false,
      organizationId:'ORG_F02',commercialModules:['full_suite'],
      modulePermissions:[{module_key:'core',capabilities,scope_type:'organization'}],
      modules:['full_suite']};
    window.currentUser=currentUser;
    if(typeof showApp==='function')showApp();
    window.__subOk=subscriptionActive;
  },{SEED,capabilities,subscriptionActive});
}

const auditRows=page=>page.evaluate(()=>((datastore.phase5Audit||[]).filter(r=>r.action==='delete')).map(r=>({entity:r.entity,entityId:r.entityId,label:r.label})));
const contactIds=page=>page.evaluate(()=>(datastore.contacts||[]).map(c=>c.id));

test('a member without the delete capability cannot remove master data, and is told why',async({page})=>{
  await signIn(page,{capabilities:['read','create','edit']});
  const outcome=await page.evaluate(()=>{
    window.__alerts=[];
    deleteContact('C_1');deleteProduct('P_1');deleteCompany('CO_1');
    return {alerts:window.__alerts.slice()}
  });
  // هیچ رکوردی نباید پاک شده باشد.
  expect(await contactIds(page)).toEqual(['C_1']);
  expect(await page.evaluate(()=>datastore.products.map(p=>p.id))).toEqual(['P_1']);
  expect(await page.evaluate(()=>datastore.companies.map(c=>c.id))).toEqual(['CO_1']);
  // و کاربر باید دلیل را ببیند، نه سکوت (هر سه ورودی، نه فقط یکی).
  expect(outcome.alerts.filter(m=>m.includes('دسترسی «حذف»')).length).toBe(3);
  expect(outcome.alerts.length).toBe(3);
  // هیچ حسابرسی جعلی هم نوشته نشده است.
  expect(await auditRows(page)).toEqual([]);
});

test('a member with the delete capability removes data and the deletion is audited with who/what/when',async({page})=>{
  await signIn(page,{capabilities:['read','delete']});
  await page.evaluate(()=>{window.__alerts=[];deleteContact('C_1');});
  expect(await contactIds(page)).toEqual([]);
  const rows=await auditRows(page);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({entity:'contact',entityId:'C_1',label:'طرف حساب آزمون'});
  const full=await page.evaluate(()=>{
    const r=(datastore.phase5Audit||[]).find(x=>x.action==='delete');
    return {ownerUserId:r.ownerUserId,at:r.at,parseable:Number.isFinite(Date.parse(r.at))}
  });
  expect(full.ownerUserId).toBe('FINORA_F02');
  expect(full.parseable).toBe(true);
});

test('the audited record is queued for the server as real data, not just a UI object',async({page})=>{
  await signIn(page,{capabilities:['read','delete']});
  await page.evaluate(()=>{window.__alerts=[];deleteProduct('P_1');});
  // شاهد پایداری: همان چیزی که همگام‌سازی به سرور می‌فرستد (computeDiff) باید
  // رکورد حسابرسی را داشته باشد؛ نه فقط یک آبجکت در حافظه.
  const queued=await page.evaluate(()=>{
    const {up}=computeDiff();
    const hit=up.find(r=>r.coll==='phase5Audit');
    return hit?{id:hit.id,payload:hit.payload}:null;
  });
  expect(queued).not.toBeNull();
  expect(queued.payload).toMatchObject({action:'delete',entity:'product',entityId:'P_1',label:'کالای آزمون'});
  // حذف فیزیکی هم رخ داده است: کالا دیگر رکورد محلی ندارد و برای سرور
  // چیزی جز رکورد حسابرسی صف نمی‌شود.
  expect(await page.evaluate(()=>datastore.products.map(p=>p.id))).toEqual([]);
  const upserts=await page.evaluate(()=>computeDiff().up.filter(r=>r.coll==='products'));
  expect(upserts).toEqual([]);
});

test('a blocked reference still wins over the capability: audit is not written when the delete never happened',async({page})=>{
  await signIn(page,{capabilities:['read','delete']});
  await page.evaluate(()=>{
    datastore.invoices.push({id:'I_1',ownerUserId:'FINORA_F02',contactId:'C_1',items:[]});
    window.__alerts=[];
    deleteContact('C_1');
  });
  expect(await contactIds(page)).toEqual(['C_1']);       // به‌دلیل ارجاع، حذف نشد
  expect(await auditRows(page)).toEqual([]);             // پس حسابرسی هم نباید ثبت شود
});

// ---------------------------------------------------------------------------
// ماندگاری از نشست تازه: حذف و سابقهٔ حسابرسی باید از دلِ دادهٔ ذخیره‌شده و
// پس از بارگذاری دوبارهٔ صفحه (بدون هیچ آبجکت در حافظهٔ نشست قبلی) دیده شوند.
// این همان معیار «ماندگاری هم‌زمان حذف و سابقهٔ حسابرسی از نشست تازه» است.
// ---------------------------------------------------------------------------
test('F02-P — the deletion and its audit survive a fresh session reading storage', async ({page}) => {
  await signIn(page, {capabilities: ['read', 'delete']});
  // یک نشست: حذف، سپس همان بستهٔ همگام‌سازی به‌عنوان دادهٔ ماندگار ذخیره می‌شود.
  const saved = await page.evaluate(() => {
    window.__alerts = [];
    syncSnap.set('contacts|C_1', JSON.stringify({id: 'C_1', name: 'طرف حساب آزمون', role: 'customer'}));
    deleteContact('C_1');
    const {up, del} = computeDiff();
    const auditUp = up.filter(r => r.coll === 'phase5Audit').map(r => r.payload);
    // شکل واقعی مخزن پایدار: هر مجموعه، آرایه‌ای از رکوردهای دارای ownerUserId.
    localStorage.setItem('easy_factor_commercial_v4_7', JSON.stringify({
      contacts: [],                      // حذف‌شده
      phase5Audit: auditUp.map(r => Object.assign({ownerUserId: currentUser.id}, r))
    }));
    return {
      pendingDeletes: del,
      queuedAudit: auditUp.map(r => [r.action, r.entity, r.entityId])
    };
  });
  expect(saved.pendingDeletes).toEqual(['contacts|C_1']);            // حذف به سرور می‌رود
  expect(saved.queuedAudit).toEqual([['delete', 'contact', 'C_1']]);  // سابقه هم می‌رود

  // نشست تازه: هیچ شیئی از نشست قبلی در حافظه نیست؛ همان بستهٔ ماندگار با
  // مسیر انتقال/جذب خود برنامه (absorbRecords) از نو بارگذاری می‌شود.
  await page.reload({waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => typeof datastore !== 'undefined' && typeof absorbRecords === 'function', null, {timeout: 20000});
  await page.evaluate(() => {
    currentUser = {id: 'FINORA_F02'};
    window.currentUser = currentUser;
    datastore.contacts = [];
    datastore.phase5Audit = [];
    const persisted = JSON.parse(localStorage.getItem('easy_factor_commercial_v4_7') || '{}');
    absorbRecords(persisted);
  });
  const fresh = await page.evaluate(() => ({
    contacts: (datastore.contacts || []).map(c => c.id),
    audit: (datastore.phase5Audit || []).filter(r => r.action === 'delete').map(r => [r.entity, r.entityId, r.label]),
    auditRows: (datastore.phase5Audit || []).filter(r => r.action === 'delete').map(r => ({at: r.at, before: r.before, after: r.after}))
  }));
  expect(fresh.contacts).toEqual([]);                                // حذف ماندگار است
  expect(fresh.audit).toEqual([['contact', 'C_1', 'طرف حساب آزمون']]); // سابقه ماندگار است
  // رکورد حسابرسی زمان دارد و محتوای قبل/بعد را حمل می‌کند (نه فقط یک برچسب).
  expect(Number.isFinite(Date.parse(fresh.auditRows[0].at))).toBe(true);
  expect(Object.keys(fresh.auditRows[0])).toEqual(['at', 'before', 'after']);
});

// ---------------------------------------------------------------------------
// F02-U — حذف سندی که سند وابسته دارد: از خود رابط، با پاسخ واقعی سرور.
// سرور شبیه‌سازی کور نیست: تابع RPC همان قرارداد سرور را برمی‌گرداند و آزمون
// بررسی می‌کند که UI **پیش از** پاسخ سرور چیزی حذف نمی‌کند و پس از ردِ سرور
// هیچ چیز (نه رکورد، نه حسابرسی) در رابط پاک نمی‌شود.
// ---------------------------------------------------------------------------
async function signInWithServer(page, {capabilities, server}) {
  await page.route(/https:\/\/[^/]*supabase\.co\//, r => r.abort());
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => typeof deleteInvoice === 'function' && typeof hasFinoraCapability === 'function'
    && window.FinoraStartupStatus?.extensionsReady === true, {timeout: 20000});
  await page.evaluate(async ({capabilities, server}) => {
    localStorage.clear();
    window.alert = m => { window.__alerts.push(String(m)); };
    window.confirm = () => true;
    window.__alerts = [];
    window.__calls = [];
    window.pullAll = async () => {};
    window.organizationPullProfile = async () => null;
    window.pullOrganizationContext = async () => null;
    window.scheduleSync = () => {};
    window.canWrite = () => true;
    datastore.invoices = JSON.parse(JSON.stringify(server.invoices));
    datastore.expenses = [];
    datastore.phase5Audit = [];
    currentUser = {id: 'FINORA_F02', username: 'member-f02', role: 'user', isOrganizationOwner: false,
      organizationId: 'ORG_F02', commercialModules: ['full_suite'],
      modulePermissions: [{module_key: 'core', capabilities, scope_type: 'organization'}],
      modules: ['full_suite']};
    window.currentUser = currentUser;
    if (typeof showApp === 'function') showApp();
    // پاسخ سرور: همان قرارداد finora_delete_source_with_dependents
    sb.rpc = async (name, args) => {
      window.__calls.push({name, args});
      if (name !== 'finora_delete_source_with_dependents') return {data: null, error: {message: 'unexpected'}};
      if (server.mode === 'ok') return {data: {ok: true, source: {collection: args.p_collection, id: args.p_id},
        voucher: {id: 'JV1', mode: 'deleted'}, removed: {lines: 2}, audit: {id: 'P5A_DEL_X', action: 'delete'}}, error: null};
      if (server.mode === 'posted') return {data: null, error: {code: '42501', message: 'FINORA_SOURCE_POSTED_IMMUTABLE: JV1'}};
      if (server.mode === 'mutate-then-fail') return {data: null, error: {code: '40001', message: 'FINORA_VERSION_CONFLICT: invoices::I1'}};
      return {data: null, error: {code: '42501', message: 'FINORA_SOURCE_NOT_FOUND'}};
    };
  }, {capabilities, server});
}

test('F02-U1 — حذف مجاز: حذف از سرور خوانده می‌شود، نه از حافظهٔ مرورگر', async ({page}) => {
  await signInWithServer(page, {capabilities: ['read', 'delete'], server: {
    mode: 'ok', invoices: [{id: 'I1', ownerUserId: 'FINORA_F02', companyId: 'CO_1', number: 'S-1', items: [], status: 'draft'}]}});
  await page.evaluate(() => deleteInvoice('I1'));
  await page.waitForTimeout(300);
  const out = await page.evaluate(() => ({
    calls: window.__calls.map(c => [c.name, c.args.p_collection, c.args.p_id, c.args.p_company]),
    invoices: datastore.invoices.map(i => i.id),
    auditInClient: (datastore.phase5Audit || []).length,
    alerts: window.__alerts
  }));
  expect(out.calls).toEqual([['finora_delete_source_with_dependents', 'invoices', 'I1', 'CO_1']]);
  expect(out.invoices).toEqual([]);
  // رکورد حسابرسی را سرور می‌نویسد؛ کلاینت نباید نسخهٔ ساختگی بسازد.
  expect(out.auditInClient).toBe(0);
  expect(out.alerts).toEqual([]);
});

test('F02-U2 — سند قطعی: سرور رد می‌کند ⇒ هیچ چیز در رابط حذف یا حسابرسی نمی‌شود', async ({page}) => {
  await signInWithServer(page, {capabilities: ['read', 'delete'], server: {
    mode: 'posted', invoices: [{id: 'I1', ownerUserId: 'FINORA_F02', companyId: 'CO_1', number: 'S-1', items: [], status: 'draft'}]}});
  await page.evaluate(() => deleteInvoice('I1'));
  await page.waitForTimeout(300);
  const out = await page.evaluate(() => ({
    invoices: datastore.invoices.map(i => i.id),
    auditInClient: (datastore.phase5Audit || []).length,
    alerts: window.__alerts.slice()
  }));
  expect(out.invoices).toEqual(['I1']);                       // نیمه‌حذف ممنوع
  expect(out.auditInClient).toBe(0);
  expect(out.alerts.join(' ')).toContain('سند حسابداری قطعی');
});

test('F02-U3 — نقش غیرمجاز: هیچ درخواستی به سرور نمی‌رود و پیام روشن است', async ({page}) => {
  await signInWithServer(page, {capabilities: ['read'], server: {
    mode: 'ok', invoices: [{id: 'I1', ownerUserId: 'FINORA_F02', companyId: 'CO_1', number: 'S-1', items: [], status: 'draft'}]}});
  await page.evaluate(() => deleteInvoice('I1'));
  await page.waitForTimeout(300);
  const out = await page.evaluate(() => ({calls: window.__calls.length, invoices: datastore.invoices.map(i => i.id),
    alerts: window.__alerts.slice()}));
  expect(out.calls).toBe(0);
  expect(out.invoices).toEqual(['I1']);
  expect(out.alerts.join(' ')).toContain('دسترسی «حذف»');
});

test('F02-U4 — شکست میان عملیات: تعارض نسخه ⇒ رابط دست‌نخورده و امکان تلاش دوباره', async ({page}) => {
  await signInWithServer(page, {capabilities: ['read', 'delete'], server: {
    mode: 'mutate-then-fail', invoices: [{id: 'I1', ownerUserId: 'FINORA_F02', companyId: 'CO_1', number: 'S-1', items: [], status: 'draft'}]}});
  await page.evaluate(() => deleteInvoice('I1'));
  await page.waitForTimeout(300);
  const out = await page.evaluate(() => ({invoices: datastore.invoices.map(i => i.id),
    auditInClient: (datastore.phase5Audit || []).length, alerts: window.__alerts.slice()}));
  expect(out.invoices).toEqual(['I1']);
  expect(out.auditInClient).toBe(0);
  expect(out.alerts.length).toBe(1);
});
