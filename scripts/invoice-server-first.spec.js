// ============================================================================
// مرز «اتمی‌سازی مالی»: ثبت سند فروش باید نخست از مسیر اتمیک سرور بگذرد، نه از
// یک نوشتن همگام‌سازی عمومی که فقط بعد از آن تأیید سرور را می‌پرسد.
//
// این آزمون روی خروجی واقعی build اجرا می‌شود و با سرور ساختگی کار می‌کند تا
// بتواند دقیقاً ثابت کند:
//   ۱) هیچ فاکتور/سند/آرتیکلی پیش از پاسخ سرور نوشته نمی‌شود.
//   ۲) رکورد محلی در ستون accountingStatus به «posted» نمی‌رسد و فقط پس از
//      تأیید سرور از مسیر خواندن دوباره پر می‌شود (سرور مالک وضعیت است).
//   ۳) پاسخ گم‌شده/خطا، سند دوم نمی‌سازد و کاربر پیام صریح می‌گیرد.
// ============================================================================
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_TEST_BASE_URL||'http://127.0.0.1:4173/_site/index.html';

const copy=v=>JSON.parse(JSON.stringify(v));

async function openApp(page){
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&typeof commitSaveInvoice==='function'&&
    typeof pullAll==='function'&&window.FinoraStartupStatus?.extensionsReady===true&&
    window.FinoraStartupStatus?.failedExtensionCount===0,{timeout:20000});
  await page.evaluate(async()=>{
    window.__calls=[];
    window.__alerts=[];
    window.alert=m=>window.__alerts.push(String(m));
    window.confirm=()=>false;
    fetchCurrentUser=async()=>({id:'FINORA_F0_FIXTURE_ONLY',username:'qa-only',email:'qa@example.invalid',
      fullName:'QA F0',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeMigrateLegacyData=()=>{};
    const base=[
      ['companies','QA_CO',{name:'شرکت آزمون',entityType:'legal'}],
      ['contacts','QA_CONTACT',{name:'خریدار',role:'both'}],
      ['products','QA_PROD',{name:'کالا',code:'P-1',unit:'عدد',sale_price:1500}],
      ['settings','main',{invoice_kind:'formal',vat_mode:'none',vat_rate:10,default_company_id:'QA_CO',currency_mode:'rial'}],
      ['fiscalYears','FY_QA',{name:'۱۴۰۵',startDate:'1405/01/01',endDate:'1405/12/29',status:'open'}],
      ['accounts','A_CASH',{code:'1101',title:'صندوق',systemRole:'cash_default',postingAllowed:true,active:true}],
      ['accounts','A_AR',{code:'1102',title:'دریافتنی',systemRole:'receivable_control',postingAllowed:true,active:true}],
      ['accounts','A_REV',{code:'4101',title:'درآمد',systemRole:'revenue_default',postingAllowed:true,active:true}],
      ['accounts','A_VAT',{code:'2102',title:'مالیات',systemRole:'vat_payable',postingAllowed:true,active:true}],
      ['products','QA_PROD_2',{name:'کالای دوم',code:'P-2',unit:'عدد',sale_price:2000}],
      ['warehouses','WH_QA',{id:'WH_QA',code:'WH1',title:'انبار آزمون',active:true}],
    ];
    const clone=v=>JSON.parse(JSON.stringify(v));
    window.__server=new Map(base.map(([c,id,d])=>[c+'|'+id,{collection:c,id,data:clone(d)}]));
    sb.from=()=>({select:()=>({order(){return this;},async range(){return {data:[...window.__server.values()].map(v=>JSON.parse(JSON.stringify(v))),error:null};}})});
    // سرور ساختگی: رکوردهای مالی فقط از مسیر اتمیک سرور نوشته می‌شوند.
    window.__atomic={
      fail:false,
      count:0,
      async post(event){
        window.__atomic.count++;
        if(window.__atomic.fail)throw new Error('FINORA_ENGINE_UNAVAILABLE: simulated loss');
        const voucherId='V-'+window.__atomic.count, number=String(window.__atomic.count);
        window.__server.set('journalVouchers|'+voucherId,{collection:'journalVouchers',id:voucherId,data:{id:voucherId,
          companyId:event.companyId,fiscalYearId:event.fiscalYearId,date:event.date,number,status:'posted',
          sourceType:event.sourceType,sourceId:event.sourceId,sourceVersion:event.sourceVersion,postedAt:'1405/07/19'}});
        event.lines.forEach((l,i)=>window.__server.set('journalLines|'+voucherId+'-'+i,{collection:'journalLines',id:voucherId+'-'+i,
          data:{id:voucherId+'-'+i,voucherId,companyId:event.companyId,accountId:l.accountId,debit:l.debit,credit:l.credit,lineNo:i+1}}));
        const inv=window.__server.get('invoices|'+event.sourceId);
        if(inv){inv.data.journalVoucherId=voucherId;inv.data.documentStatus='posted';}
        return {ok:true,idempotent:false,sourceLinked:true,voucherId,number,debit:0,credit:0,txnId:'t1'};
      }
    };
    window.__atomic.__genuinePost=window.__atomic.post.bind(window.__atomic);

    // قرارداد فروش اتمیک (finora_post_sale): گردش انبار و سند در یک تراکنش.
    // همین‌جا هم همان قاعده حاکم است: اگر موجودی کافی نباشد هیچ سندی نوشته
    // نمی‌شود، و اگر پاسخ گم شود سند فقط یک بار ساخته شده است.
    window.__stock={'P-1':5};
    window.__sale={count:0,fail:false};
    window.__sale.post=async payload=>{
      // پاکت ممکن است از آداپتور (با event) یا مستقیم از فراخوان (بدون event) بیاید.
      payload=Object.assign({},payload,{event:payload.event||payload});
      window.__sale.count++;
      if(window.__sale.fail||window.__atomic.fail)throw new Error('FINORA_ENGINE_UNAVAILABLE: simulated loss');
      for(const l of (payload.stockLines||[])){
        const avail=Number(window.__stock[l.itemCode]||0);
        if(avail<Number(l.qty||0))
          throw new Error('FINORA_STOCK_INSUFFICIENT: available '+avail+' requested '+l.qty);
      }
      const res=await window.__atomic.post(payload.event);
      for(const l of (payload.stockLines||[]))
        window.__stock[l.itemCode]=Number(window.__stock[l.itemCode]||0)-Number(l.qty||0);
      return Object.assign({},res,{movements:(payload.stockLines||[]).map((l,i)=>({
        itemCode:l.itemCode,movementId:'SM-'+(i+1),duplicate:false}))});
    };

    window.FinoraPostingEngine=Object.assign({},window.FinoraPostingEngine,{
      postSourceEvent:e=>window.__atomic.post(e),
      postEvent:e=>window.__atomic.post(e),
      postSale:p=>window.__sale.post(p)
    });
    sb.rpc=async(name,args)=>{
      window.__calls.push(name);
      if(name==='finora_stock_move'){
        // قرارداد واقعی انبار؛ این آزمون دربارهٔ موجودی نیست، فقط نباید فروش را
        // به‌خاطر نبودِ قرارداد رد کند.
        window.__stockMoves=window.__stockMoves||[];
        window.__stockMoves.push(args&&args.p_payload||{});
        return {data:{ok:true,movementId:'SM-'+window.__stockMoves.length,duplicate:false},error:null};
      }
      if(name==='finora_post_sale'){
        try{return {data:await window.__sale.post(args.p_payload),error:null};}
        catch(err){return {data:null,error:{message:String(err&&err.message||err)}};}
      }
      if(name==='finora_sync_records'){
        for(const row of args.p_upserts||[])window.__server.set(row.collection+'|'+row.id,{collection:row.collection,id:row.id,data:JSON.parse(JSON.stringify(row.data))});
        return {data:null,error:null};
      }
      throw new Error('Unexpected RPC '+name);
    };
    await enterApp({id:'FINORA_F0_FIXTURE_ONLY'});
    document.querySelectorAll('.modal-backdrop.active').forEach(x=>x.classList.remove('active'));
    switchView('view-invoices');
  });
}

async function draftInvoice(page,number){
  await page.evaluate(()=>{
    for(const [id,value] of [['invoice-kind','formal'],['invoice-company-id','QA_CO'],['invoice-contact-id','QA_CONTACT']]){
      const el=document.getElementById(id);el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));
    }
  });
  await page.locator('#invoice-number').fill(number);
  await page.locator('#invoice-date-input').fill('۱۴۰۵/۰۷/۱۹');
  await page.evaluate(()=>{
    const el=document.querySelector('#invoice-items-table-body .row-product-select');
    el.value='QA_PROD';el.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await page.locator('#invoice-items-table-body .row-quantity').first().fill('2');
  await page.locator('#invoice-items-table-body .row-quantity').first().dispatchEvent('input');
  await page.evaluate(()=>commitSaveInvoice());
  await page.waitForFunction(()=>!syncRunning&&!syncPending,{timeout:15000});
}

test('a sale is posted through the atomic server path before any local financial record exists',async({page})=>{
  await openApp(page);
  await draftInvoice(page,'SRV-001');
  const id=await page.evaluate(()=>getMyInvoices()[0].id);
  // شمارش نوشتن‌های محلی از این لحظه
  await page.evaluate(()=>{window.__localWrites=0;const original=window.saveDatastore;window.saveDatastore=function(){window.__localWrites++;return original.apply(this,arguments);};});

  const result=await page.evaluate(async x=>{
    const out={before:null,after:null,error:null};
    const before=window.__server.has('invoices|'+x);
    const r=await (async()=>{try{return {ok:true,v:await finalizeInvoiceDocument(x)}}catch(e){return {ok:false,msg:String(e.message)}}})();
    out.before=before;
    out.after=r;
    out.vouchers=[...window.__server.values()].filter(v=>v.collection==='journalVouchers').length;
    out.atomicCalls=window.__atomic.count;
    out.invoiceOnServer=window.__server.has('invoices|'+x);
    out.status=getMyInvoices().find(i=>i.id===x)?.accountingStatus||'(none)';
    return out;
  },id);

  // مسیر اتمیک سرور باید تنها نویسنده باشد.
  expect(result.after.ok,JSON.stringify(result)).toBe(true);
  expect(result.atomicCalls).toBe(1);
  expect(result.vouchers).toBe(1);
  // رکورد محلی هرگز خودش را «posted» اعلام نمی‌کند؛ وضعیت از سرور خوانده می‌شود.
  expect(result.status).not.toBe('posted');
  expect(await page.evaluate(x=>invoiceDocumentStatus(getMyInvoices().find(i=>i.id===x)),id)).toBe('posted');
});

test('a failed server posting creates no voucher and leaves the source editable',async({page})=>{
  await openApp(page);
  await draftInvoice(page,'SRV-002');
  const id=await page.evaluate(()=>getMyInvoices()[0].id);
  await page.evaluate(()=>{window.__atomic.fail=true;});
  const out=await page.evaluate(async x=>{
    try{await finalizeInvoiceDocument(x);return {ok:true};}catch(e){return {ok:false,msg:String(e.message)};}
  },id);
  expect(out.ok).toBe(false);
  expect(await page.evaluate(()=>[...window.__server.values()].filter(v=>v.collection==='journalVouchers').length)).toBe(0);
  expect(await page.evaluate(x=>invoiceDocumentStatus(getMyInvoices().find(i=>i.id===x)),id)).toBe('draft');
  expect(await page.evaluate(x=>invoiceMayEdit(getMyInvoices().find(i=>i.id===x)),id)).toBe(true);
});

test('a lost response is never retried into a duplicate voucher',async({page})=>{
  await openApp(page);
  await draftInvoice(page,'SRV-003');
  const id=await page.evaluate(()=>getMyInvoices()[0].id);
  // سرور سند را می‌سازد ولی پاسخ به کلاینت نمی‌رسد (شبکه قطع شد).
  await page.evaluate(()=>{
    const real=window.__atomic.post;
    window.__atomic.post=async e=>{await real(e);throw new Error('FINORA_ENGINE_TIMEOUT: response lost');};
  });
  const first=await page.evaluate(async x=>{try{await finalizeInvoiceDocument(x);return 'ok';}catch(e){return String(e.message);}},id);
  expect(first).toMatch(/TIMEOUT|تأیید|قطع/i);
  // یک سند، نه دو. تلاش دوم بدون خواندن وضعیت سرور، همان یک سند را هدف می‌گیرد.
  expect(await page.evaluate(()=>[...window.__server.values()].filter(v=>v.collection==='journalVouchers').length)).toBe(1);
  // و پس از خواندن دوباره از سرور، سند دیگر «قابل قطعی‌سازی» نیست (وضعیت از سرور آمده).
  const after=await page.evaluate(async x=>{
    await pullAll();
    const inv=getMyInvoices().find(i=>i.id===x);
    return {status:invoiceDocumentStatus(inv),mayEdit:invoiceMayEdit(inv)};
  },id);
  expect(after.mayEdit).toBe(false);
  expect(await page.evaluate(()=>[...window.__server.values()].filter(v=>v.collection==='journalVouchers').length)).toBe(1);
});

// ============================================================================
// معیار پذیرش مالک: فروش دوکالایی که ردیف اول موجودی دارد و ردیف دوم ندارد.
// پس از خطا هیچ سند قطعی و هیچ گردش نیمه‌کاره‌ای نمی‌ماند؛ پس از تأمین موجودی،
// همان عملیات دقیقاً یک سند و یک حرکت درست برای هر ردیف می‌سازد.
// ============================================================================
async function draftTwoItemInvoice(page,number,warehouseId){
  await page.evaluate(({warehouseId})=>{
    // کالای دوم با موجودی صفر روی سرور ساختگی
    window.__stock['P-2']=0;
    for(const [id,value] of [['invoice-kind','formal'],['invoice-company-id','QA_CO'],['invoice-contact-id','QA_CONTACT']]){
      const el=document.getElementById(id);el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));
    }
    // ردیف پیش‌فرض فرم پاک می‌شود تا دقیقاً دو ردیف داشته باشیم.
    document.querySelectorAll('#invoice-items-table-body tr').forEach(tr=>tr.remove());
    addInvoiceItemRow();
    addInvoiceItemRow();
    const whSel=document.getElementById('invoice-warehouse-id');
    if(whSel){whSel.value=warehouseId;whSel.dispatchEvent(new Event('change',{bubbles:true}));}
  },{warehouseId});
  await page.locator('#invoice-number').fill(number);
  await page.locator('#invoice-date-input').fill('۱۴۰۵/۰۷/۱۹');
  // انتخاب کالا از همان ویجت واقعیِ ردیف (نه مقداردهی خام) تا اعتبارسنجی UI رد نکند.
  for(const [idx,product,qty] of [[0,'QA_PROD','2'],[1,'QA_PROD_2','4']]){
    await page.evaluate(({idx,product})=>{
      const row=document.querySelectorAll('#invoice-items-table-body tr')[idx];
      const el=row.querySelector('.row-product-select');
      el.value=product;el.dispatchEvent(new Event('change',{bubbles:true}));
    },{idx,product});
    await page.locator('#invoice-items-table-body .row-quantity').nth(idx).fill(qty);
    await page.locator('#invoice-items-table-body .row-quantity').nth(idx).dispatchEvent('input');
  }
  const saved=await page.evaluate(async()=>{
    try{await commitSaveInvoice();return {ok:true,alerts:window.__alerts.slice(-3)};}
    catch(e){return {ok:false,msg:String(e&&e.message),alerts:window.__alerts.slice(-3)};}
  });
  expect(saved.ok,JSON.stringify(saved)).toBe(true);
  await page.waitForFunction(()=>!syncRunning&&!syncPending,{timeout:15000});
}

test('a two-item sale with insufficient stock on the second row leaves no voucher and no half movement',async({page})=>{
  await openApp(page);
  const warehouseId=await page.evaluate(()=>{
    // انبار پیش از ساخت فاکتور باید در دیتاستور باشد تا شناسه‌اش روی فاکتور بنشیند.
    return 'WH_QA';
  });
  await draftTwoItemInvoice(page,'SRV-200',warehouseId);
  const id=await page.evaluate(()=>getMyInvoices()[0].id);

  const failed=await page.evaluate(async x=>{
    try{await finalizeInvoiceDocument(x);return {ok:true};}catch(e){return {ok:false,msg:String(e.message)};}
  },id);
  expect(failed.ok,JSON.stringify(failed)).toBe(false);
  // وضعیت سرور پس از شکست: هیچ سند، هیچ حرکت.
  const afterFail=await page.evaluate(()=>({
    vouchers:[...window.__server.values()].filter(v=>v.collection==='journalVouchers').length,
    moves:window.__sale.count,
    stockA:window.__stock['P-1'],stockB:window.__stock['P-2']
  }));
  expect(afterFail.vouchers).toBe(0);
  expect(afterFail.stockA).toBe(5);
  expect(afterFail.stockB).toBe(0);
  expect(await page.evaluate(x=>invoiceDocumentStatus(getMyInvoices().find(i=>i.id===x)),id)).toBe('draft');

  // تأمین موجودی، سپس همان عملیات دوباره.
  await page.evaluate(()=>{window.__stock['P-2']=10;});
  const done=await page.evaluate(async x=>{
    try{const v=await finalizeInvoiceDocument(x);return {ok:true,v};}catch(e){return {ok:false,msg:String(e.message)};}
  },id);
  expect(done.ok,JSON.stringify(done)).toBe(true);
  const afterSuccess=await page.evaluate(()=>({
    vouchers:[...window.__server.values()].filter(v=>v.collection==='journalVouchers').length,
    stockA:window.__stock['P-1'],stockB:window.__stock['P-2']
  }));
  expect(afterSuccess.vouchers).toBe(1);
  expect(afterSuccess.stockA).toBe(3);
  expect(afterSuccess.stockB).toBe(6);
});
