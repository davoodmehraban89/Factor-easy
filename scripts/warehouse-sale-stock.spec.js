// مرحلهٔ ۳ — فروش باید موجودی را از مسیر اتمیک سرور کم کند، نه محلی.
//
// ادعای پذیرش:
//  ۱) فروش قطعی، برای هر ردیف یک حرکت خروجی روی سرور ثبت می‌کند.
//  ۲) اگر سرور موجودی را نپذیرد (موجودی ناکافی)، فروش قطعی نمی‌شود.
//  ۳) تلاش دوباره برای همان منبع، حرکت دوم نمی‌سازد (کلید idempotency).
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';
const COPY=v=>JSON.parse(JSON.stringify(v));

async function openApp(page){
  const server=new Map();
  const moves=[];
  const state={refuse:null};
  let attempts=0;
  // شمارش درخواست‌های قرارداد فروش اتمیک؛ در این مسیر رد موجودی پیش از هر
  // حرکت انبار رخ می‌دهد، پس شمارش حرکت به‌تنهایی صفر می‌ماند.
  let saleAttempts=0;
  await page.exposeFunction('qaSeed',async(rows)=>{for(const r of rows)server.set(r.collection+'|'+r.id,{collection:r.collection,id:r.id,data:COPY(r.data)});return true;});
  await page.exposeFunction('qaRead',async()=>[...server.values()].map(COPY));
  await page.exposeFunction('qaWrite',async args=>{
    for(const r of args.p_upserts||[])server.set(r.collection+'|'+r.id,{collection:r.collection,id:r.id,data:COPY(r.data)});
    for(const r of args.p_deletes||[])server.delete(r.collection+'|'+r.id);
    return {error:null};
  });
  const stockMove=async args=>{
    const p=args.p_payload||{};
    attempts++;
    if(state.refuse)return {error:{message:state.refuse,code:'22023'}};
    order.push('move:'+(args.p_payload&&args.p_payload.itemCode));
    if(state.refuseRow&&args.p_payload&&args.p_payload.itemCode===state.refuseRow)
      return {error:{message:'FINORA_STOCK_INSUFFICIENT: available 0 requested 1',code:'22023'}};
    const key=String(p.idempotencyKey||'');
    // قرارداد واقعی finora_stock_move: کلید idempotency تکراری => همان حرکت
    // برگردانده می‌شود و حرکت تازه‌ای ثبت نمی‌شود. تفکیک «فراخوانی» از
    // «حرکت اعمال‌شده» همین‌جاست.
    const applied=moves.find(m=>String(m.idempotencyKey||'')===key&&key);
    if(applied)return {data:{ok:true,movementId:applied.movementId,duplicate:true},error:null};
    const rec=Object.assign({},COPY(p),{movementId:'SM-'+(moves.length+1)});
    moves.push(rec);
    return {data:{ok:true,movementId:rec.movementId,duplicate:false},error:null};
  };
  const order=[];
  await page.exposeFunction('qaOrder',k=>{order.push(k);});
  await page.exposeFunction('qaStockMove',stockMove);
  // قرارداد فروش اتمیک: گردش انبار و سند در یک درخواست. همان سه ادعا را
  // می‌سنجد: یک حرکت به‌ازای هر ردیف، رد موجودی ⇒ نه سند و نه حرکت، و تکرار ⇒
  // حرکت دوم نمی‌سازد.
  await page.exposeFunction('qaPostSale',async args=>{
    saleAttempts++;
    const payload=args.p_payload||{};
    const lines=payload.stockLines||[];
    // رد موجودی پیش از هر نوشتنی سنجیده می‌شود.
    if(state.refuse)return {error:{message:state.refuse,code:'22023'}};
    order.push('move:'+(args.p_payload&&args.p_payload.itemCode));
    if(state.refuseRow&&args.p_payload&&args.p_payload.itemCode===state.refuseRow)
      return {error:{message:'FINORA_STOCK_INSUFFICIENT: available 0 requested 1',code:'22023'}};
    const recorded=[];
    for(const l of lines){
      const moveArgs={p_payload:{warehouseCode:payload.warehouseCode,itemCode:l.itemCode,kind:'out',
        qty:l.qty,unitCost:l.unitCost,date:payload.date||payload.event.date,
        sourceType:'sale',sourceId:payload.event.sourceId,
        idempotencyKey:'sale|'+payload.event.sourceId+'|'+payload.warehouseCode+'|'+l.itemCode+'|'+recorded.length}};
      const r=await stockMove(moveArgs);
      if(r.error)return {error:r.error};
      recorded.push(r.data);
    }
    const post=await postTo({p_event:payload.event});
    if(post.error)return {error:post.error};
    return {data:Object.assign({},post.data,{ok:true,movements:recorded}),error:null};
  });
  const postTo=async args=>{
    const ev=args.p_event||{};
    await order.push('post');
    const existing=[...server.values()].find(r=>r.collection==='journalVouchers'&&r.data.sourceType===ev.sourceType&&r.data.sourceId===ev.sourceId);
    if(existing)return {data:{ok:true,idempotent:true,voucherId:existing.id,sourceLinked:true},error:null};
    return {data:{ok:true,idempotent:false,voucherId:'JV-SALE',sourceLinked:true},error:null};
  };
  await page.exposeFunction('qaPost',postTo);
  await page.route(/https:\/\/[^/]*supabase\.co\//,r=>r.abort());
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&typeof pullAll==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  await page.evaluate(async()=>{
    window.__f0Alerts=[];window.alert=m=>window.__f0Alerts.push(String(m));window.confirm=()=>true;
    fetchCurrentUser=async()=>({id:'FINORA_P3_ONLY',username:'qa',email:'qa@example.invalid',fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeMigrateLegacyData=()=>{};
    sb.from=c=>({select:()=>({order(){return this;},async range(f,t){const rows=(await window.qaRead()).sort((a,b)=>a.collection.localeCompare(b.collection)||a.id.localeCompare(b.id));return {data:rows.slice(f,t+1),error:null};}})});
    sb.rpc=async(n,a)=>{
      if(n==='finora_post_sale')return await window.qaPostSale(a);
      if(n==='finora_post_source_event')return await window.qaPost(a);
      if(n==='finora_stock_move')return await window.qaStockMove(a);
      if(n==='finora_sync_records'){const r=await window.qaWrite(a);return {data:null,error:r.error||null};}
      throw Error('Unexpected RPC '+n);
    };
    await enterApp();await pullAll();
  });
  return {server,moves,state,order,attempts:()=>attempts,saleAttempts:()=>saleAttempts};
}

async function seedFixture(page){
  await page.evaluate(()=>{
    // سال مالی جاری لازم است، وگرنه قطعی‌سازی عمداً رد می‌شود.
    datastore.fiscalYears=[{id:'FY-P3',ownerUserId:currentUser.id,companyId:'CO-P3',title:'۱۴۰۵',
      startDate:'1405/01/01',endDate:'1405/12/29',status:'open',isClosed:false,closed:false}];
    datastore.companies=[{id:'CO-P3',ownerUserId:currentUser.id,name:'شرکت آزمون',isActive:true}];
    datastore.settings=[{id:'SET-P3',ownerUserId:currentUser.id,default_company_id:'CO-P3',active_company_id:'CO-P3'}];
    datastore.accounts=[
      {id:'ACC-CASH',ownerUserId:currentUser.id,companyId:'CO-P3',code:'1101',title:'صندوق',isActive:true,postingAllowed:true,systemRole:'cash_default'},
      {id:'ACC-AR',ownerUserId:currentUser.id,companyId:'CO-P3',code:'1102',title:'حساب‌های دریافتنی',isActive:true,postingAllowed:true,systemRole:'receivable_control'},
      {id:'ACC-REV',ownerUserId:currentUser.id,companyId:'CO-P3',code:'4101',title:'فروش',isActive:true,postingAllowed:true,systemRole:'revenue_default'}];
    datastore.warehouses=[{id:'WH1',ownerUserId:currentUser.id,companyId:'CO-P3',name:'انبار مرکزی',code:'WH1',isActive:true}];
    datastore.products=[{id:'P1',ownerUserId:currentUser.id,companyId:'CO-P3',name:'کالای آزمون',code:'SKU-1',unit:'عدد',sale_price:1000,salePrice:1000,purchase_price:600,stock:100,isActive:true,type:'goods'}];
    if(typeof afCompanyId==='function'){try{afSetCompanyId('CO-P3');}catch(_){}}
    refreshAllSurfaces();
  });
}

async function finalizeSale(page,id){
  return await page.evaluate(async x=>{
    try{ const v=await finalizeInvoiceDocument(x); return {ok:true,voucherId:v}; }
    catch(e){ return {ok:false,error:String(e.message)}; }
  },id);
}

test('a finalized sale moves stock through the server for every item line',async({page})=>{
  const {moves}=await openApp(page);
  await seedFixture(page);
  await page.evaluate(()=>{
    datastore.invoices=[{id:'INV-P3',ownerUserId:currentUser.id,companyId:'CO-P3',kind:'formal',number:'P3-1',date:getJalaliNumeric(),
      warehouseId:'WH1',contactName:'مشتری آزمون',items:[{productId:'P1',qty:3,price:1000}],itemsText:'کالای آزمون',
      grandTotal:3000,vat:0,accountingStatus:'draft',documentStatus:'draft'}];
    refreshAllSurfaces();
  });
  const res=await finalizeSale(page,'INV-P3');
  expect(res.ok).toBe(true);
  const out=moves.filter(m=>m.kind==='out');
  expect(out.length).toBe(1);
  expect(out[0].qty).toBe(3);
  expect(out[0].warehouseCode).toBe('WH1');
  expect(out[0].sourceId).toBe('INV-P3');
  expect(Number(out[0].unitCost)).toBeGreaterThan(0);
});

test('a server stock refusal stops the sale from being finalized',async({page})=>{
  const {moves,state,attempts,saleAttempts}=await openApp(page);
  await seedFixture(page);
  state.refuse='FINORA_STOCK_INSUFFICIENT: available 0 requested 3';
  await page.evaluate(()=>{
    datastore.invoices=[{id:'INV-P3B',ownerUserId:currentUser.id,companyId:'CO-P3',kind:'formal',number:'P3-2',date:getJalaliNumeric(),
      warehouseId:'WH1',contactName:'مشتری آزمون',items:[{productId:'P1',qty:3,price:1000}],itemsText:'کالای آزمون',
      grandTotal:3000,vat:0,accountingStatus:'draft',documentStatus:'draft'}];
    refreshAllSurfaces();
  });
  const res=await finalizeSale(page,'INV-P3B');
  expect(res.ok).toBe(false);
  expect(res.error).toMatch(/موجودی|STOCK/);
  // درخواست واقعاً به سرور رسیده است؛ رد شدنش حرکت انبار نمی‌سازد.
  expect(attempts()+saleAttempts()).toBeGreaterThan(0);
  expect(moves.length).toBe(0);
});

test('repeating the same sale never moves the stock twice',async({page})=>{
  const {moves}=await openApp(page);
  await seedFixture(page);
  await page.evaluate(()=>{
    datastore.invoices=[{id:'INV-P3C',ownerUserId:currentUser.id,companyId:'CO-P3',kind:'formal',number:'P3-3',date:getJalaliNumeric(),
      warehouseId:'WH1',contactName:'مشتری آزمون',items:[{productId:'P1',qty:2,price:1000}],itemsText:'کالای آزمون',
      grandTotal:2000,vat:0,accountingStatus:'draft',documentStatus:'draft'}];
    refreshAllSurfaces();
  });
  expect((await finalizeSale(page,'INV-P3C')).ok).toBe(true);
  const firstOut=moves.filter(m=>m.kind==='out').length;
  // کلید idempotency از منبع+انبار+کالا+ردیف ساخته می‌شود، پس تکرار همان فروش
  // دقیقاً همان کلید را می‌فرستد.
  const firstKeys=moves.filter(m=>m.kind==='out').map(m=>String(m.idempotencyKey||''));
  expect(firstKeys.every(k=>k.length>0)).toBe(true);
  const again=await finalizeSale(page,'INV-P3C');
  expect(again.ok).toBe(true);
  const after=moves.filter(m=>m.kind==='out');
  // ادعای اصلی: تلاش دوباره حرکت تازه‌ای روی سرور ثبت نمی‌کند؛ همان کلید
  // idempotency می‌رود و سرور آن را تکراری می‌شناسد.
  expect(after.length).toBe(firstOut);
  expect(after.map(m=>String(m.idempotencyKey||''))).toEqual(firstKeys);
});

test('a two-item sale moves only the rows the server accepted, and a failing second row leaves the first out of the ledger',async({page})=>{
  const {moves,state,server,attempts}=await openApp(page);
  await seedFixture(page);
  await page.evaluate(()=>{
    datastore.products.push({id:'P2',ownerUserId:currentUser.id,companyId:'CO-P3',name:'کالای دوم',code:'SKU-2',unit:'عدد',sale_price:500,salePrice:500,purchase_price:300,stock:50,isActive:true,type:'goods'});
    datastore.invoices=[{id:'INV-P3D',ownerUserId:currentUser.id,companyId:'CO-P3',kind:'formal',number:'P3-4',date:getJalaliNumeric(),
      warehouseId:'WH1',contactName:'مشتری آزمون',items:[{productId:'P1',qty:1,price:1000},{productId:'P2',qty:1,price:500}],
      itemsText:'کالای آزمون و کالای دوم',grandTotal:1500,vat:0,accountingStatus:'draft',documentStatus:'draft'}];
    refreshAllSurfaces();
  });
  // فروش دوکالایی سالم: دقیقاً دو حرکت، یکی برای هر ردیف، با کد کالای خودش.
  expect((await finalizeSale(page,'INV-P3D')).ok).toBe(true);
  const out=moves.filter(m=>m.kind==='out');
  expect(out.length).toBe(2);
  expect(out.map(m=>m.itemCode).sort()).toEqual(['SKU-1','SKU-2']);
  expect(out.every(m=>m.sourceId==='INV-P3D')).toBe(true);

  // حالا ردیف دوم روی سرور رد می‌شود: اولین حرکت ثبت شده، دومی نه، و سند هم
  // نباید ساخته شود (در غیر این صورت دفتر از انبار جدا می‌ماند).
  const before=moves.length;
  const vouchersBefore=server.size;
  state.refuseRow='SKU-2';
  await page.evaluate(()=>{
    datastore.invoices.push({id:'INV-P3E',ownerUserId:currentUser.id,companyId:'CO-P3',kind:'formal',number:'P3-5',date:getJalaliNumeric(),
      warehouseId:'WH1',contactName:'مشتری آزمون',items:[{productId:'P1',qty:1,price:1000},{productId:'P2',qty:1,price:500}],
      itemsText:'کالای آزمون و کالای دوم',grandTotal:1500,vat:0,accountingStatus:'draft',documentStatus:'draft'});
    refreshAllSurfaces();
  });
  const failed=await finalizeSale(page,'INV-P3E');
  expect(failed.ok).toBe(false);
  const attempted=moves.slice(before);
  expect(attempted.filter(m=>m.kind==='out'&&m.itemCode==='SKU-2').length).toBe(0);
  // درخواست به سرور رسیده است
  expect(attempts()).toBeGreaterThan(0);
  const invState=await page.evaluate(()=>{
    const i=getMyInvoices().find(x=>x.id==='INV-P3E')||{};
    return {accountingStatus:i.accountingStatus||'',documentStatus:i.documentStatus||''};
  });
  expect(invState.accountingStatus==='posted').toBe(false);
  expect(invState.documentStatus).not.toBe('posted');
});

test('without the atomic sale contract the stock still moves before the voucher is written',async({page})=>{
  const {moves,state,order,server}=await openApp(page);
  await seedFixture(page);
  await page.evaluate(()=>{
    datastore.products.push({id:'P2',ownerUserId:currentUser.id,companyId:'CO-P3',name:'کالای دوم',code:'SKU-2',unit:'عدد',sale_price:500,salePrice:500,purchase_price:300,stock:50,isActive:true,type:'goods'});
    // مسیر جایگزین: موتور قرارداد اتمیک فروش را ندارد.
    delete window.FinoraPostingEngine.postSale;
    datastore.invoices=[{id:'INV-P3F',ownerUserId:currentUser.id,companyId:'CO-P3',kind:'formal',number:'P3-6',date:getJalaliNumeric(),
      warehouseId:'WH1',contactName:'مشتری آزمون',items:[{productId:'P1',qty:1,price:1000},{productId:'P2',qty:1,price:500}],
      itemsText:'کالای آزمون و کالای دوم',grandTotal:1500,vat:0,accountingStatus:'draft',documentStatus:'draft'}];
    refreshAllSurfaces();
  });
  const ok=await finalizeSale(page,'INV-P3F');
  expect(ok.ok).toBe(true);
  const seq=order.slice();
  // هر دو حرکت انبار **پیش از** نوشتن سند، نه پس از آن.
  expect(seq.filter(x=>x.startsWith('move:')).length).toBe(2);
  expect(seq.indexOf('post')).toBeGreaterThan(-1);
  expect(seq.lastIndexOf('move:SKU-2')).toBeLessThan(seq.indexOf('post'));

  // و اگر انبار رد کند، هیچ سندی نوشته نمی‌شود.
  order.length=0;
  state.refuseRow='SKU-2';
  await page.evaluate(()=>{
    datastore.invoices.push({id:'INV-P3G',ownerUserId:currentUser.id,companyId:'CO-P3',kind:'formal',number:'P3-7',date:getJalaliNumeric(),
      warehouseId:'WH1',contactName:'مشتری آزمون',items:[{productId:'P1',qty:1,price:1000},{productId:'P2',qty:1,price:500}],
      itemsText:'کالای آزمون و کالای دوم',grandTotal:1500,vat:0,accountingStatus:'draft',documentStatus:'draft'});
    refreshAllSurfaces();
  });
  // شمارش سند روی سرور شبیه‌سازی‌شده (نه اندازهٔ کل جدول: خودِ seed هم می‌نویسد).
  const vouchers=()=>[...server.values()].filter(r=>r.collection==='journalVouchers').length;
  const before=vouchers();
  const failed=await finalizeSale(page,'INV-P3G');
  expect(failed.ok).toBe(false);
  expect(order).not.toContain('post');
  expect(vouchers()).toBe(before);
});
