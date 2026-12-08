// F02 — ویرایش فاکتوری که سند draft متصل دارد.
//
// ادعای پذیرش: ویرایش، همان سند را روی سرور به‌روز می‌کند (سند تکراری نمی‌سازد)،
// و اگر سرور تأیید نکند، کلاینت موفقیت اعلام نمی‌کند.
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';
const COPY=v=>JSON.parse(JSON.stringify(v));

async function openApp(page){
  const server=new Map();
  const calls=[];
  server.refuse=false;
  const seedDraft={collection:'journalVouchers',id:'JV-DRAFT',data:{id:'JV-DRAFT',status:'draft',companyId:'CO-F02',number:'7'}};
  server.set('journalVouchers|JV-DRAFT',COPY(seedDraft));
  server.set('journalLines|JV-DRAFT-1',{collection:'journalLines',id:'JV-DRAFT-1',data:{id:'JV-DRAFT-1',voucherId:'JV-DRAFT',companyId:'CO-F02',accountId:'A1',debit:1000,credit:0,lineNo:1}});
  server.set('journalLines|JV-DRAFT-2',{collection:'journalLines',id:'JV-DRAFT-2',data:{id:'JV-DRAFT-2',voucherId:'JV-DRAFT',companyId:'CO-F02',accountId:'A2',debit:0,credit:1000,lineNo:2}});

  await page.exposeFunction('qaRead',async()=>[...server.values()].map(COPY));
  await page.exposeFunction('qaWrite',async args=>{
    for(const r of args.p_upserts||[])server.set(r.collection+'|'+r.id,{collection:r.collection,id:r.id,data:COPY(r.data)});
    for(const r of args.p_deletes||[])server.delete(r.collection+'|'+r.id);
    return {error:null};
  });
  await page.exposeFunction('qaEdit',async args=>{
    const ev=args.p_event||{};calls.push({fn:'edit',voucherId:ev.voucherId,sourceId:ev.sourceId,grandTotal:ev.sourceData&&ev.sourceData.grandTotal,lines:(ev.lines||[]).length});
    const src=server.get('invoices|'+ev.sourceId);
    if(!src)return {error:{message:'FINORA_SOURCE_NOT_FOUND'}};
    if(server.refuse)return {error:{message:'FINORA_VOUCHER_NOT_DRAFT'}};
    const v=server.get('journalVouchers|'+ev.voucherId);
    if(!v)return {error:{message:'FINORA_VOUCHER_NOT_FOUND'}};
    for(const k of [...server.keys()])if(k.startsWith('journalLines|'+ev.voucherId+'-'))server.delete(k);
    (ev.lines||[]).forEach((l,i)=>server.set('journalLines|'+ev.voucherId+'-'+(i+1),{collection:'journalLines',id:ev.voucherId+'-'+(i+1),data:COPY({id:ev.voucherId+'-'+(i+1),voucherId:ev.voucherId,companyId:ev.companyId,accountId:l.accountId,debit:Number(l.debit||0),credit:Number(l.credit||0),lineNo:i+1})}));
    if(ev.sourceData)Object.assign(src.data,COPY(ev.sourceData));
    return {ok:true,edited:true,voucherId:ev.voucherId};
  });
  await page.exposeFunction('qaRefuseEdit',async()=>{server.refuse=true;return true;});
  await page.exposeFunction('qaSeedInvoice',async inv=>{
    server.set('invoices|'+inv.id,{collection:'invoices',id:inv.id,data:COPY(inv)});
    return true;
  });
  await page.exposeFunction('qaPost',async args=>{
    const ev=args.p_event||{};calls.push({fn:'post',sourceId:ev.sourceId});
    const existing=[...server.values()].find(r=>r.collection==='journalVouchers'&&r.data.sourceType===ev.sourceType&&r.data.sourceId===ev.sourceId);
    if(existing)return {ok:true,idempotent:true,sourceLinked:true,voucherId:existing.id};
    const id='JV-POSTED';
    server.set('journalVouchers|'+id,{collection:'journalVouchers',id,data:COPY({id,status:'posted',companyId:ev.companyId,sourceType:ev.sourceType,sourceId:ev.sourceId})});
    (ev.lines||[]).forEach((l,i)=>server.set('journalLines|'+id+'-'+(i+1),{collection:'journalLines',id:id+'-'+(i+1),data:COPY({id:id+'-'+(i+1),voucherId:id,companyId:ev.companyId,accountId:l.accountId,debit:Number(l.debit||0),credit:Number(l.credit||0),lineNo:i+1})}));
    const src=server.get('invoices|'+ev.sourceId);
    if(src){src.data.journalVoucherId=id;src.data.accountingStatus='posted';src.data.documentStatus='posted';}
    return {ok:true,idempotent:false,sourceLinked:true,voucherId:id};
  });
  await page.route(/https:\/\/[^/]*supabase\.co\//,r=>r.abort());
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&typeof pullAll==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  await page.evaluate(async()=>{
    window.__f0Alerts=[];window.alert=m=>window.__f0Alerts.push(String(m));window.confirm=()=>true;
    fetchCurrentUser=async()=>({id:'FINORA_F02_ONLY',username:'qa',email:'qa@example.invalid',fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeMigrateLegacyData=()=>{};
    sb.from=c=>({select:()=>({order(){return this;},async range(f,t){const rows=(await window.qaRead()).sort((a,b)=>a.collection.localeCompare(b.collection)||a.id.localeCompare(b.id));return {data:rows.slice(f,t+1),error:null};}})});
    sb.rpc=async(n,a)=>{
      if(n==='finora_post_source_event'){const r=await window.qaPost(a);return r.error?{data:null,error:r.error}:{data:r,error:null};}
      if(n==='finora_update_source_event'){const r=await window.qaEdit(a);return r.error?{data:null,error:r.error}:{data:r,error:null};}
      if(n==='finora_sync_records'){const r=await window.qaWrite(a);return {data:null,error:r.error||null};}
      throw Error('Unexpected RPC '+n);
    };
    window.__f02Fixture=()=>{
      datastore.companies=[{id:'CO-F02',ownerUserId:currentUser.id,name:'شرکت آزمون',isActive:true}];
      datastore.settings=[{id:'SET-F02',ownerUserId:currentUser.id,default_company_id:'CO-F02',active_company_id:'CO-F02'}];
      datastore.accounts=[
        {id:'ACC-CASH',ownerUserId:currentUser.id,companyId:'CO-F02',code:'1101',title:'صندوق',isActive:true,postingAllowed:true,systemRole:'cash_default'},
        {id:'ACC-AR',ownerUserId:currentUser.id,companyId:'CO-F02',code:'1102',title:'حساب‌های دریافتنی',isActive:true,postingAllowed:true,systemRole:'receivable_control'},
        {id:'ACC-REV',ownerUserId:currentUser.id,companyId:'CO-F02',code:'4101',title:'فروش',isActive:true,postingAllowed:true,systemRole:'revenue_default'}];
        datastore.invoices=[{id:'INV-F02',ownerUserId:currentUser.id,companyId:'CO-F02',kind:'formal',number:'F02-1',date:getJalaliNumeric(),
        contactName:'مشتری آزمون',items:[{productId:'P1',qty:1,price:1000}],itemsText:'کالای آزمون',grandTotal:1000,vat:0,
        accountingStatus:'draft',documentStatus:'draft',journalVoucherId:'JV-DRAFT',documentVersion:1}];
      if(typeof afCompanyId==='function'){try{afSetCompanyId('CO-F02');}catch(_){}}
      refreshAllSurfaces();
    };
    await enterApp();await pullAll();
  });
  return {server,calls};
}

test('editing a draft invoice whose voucher is still draft updates that one voucher on the server',async({page})=>{
  const {server,calls}=await openApp(page);
  await page.evaluate(()=>{__f02Fixture();});
  await page.evaluate(async()=>{const inv=getMyInvoices().find(i=>i.id==='INV-F02');await window.qaSeedInvoice(JSON.parse(JSON.stringify(inv)));});
  const result=await page.evaluate(async()=>{
    const inv=getMyInvoices().find(i=>i.id==='INV-F02');
    try{ await editAttachedDraftOnServer({...inv,grandTotal:1234}); return 'ok'; }
    catch(e){ return String(e.message); }
  });
  expect(result).toBe('ok');
  const edit=calls.find(c=>c.fn==='edit');
  expect(edit).toBeTruthy();
  expect(edit.voucherId).toBe('JV-DRAFT');
  expect(edit.grandTotal).toBe(1234);
  const vouchers=[...server.values()].filter(r=>r.collection==='journalVouchers');
  expect(vouchers).toHaveLength(1);
  expect([...server.values()].filter(r=>r.collection==='journalLines').length).toBeGreaterThanOrEqual(2);
  expect(calls.filter(c=>c.fn==='post')).toHaveLength(0);
});

test('the save button routes an attached draft through the server, not a silent local edit',async({page})=>{
  const {server,calls}=await openApp(page);
  await page.evaluate(()=>{__f02Fixture();});
  await page.evaluate(async()=>{const inv=getMyInvoices().find(i=>i.id==='INV-F02');await window.qaSeedInvoice(JSON.parse(JSON.stringify(inv)));});
  await page.evaluate(()=>{editInvoice('INV-F02');});
  // ردیف‌های فرم باید محصول واقعی داشته باشند وگرنه ذخیره عمداً رد می‌شود.
  await page.evaluate(()=>{
    const sel=document.querySelector('#invoice-items-table-body .row-product-select');
    if(!sel)return;
    if(![...sel.options].some(o=>o.value==='P1')){
      const o=document.createElement('option');o.value='P1';o.textContent='کالای آزمون';sel.appendChild(o);
    }
    sel.value='P1';
    const q=document.querySelector('#invoice-items-table-body .row-quantity');if(q)q.value='1';
    const pr=document.querySelector('#invoice-items-table-body .row-price');if(pr)pr.value='1000';
    const it=document.querySelector('#invoice-items-table-body .row-item-text');if(it&&!it.value)it.value='کالای آزمون';
  });
  const out=await page.evaluate(async()=>{
    commitSaveInvoice();
    await new Promise(r=>setTimeout(r,1600));
    return {alerts:(window.__f0Alerts||[]).slice(-3)};
  });
  console.log('UI_ALERTS',JSON.stringify(out.alerts));
  expect(calls.some(c=>c.fn==='edit')).toBe(true);
  expect(out.alerts.join(' | ')).toMatch(/سرور|تأیید/);
  expect([...server.values()].filter(r=>r.collection==='journalVouchers')).toHaveLength(1);
});

test('a refused server edit is never reported as success',async({page})=>{
  const {server,calls}=await openApp(page);
  await page.evaluate(()=>{__f02Fixture();});
  await page.evaluate(async()=>{const inv=getMyInvoices().find(i=>i.id==='INV-F02');await window.qaSeedInvoice(JSON.parse(JSON.stringify(inv)));await window.qaRefuseEdit();});
  const result=await page.evaluate(async()=>{
    const inv=getMyInvoices().find(i=>i.id==='INV-F02');
    try{ await editAttachedDraftOnServer({...inv,grandTotal:1234}); return 'ok'; }
    catch(e){ return String(e.message); }
  });
  expect(result).not.toBe('ok');
  expect(calls.some(c=>c.fn==='edit')).toBe(true);
  expect([...server.values()].filter(r=>r.collection==='journalVouchers')).toHaveLength(1);
});
