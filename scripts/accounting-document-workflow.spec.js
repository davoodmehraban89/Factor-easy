const {test,expect}=require('@playwright/test');

const BASE=process.env.FINORA_TEST_BASE_URL||'http://127.0.0.1:4173/index.html';
const USER='FINORA_F0_FIXTURE_ONLY';
const copy=value=>JSON.parse(JSON.stringify(value));
function fakeServer(){
 const records=new Map();
 for(const [collection,id,data] of [
  ['companies','QA_CO',{name:'شرکت آزمون ایزوله',entityType:'legal'}],
  ['contacts','QA_CONTACT',{name:'خریدار آزمایشی',role:'both'}],
  ['dimensionTypes','DT_CP_QA',{ownerUserId:USER,companyId:'QA_CO',code:'COUNTERPARTY',name:'طرف حساب',title:'طرف حساب',sourceEntity:'contact',active:true}],
  ['dimensionValues','QA_CONTACT',{ownerUserId:USER,companyId:'QA_CO',dimensionTypeId:'DT_CP_QA',title:'خریدار آزمایشی',active:true,postable:true}],
  ['products','QA_PROD',{name:'بلوک سیمانی',code:'BLK-001',unit:'عدد',sale_price:1500}],
  ['settings','main',{invoice_kind:'formal',vat_mode:'none',vat_rate:10,default_company_id:'QA_CO',currency_mode:'rial'}],
  ['fiscalYears','FY_QA',{companyId:'QA_CO',name:'۱۴۰۵',startDate:'1405/01/01',endDate:'1405/12/29',status:'open'}],
  ['accounts','A_CASH',{code:'1101',title:'صندوق',systemRole:'cash_default',postingAllowed:true,active:true}],
  ['accounts','A_AR',{code:'1102',title:'دریافتنی',systemRole:'receivable_control',postingAllowed:true,active:true}],
  ['accounts','A_REV',{code:'4101',title:'درآمد فروش',systemRole:'revenue_default',postingAllowed:true,active:true}],
  ['accounts','A_VAT',{code:'2102',title:'مالیات',systemRole:'vat_payable',postingAllowed:true,active:true}],
  ['accounts','A_BUY',{code:'5101',title:'خرید',systemRole:'purchase_default',postingAllowed:true,active:true}],
  ['accounts','A_AP',{code:'2101',title:'پرداختنی',systemRole:'payable_control',postingAllowed:true,active:true}],
 ])records.set(collection+'|'+id,{collection,id,data:copy(data)});
 return {records,failNext:false,failCount:0,rpcCount:0,chequeRegistrationCalls:0,voucherEvents:[],testMode:false};
}
// سرور واقعی آرتیکل و تفصیلی آرتیکل را با هم ذخیره می‌کند؛ بدون تفصیلی،
// برگشت/اصلاح سند پس از بازخوانی با «تفصیلی الزامی» شکست می‌خورد.
function writeLines(server,ev,voucherId){
 (ev.lines||[]).forEach((l,i)=>{
  const lineId=voucherId+'-'+(i+1);
  server.records.set('journalLines|'+lineId,{collection:'journalLines',id:lineId,data:copy({
    id:lineId,voucherId,companyId:ev.companyId,accountId:l.accountId,debit:Number(l.debit||0),
    credit:Number(l.credit||0),lineNo:i+1,description:l.description||''})});
  (l.dimensions||[]).forEach((d,j)=>{
   const dimId=lineId+'-D'+(j+1);
   server.records.set('journalLineDimensions|'+dimId,{collection:'journalLineDimensions',id:dimId,data:copy({
     id:dimId,voucherId,journalLineId:lineId,companyId:ev.companyId,
     dimensionTypeId:d.dimensionTypeId,dimensionValueId:d.dimensionValueId})});
  });
 });
}
function remoteInvoices(server){return [...server.records.values()].filter(r=>r.collection==='invoices').map(r=>copy(r.data));}

async function installHarness(page,server){
 await page.exposeFunction('qaF0Read',async()=>[...server.records.values()].map(copy));
 // قرارداد اتمیک سرور: سند + آرتیکل + پیوند منبع، یا هیچ‌کدام.
 await page.exposeFunction('qaF0PostSource',async args=>{
   const ev=args.p_event||{};
   server.rpcCount++;
   if(server.failNext){server.failNext=false;server.failCount++;return {error:{message:'Network unavailable — isolated QA failure',code:'QA_NETWORK'}};}
   const sourceKey=String(ev.sourceCollection||'')+'|'+String(ev.sourceId||'');
   // قرارداد «پیش‌نویس متصل → قطعی» (مهاجرت 20261212110000): اگر شناسهٔ سند
   // موقت داده شده باشد، همان سند posted می‌شود؛ سند دوم ساخته نمی‌شود.
   const linked=String(ev.voucherId||'');
   if(linked){
     const dv=server.records.get('journalVouchers|'+linked);
     if(!dv)return {error:{message:'FINORA_SOURCE_LINK_INVALID '+linked,code:'22023'}};
     dv.data.status='posted';
     const src=server.records.get(sourceKey);
     if(src){src.data.journalVoucherId=linked;src.data.documentStatus='posted';src.data.accountingStatus='posted';}
     return {ok:true,idempotent:false,sourceLinked:true,voucherId:linked,status:'posted',number:dv.data.number};
   }
   const existing=[...server.records.values()].find(r=>r.collection==='journalVouchers'&&r.data.sourceType===ev.sourceType&&r.data.sourceId===ev.sourceId&&r.data.status==='posted');
   if(existing){
     const src=server.records.get(sourceKey);
     if(src){src.data.journalVoucherId=existing.id;src.data.documentStatus='posted';src.data.accountingStatus='posted';}
     return {ok:true,idempotent:true,sourceLinked:true,voucherId:existing.id,number:existing.data.number};
   }
   const seq=[...server.records.values()].filter(r=>r.collection==='journalVouchers').length+1;
   const voucherId='JV-'+seq;
   server.records.set('journalVouchers|'+voucherId,{collection:'journalVouchers',id:voucherId,data:copy({
     id:voucherId,companyId:ev.companyId,fiscalYearId:ev.fiscalYearId,date:ev.date,description:ev.description,
     number:String(seq),status:'posted',sourceType:ev.sourceType,sourceId:ev.sourceId,
     sourceVersion:ev.sourceVersion,postedAt:'1405/07/19'})});
   writeLines(server,ev,voucherId);
   const src=server.records.get(sourceKey);
   // همان قرارداد مهاجرت 20261206170000 (F01): پیوند + accountingStatus=posted
   // در همان تراکنش، پیش از بازگشت پاسخ.
   if(src){src.data.journalVoucherId=voucherId;src.data.documentStatus='posted';src.data.accountingStatus='posted';}
   return {ok:true,idempotent:false,sourceLinked:true,voucherId,number:String(seq)};
 });
 // قرارداد مرحلهٔ ۳ (Issue #238): ذخیرهٔ دریافت/پرداخت از finora_post_event با
 // mode='draft' می‌آید و سند موقت می‌سازد؛ قطعی‌سازی از finora_post_source_event.
 // تا قبل از این، شبیه‌ساز این RPC را نمی‌شناخت و هر ذخیرهٔ تازه شکست می‌خورد.
 await page.exposeFunction('qaF0PostEvent',async args=>{
   const ev=args.p_event||{};
   server.rpcCount++;
   if(server.failNext){server.failNext=false;server.failCount++;return {error:{message:'Network unavailable — isolated QA failure',code:'QA_NETWORK'}};}
   const sourceKey=String(ev.sourceCollection||'')+'|'+String(ev.sourceId||'');
   const seq=[...server.records.values()].filter(r=>r.collection==='journalVouchers').length+1;
   const voucherId='JV-D'+seq;
   server.records.set('journalVouchers|'+voucherId,{collection:'journalVouchers',id:voucherId,data:copy({
     id:voucherId,companyId:ev.companyId,fiscalYearId:ev.fiscalYearId,date:ev.date,description:ev.description,
     number:String(seq),status:ev.mode==='draft'?'draft':'posted',sourceType:ev.sourceType,sourceId:ev.sourceId,
     sourceVersion:ev.sourceVersion})});
   writeLines(server,ev,voucherId);
   const src=server.records.get(sourceKey);
   if(src){src.data.journalVoucherId=voucherId;src.data.documentStatus='draft';src.data.accountingStatus='draft';}
   return {ok:true,idempotent:false,voucherId,status:ev.mode==='draft'?'draft':'posted',number:String(seq)};
 });
 // قرارداد واقعی ثبت چک: رکورد منبع ابتدا با sync ذخیره شده، سپس RPC سند موقت و آرتیکل‌ها را می‌سازد.
 await page.exposeFunction('qaF0RegisterChequeDraft',async args=>{
   server.rpcCount++;server.chequeRegistrationCalls++;
   const id=String(args.p_cheque_id||'');
   const source=server.records.get('cheques|'+id);
   if(!source)return {error:{message:'FINORA_CHEQUE_NOT_FOUND',code:'P0002'}};
   const existing=[...server.records.values()].find(r=>r.collection==='journalVouchers'&&
     r.data.sourceType==='cheque_event'&&r.data.sourceId===id+':registration');
   if(existing){
     const posted=['posted','reversed'].includes(existing.data.status);
     source.data.journalVoucherId=existing.id;source.data.accountingStatus=posted?'posted':'draft';
     source.data.documentStatus=posted?'posted':'draft';
     return {ok:true,voucherId:existing.id,status:existing.data.status,idempotent:true};
   }
   const q=source.data,companyId=String(q.companyId||''),contactId=String(q.contactId||'');
   const inbound=['received','inbound'].includes(String(q.direction||'').toLowerCase());
   const outbound=['paid','outbound'].includes(String(q.direction||'').toLowerCase());
   if(!inbound&&!outbound)return {error:{message:'FINORA_CHEQUE_DIRECTION_INVALID',code:'P0001'}};
   const amount=Number(q.amount||0);
   if(!(amount>0))return {error:{message:'FINORA_CHEQUE_AMOUNT_INVALID',code:'P0001'}};
   const code=inbound?{notes:'1114',control:'1102'}:{notes:'2111',control:'2101'};
   const account=accountCode=>[...server.records.values()].find(r=>r.collection==='accounts'&&
     r.data.code===accountCode&&r.data.companyId===companyId);
   const notes=account(code.notes),control=account(code.control);
   if(!notes||!control)return {error:{message:'FINORA_CHEQUE_ACCOUNT_MISSING',code:'P0001'}};
   const type=[...server.records.values()].find(r=>r.collection==='dimensionTypes'&&
     r.data.code==='COUNTERPARTY'&&r.data.companyId===companyId);
   const value=server.records.get('dimensionValues|'+contactId);
   if(!contactId||!type||!value||value.data.dimensionTypeId!==type.id)
     return {error:{message:'FINORA_CHEQUE_CONTACT_DIMENSION_MISSING',code:'P0001'}};
   const dims=[{dimensionTypeId:type.id,dimensionValueId:contactId}];
   const lines=inbound
     ?[{accountId:notes.id,debit:amount,credit:0,description:'ثبت چک — بدهکار',dimensions:[]},
       {accountId:control.id,debit:0,credit:amount,description:'ثبت چک — بستانکار',dimensions:dims}]
     :[{accountId:control.id,debit:amount,credit:0,description:'ثبت چک — بدهکار',dimensions:dims},
       {accountId:notes.id,debit:0,credit:amount,description:'ثبت چک — بستانکار',dimensions:[]}];
   const voucherId='JV-CHQ-'+id,number=String([...server.records.values()].filter(r=>r.collection==='journalVouchers').length+1);
   server.records.set('journalVouchers|'+voucherId,{collection:'journalVouchers',id:voucherId,data:copy({
     id:voucherId,companyId,fiscalYearId:q.fiscalYearId||'FY_QA',date:String(args.p_date||q.due_date||'1405/01/01'),
     description:'ثبت چک '+id,reference:id,number,draftNumber:number,status:'draft',
     voucherType:'cheque',sourceType:'cheque_event',sourceId:id+':registration',sourceVersion:1,
     totalDebit:amount,totalCredit:amount})});
   writeLines(server,{companyId,lines},voucherId);
   source.data.journalVoucherId=voucherId;source.data.accountingStatus='draft';source.data.documentStatus='draft';
   return {ok:true,voucherId,status:'draft',idempotent:false,direction:q.direction,amount};
 });
 await page.exposeFunction('qaF0ChequeRegistrationCalls',async()=>server.chequeRegistrationCalls);
 // قطعی‌سازی پیش‌نویس متصل: همان سند موقت posted می‌شود، سند دومی ساخته نمی‌شود.
 await page.exposeFunction('qaF0UpdateSource',async args=>{
   const ev=args.p_event||{};
   server.rpcCount++;
   if(server.failNext){server.failNext=false;server.failCount++;return {error:{message:'Network unavailable — isolated QA failure',code:'QA_NETWORK'}};}
   const sourceKey=String(ev.sourceCollection||'')+'|'+String(ev.sourceId||'');
   const voucherId=String(args.voucherId||ev.voucherId||'');
   const v=server.records.get('journalVouchers|'+voucherId);
   if(!v)return {error:{message:'FINORA_SOURCE_VOUCHER_NOT_FOUND',code:'22023'}};
   v.data.status='posted';
   const src=server.records.get(sourceKey);
   if(src){src.data.journalVoucherId=voucherId;src.data.documentStatus='posted';src.data.accountingStatus='posted';}
   return {ok:true,edited:true,voucherId,status:'posted'};
 });
 // RPCهای گردش voucher در این شبیه‌ساز نیز server-authoritative هستند.
 await page.exposeFunction('qaF0VoucherTransition',async args=>{
   server.rpcCount++;
   if(server.failNext){server.failNext=false;server.failCount++;return {error:{message:'Network unavailable — isolated QA failure',code:'QA_NETWORK'}};}
   const id=String(args.p_voucher_id||''),action=String(args.p_action||''),reason=String(args.p_reason||'').trim();
   const row=server.records.get('journalVouchers|'+id);
   if(!row)return {error:{message:'FINORA_VOUCHER_NOT_FOUND',code:'P0002'}};
   const from=String(row.data.status||'');
   const next={submit:'submitted',review:'reviewed',reject:'rejected',finalize:'posted',reverse:'reversed',return_to_draft:'draft'}[action];
   const allowed={submit:['draft'],review:['submitted'],reject:['submitted','reviewed'],finalize:['reviewed'],reverse:['posted'],return_to_draft:['submitted','rejected']}[action]||[];
   if(!next||!allowed.includes(from))return {error:{message:'FINORA_VOUCHER_TRANSITION_INVALID',code:'P0001'}};
   if(action==='reverse'&&!reason)return {error:{message:'FINORA_REVERSAL_REASON_REQUIRED',code:'P0001'}};
   const snapshot=copy(row.data);
   if(action==='reverse'){
     const originalLines=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===id);
     const reversalId='RV-'+id+'-'+(server.voucherEvents.length+1);
     const reversalNumber='RV-'+(server.voucherEvents.length+1);
     server.records.set('journalVouchers|'+reversalId,{collection:'journalVouchers',id:reversalId,data:copy({
       ...row.data,id:reversalId,number:reversalNumber,finalNumber:reversalNumber,status:'posted',
       sourceType:'reversal',sourceId:id,sourceVersion:1,voucherType:'reversal',isReversal:true,
       reversalOf:id,reversalReason:reason,postedAt:new Date().toISOString()
     })});
     originalLines.forEach((line,i)=>{
       const lineId=reversalId+'-'+(i+1);
       server.records.set('journalLines|'+lineId,{collection:'journalLines',id:lineId,data:copy({
         ...line.data,id:lineId,voucherId:reversalId,lineNo:i+1,
         debit:Number(line.data.credit||0),credit:Number(line.data.debit||0),
         description:'برگشت: '+String(line.data.description||'')
       })});
       [...server.records.values()].filter(x=>x.collection==='journalLineDimensions'&&x.data.journalLineId===line.id)
         .forEach((dimension,j)=>{
           const dimId=lineId+'-D'+(j+1);
           server.records.set('journalLineDimensions|'+dimId,{collection:'journalLineDimensions',id:dimId,data:copy({
             ...dimension.data,id:dimId,voucherId:reversalId,journalLineId:lineId
           })});
         });
     });
     row.data.status='reversed';row.data.reversalVoucherId=reversalId;
     row.data.reversedAt=new Date().toISOString();row.data.statusReason=reason;
     server.voucherEvents.push({action,voucherId:id,reason,snapshot,reversalVoucherId:reversalId});
     return {ok:true,from,to:'reversed',reversalVoucherId:reversalId};
   }
   row.data.status=next;row.data.statusChangedAt=new Date().toISOString();
   if(row.data.sourceType==='cheque_event'&&String(row.data.sourceId||'').endsWith(':registration')){
     const source=server.records.get('cheques|'+String(row.data.sourceId).split(':')[0]);
     if(source){source.data.accountingStatus=action==='finalize'?'posted':'draft';
       source.data.documentStatus=action==='finalize'?'posted':'draft';
       if(action==='finalize')source.data.accountingPostedAt=new Date().toISOString();
       else delete source.data.accountingPostedAt;}
   }
   if(action==='submit'){row.data.submittedBy='FINORA_F0_FIXTURE_ONLY';row.data.submittedAt=new Date().toISOString();}
   if(action==='review'){row.data.reviewedBy='FINORA_F0_FIXTURE_ONLY';row.data.reviewedAt=new Date().toISOString();}
   if(action==='reject'){row.data.statusReason=reason;row.data.rejectedBy='FINORA_F0_FIXTURE_ONLY';}
   if(action==='return_to_draft'){['submittedBy','submittedAt','reviewedBy','reviewedAt','rejectedBy'].forEach(k=>delete row.data[k]);row.data.statusReason=reason;}
   if(action==='finalize'){
     row.data.finalizedBy='FINORA_F0_FIXTURE_ONLY';row.data.postedAt=new Date().toISOString();
     row.data.finalNumber='F-'+(server.voucherEvents.length+1);row.data.number=row.data.finalNumber;
   }
   server.voucherEvents.push({action,voucherId:id,reason,snapshot});
   return {ok:true,from,to:next,finalNumber:row.data.finalNumber||null};
 });
 await page.exposeFunction('qaF0ReturnVoucherToDraft',async args=>{
   server.rpcCount++;
   if(!server.testMode)return {error:{message:'FINORA_TEST_MODE_REQUIRED',code:'P0001'}};
   const id=String(args.p_voucher_id||''),reason=String(args.p_reason||'').trim();
   if(!reason)return {error:{message:'FINORA_REASON_REQUIRED',code:'P0001'}};
   const row=server.records.get('journalVouchers|'+id);
   if(!row||row.data.status!=='posted')return {error:{message:'FINORA_VOUCHER_NOT_REOPENABLE',code:'P0001'}};
   const lines=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===id).map(copy);
   const snapshot={voucher:copy(row.data),lines};
   row.data.status='draft';
   ['finalNumber','postedAt','postedBy','finalizedBy','reviewedBy','reviewedAt','submittedBy','submittedAt'].forEach(k=>delete row.data[k]);
   const sourceMap={sale:'invoices',purchase:'purchases',payment:'payments',receipt:'payments',expense:'expenses',income:'expenses'};
   const source=sourceMap[row.data.sourceType]&&row.data.sourceId
     ?server.records.get(sourceMap[row.data.sourceType]+'|'+row.data.sourceId):null;
   if(source){source.data.accountingStatus='draft';source.data.documentStatus='draft';source.data.journalVoucherId=id;}
   const snapshotBytes=JSON.stringify(snapshot).length;
   server.voucherEvents.push({action:'return_to_draft',voucherId:id,reason,snapshot,snapshotBytes});
   return {ok:true,voucherId:id,to:'draft',sourceReset:!!source,snapshotBytes};
 });
 await page.exposeFunction('qaF0DeleteDraftVoucher',async args=>{
   server.rpcCount++;
   const id=String(args.p_voucher_id||''),reason=String(args.p_reason||'').trim();
   if(!reason)return {error:{message:'FINORA_REASON_REQUIRED',code:'P0001'}};
   const row=server.records.get('journalVouchers|'+id);
   if(!row||!['draft','submitted','reviewed','rejected'].includes(row.data.status))
     return {error:{message:'FINORA_VOUCHER_NOT_DELETABLE',code:'P0001'}};
   const from=row.data.status;
   const lines=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===id);
   const dims=[...server.records.values()].filter(x=>x.collection==='journalLineDimensions'&&x.data.voucherId===id);
   server.records.delete('journalVouchers|'+id);
   lines.forEach(x=>server.records.delete('journalLines|'+x.id));
   dims.forEach(x=>server.records.delete('journalLineDimensions|'+x.id));
   server.voucherEvents.push({action:'delete',voucherId:id,from,reason});
   return {ok:true,deleted:id,from,linesDeleted:lines.length};
 });
 await page.exposeFunction('qaF0DeleteVoucher',async args=>{
   server.rpcCount++;
   if(!server.testMode)return {error:{message:'FINORA_TEST_MODE_REQUIRED',code:'P0001'}};
   const id=String(args.p_voucher_id||''),reason=String(args.p_reason||'').trim();
   if(!reason)return {error:{message:'FINORA_REASON_REQUIRED',code:'P0001'}};
   const row=server.records.get('journalVouchers|'+id);
   if(!row||row.data.status!=='draft')return {error:{message:'FINORA_VOUCHER_NOT_DELETABLE',code:'P0001'}};
   const lines=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===id).map(copy);
   const dims=[...server.records.values()].filter(x=>x.collection==='journalLineDimensions'&&x.data.voucherId===id).map(copy);
   const snapshot={voucher:copy(row.data),lines,dimensions:dims};
   const sourceMap={sale:'invoices',purchase:'purchases',payment:'payments',receipt:'payments',expense:'expenses',income:'expenses'};
   const source=sourceMap[row.data.sourceType]&&row.data.sourceId
     ?server.records.get(sourceMap[row.data.sourceType]+'|'+row.data.sourceId):null;
   server.records.delete('journalVouchers|'+id);
   [...server.records.values()].filter(x=>(x.collection==='journalLines'||x.collection==='journalLineDimensions')&&x.data.voucherId===id)
     .forEach(x=>server.records.delete(x.collection+'|'+x.id));
   if(source){source.data.accountingStatus='draft';source.data.documentStatus='draft';source.data.journalVoucherId=null;}
   const snapshotBytes=JSON.stringify(snapshot).length;
   server.voucherEvents.push({action:'delete',voucherId:id,reason,snapshot,snapshotBytes});
   return {ok:true,deleted:id,sourceReset:!!source,snapshotBytes};
 });
 await page.exposeFunction('qaF0Stock',async args=>{
   server.stockMoves=server.stockMoves||[];
   const p=(args&&args.p_payload)||{};
   const dup=server.stockMoves.find(m=>m.idempotencyKey&&m.idempotencyKey===p.idempotencyKey);
   if(dup)return {data:{ok:true,movementId:dup.movementId,duplicate:true},error:null};
   const rec=Object.assign({},copy(p),{movementId:'SM-'+(server.stockMoves.length+1)});
   server.stockMoves.push(rec);
   return {data:{ok:true,movementId:rec.movementId,duplicate:false},error:null};
 });
 await page.exposeFunction('qaF0Write',async args=>{
   server.rpcCount++;
   if(server.failNext){server.failNext=false;server.failCount++;return {error:{message:'Network unavailable — isolated QA failure',code:'QA_NETWORK'}};}
   for(const row of args.p_upserts||[])server.records.set(row.collection+'|'+row.id,{collection:row.collection,id:row.id,data:copy(row.data)});
   for(const row of args.p_deletes||[])server.records.delete(row.collection+'|'+row.id);
   return {error:null};
 });
 await page.route(/https:\/\/[^/]*supabase\.co\//,route=>route.abort());
}
async function authenticatedMockBrowser(page){
 await page.goto(BASE,{waitUntil:'domcontentloaded'});
 // The synthetic account must not race the organization entitlement wrapper.
 // Function availability precedes completion of asynchronously loaded ERP modules.
 await page.waitForFunction(()=>typeof enterApp==='function'&&typeof commitSaveInvoice==='function'&&
   typeof pullAll==='function'&&window.FinoraStartupStatus?.extensionsReady===true&&
   window.FinoraStartupStatus?.failedExtensionCount===0&&
   window.FinoraStartupStatus?.authChecked===true,{timeout:20000});
 await page.evaluate(async()=>{
   window.__FINORA_PRINT_TEST_MODE=true;
   window.__f0Alerts=[];
   window.alert=m=>window.__f0Alerts.push(String(m));
   window.confirm=()=>false;
   fetchCurrentUser=async()=>({id:'FINORA_F0_FIXTURE_ONLY',username:'qa-only',email:'qa@example.invalid',fullName:'QA F0',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
   maybeMigrateLegacyData=()=>{};
   sb.from=collection=>({
     select:()=>({
       order(){return this;},
       async range(from,to){const rows=(await window.qaF0Read()).filter(r=>r.collection).sort((a,b)=>a.collection.localeCompare(b.collection)||a.id.localeCompare(b.id));return {data:rows.slice(from,to+1),error:null};}
     })
   });
   sb.rpc=async(name,args)=>{
     // قرارداد انبار (مرحلهٔ ۳): موجودی سرورمحور است و رد آن فروش را متوقف می‌کند.
     if(name==='finora_stock_move')return await window.qaF0Stock(args);
     // Supabase rpc برمی‌گرداند {data,error}؛ شبیه‌ساز باید همان قرارداد را
     // رعایت کند، وگرنه موتور ثبت پاسخ خالی می‌بیند.
     if(name==='finora_post_source_event'){const r=await window.qaF0PostSource(args);return r.error?{data:null,error:r.error}:{data:r,error:null};}
     if(name==='finora_post_event'){const r=await window.qaF0PostEvent(args);return r.error?{data:null,error:r.error}:{data:r,error:null};}
     if(name==='finora_cheque_register_draft'){const r=await window.qaF0RegisterChequeDraft(args);return r.error?{data:null,error:r.error}:{data:r,error:null};}
     if(name==='finora_update_source_event'){const r=await window.qaF0UpdateSource(args);return r.error?{data:null,error:r.error}:{data:r,error:null};}
     // قرارداد فروش اتمیک: گردش انبار و سند در یک درخواست. در این آزمون موجودی
     // همیشه کافی است؛ هدف، شمارش سند و یکتایی آن است.
     if(name==='finora_post_sale'){
       const payload=args.p_payload||{};
       const movements=[];
       for(const l of (payload.stockLines||[])){
         const r=await window.qaF0Stock({p_payload:{warehouseCode:payload.warehouseCode,itemCode:l.itemCode,
           kind:'out',qty:l.qty,unitCost:l.unitCost,date:payload.date||(payload.event&&payload.event.date),
           sourceType:'sale',sourceId:payload.event&&payload.event.sourceId,
           idempotencyKey:'sale|'+(payload.event&&payload.event.sourceId)+'|'+payload.warehouseCode+'|'+l.itemCode+'|'+movements.length}});
         if(r.error)return {data:null,error:r.error};
         movements.push(r.data);
       }
       const r=await window.qaF0PostSource({p_event:payload.event});
       if(r.error)return {data:null,error:r.error};
       return {data:Object.assign({},r,{ok:true,movements}),error:null};
     }
     if(name==='finora_voucher_transition'){const r=await window.qaF0VoucherTransition(args);return r.error?{data:null,error:r.error}:{data:r,error:null};}
     if(name==='finora_voucher_return_to_draft'){const r=await window.qaF0ReturnVoucherToDraft(args);return r.error?{data:null,error:r.error}:{data:r,error:null};}
     if(name==='finora_voucher_delete'){const r=await window.qaF0DeleteDraftVoucher(args);return r.error?{data:null,error:r.error}:{data:r,error:null};}
     if(name==='finora_voucher_direct_delete'){const r=await window.qaF0DeleteVoucher(args);return r.error?{data:null,error:r.error}:{data:r,error:null};}
     if(name!=='finora_sync_records')throw Error('Unexpected RPC '+name);
     const w=await window.qaF0Write(args);return {data:null,error:w.error||null};
   };
   await enterApp({id:'FINORA_F0_FIXTURE_ONLY'});
   document.querySelectorAll('.modal-backdrop.active').forEach(x=>x.classList.remove('active'));
   switchView('view-invoices');
 });
 await expect(page.locator('#auth-screen')).toBeHidden();
 await expect(page.locator('#invoice-company-id option[value="QA_CO"]')).toHaveCount(1);
 await expect(page.locator('#invoice-items-table-body .row-product-select').first().locator('option[value="QA_PROD"]')).toHaveCount(1);
}

// این هارنس سرور شماره‌گذاری ندارد. jePost در حالت «سرور هست ولی پیش‌نمایش
// نرسیده» عمداً خطا می‌دهد؛ برای اینکه آزمون همان مسیر واقعی را بپیماید بی‌آنکه
// شمارهٔ حدسی ساخته شود، محیط صریحاً «بی‌سرور» اعلام می‌شود. گارد برداشته
// نمی‌شود — آزمون وضعیت محیط خودش را می‌گوید.
// کلید در سطح window است، نه datastore، چون datastore با هر بارگذاری مجدد
// بازسازی می‌شود.
async function declareServerlessNumbering(page){
 await page.evaluate(()=>{window.__FINORA_SERVERLESS_NUMBERING=true;});
}
// و پیش از *هر* بارگذاری صفحه نصب می‌شود، چون addInitScript بعد از goto
// صفحهٔ بارگذاری‌شده را پوشش نمی‌دهد.
async function installServerlessInit(page){
 await page.addInitScript(()=>{window.__FINORA_SERVERLESS_NUMBERING=true;});
}
async function fillInvoice(page,number,qty){
 // The native invoice-kind/contact selectors are hidden by the unified commercial combobox.
 // Drive their real DOM change handlers, not Playwright visibility on replaced native selects.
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
 await page.locator('#invoice-items-table-body .row-quantity').first().fill(String(qty));
 await page.locator('#invoice-items-table-body .row-quantity').first().dispatchEvent('input');
}

test('invoice and purchase registers isolate companies selected in Settings; no ALL fallback or cross-company edit',async({page})=>{
 const server=fakeServer();
 const sale=(id,companyId,number)=>({companyId,kind:'non_formal',kindLabel:'غیررسمی',number,date:'1405/07/19',
  contactId:'QA_CONTACT',contactName:'طرف حساب آزمایشی',items:[{prodId:'QA_PROD',qty:1,price:1500}],grandTotal:1500,
  documentStatus:'draft',accountingStatus:'draft'});
 const purchase=(id,companyId,number)=>({companyId,number,date:'1405/07/19',supplierId:'QA_CONTACT',
  supplierName:'تأمین‌کننده آزمایشی',items:[{prodId:'QA_PROD',qty:1,price:100}],grandTotal:100,accountingStatus:'draft'});
 server.records.set('companies|QA_CO_B',{collection:'companies',id:'QA_CO_B',data:{name:'شرکت دوم آزمون'}});
 for(const [collection,id,data] of [
  ['invoices','INV_SCOPE_A',sale('INV_SCOPE_A','QA_CO','INV-COMPANY-A')],
  ['invoices','INV_SCOPE_B',sale('INV_SCOPE_B','QA_CO_B','INV-COMPANY-B')],
  ['invoices','INV_LEGACY_UNSCOPED',sale('INV_LEGACY_UNSCOPED','', 'INV-LEGACY')],
  ['purchases','PUR_SCOPE_A',purchase('PUR_SCOPE_A','QA_CO','PUR-COMPANY-A')],
  ['purchases','PUR_SCOPE_B',purchase('PUR_SCOPE_B','QA_CO_B','PUR-COMPANY-B')]
 ])server.records.set(collection+'|'+id,{collection,id,data});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const archive=page.locator('#invoice-archive-table-body');
 const purchases=page.locator('#pur-list-body');
 await expect(archive).toContainText('INV-COMPANY-A');
 await expect(archive).not.toContainText('INV-COMPANY-B');
 await expect(archive).not.toContainText('INV-LEGACY');
 await expect(purchases).toContainText('PUR-COMPANY-A');
 await expect(purchases).not.toContainText('PUR-COMPANY-B');
 await expect(page.locator('#filter-invoice-company')).toBeDisabled();
 await expect(page.locator('#filter-invoice-company option')).toHaveCount(1);
 await expect(page.locator('#filter-invoice-company option[value="ALL"]')).toHaveCount(0);
 await expect(page.locator('#invoice-company-id')).toBeDisabled();
 await expect(page.locator('#invoice-company-id')).toHaveValue('QA_CO');
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-document-management-body')).toContainText('INV-COMPANY-A');
 await expect(page.locator('#finora-document-management-body')).not.toContainText('INV-COMPANY-B');
 await expect(page.locator('#finora-purchase-document-management-body')).toContainText('PUR-COMPANY-A');
 await expect(page.locator('#finora-purchase-document-management-body')).not.toContainText('PUR-COMPANY-B');
 // A settings change refreshes all three surfaces without new login.
 await page.evaluate(()=>setDefaultCompany('QA_CO_B'));
 await expect(page.locator('#invoice-company-id')).toHaveValue('QA_CO_B');
 await expect(archive).toContainText('INV-COMPANY-B');
 await expect(archive).not.toContainText('INV-COMPANY-A');
 await expect(purchases).toContainText('PUR-COMPANY-B');
 await expect(purchases).not.toContainText('PUR-COMPANY-A');
 await expect(page.locator('#finora-document-management-body')).toContainText('INV-COMPANY-B');
 await expect(page.locator('#finora-document-management-body')).not.toContainText('INV-COMPANY-A');
 await expect(page.locator('#finora-purchase-document-management-body')).toContainText('PUR-COMPANY-B');
 await expect(page.locator('#finora-purchase-document-management-body')).not.toContainText('PUR-COMPANY-A');
 // Direct stale entrypoint cannot open an off-company draft.
 await page.evaluate(()=>{switchView('view-invoices');editInvoice('INV_SCOPE_A')});
 await expect(page.locator('#edit-invoice-id')).toHaveValue('');
 await page.evaluate(()=>{switchView('view-invoices');editInvoice('INV_SCOPE_B')});
 await expect(page.locator('#edit-invoice-id')).toHaveValue('INV_SCOPE_B');
 // Changing company while a form is open clears that edit context.
 await page.evaluate(()=>setDefaultCompany('QA_CO'));
 await expect(page.locator('#edit-invoice-id')).toHaveValue('');
 await expect(page.locator('#invoice-company-id')).toHaveValue('QA_CO');
 await expect(archive).toContainText('INV-COMPANY-A');
 await expect(archive).not.toContainText('INV-COMPANY-B');
 await expect(purchases).toContainText('PUR-COMPANY-A');
 await expect(purchases).not.toContainText('PUR-COMPANY-B');
 // Both originals are preserved in storage.
 expect(await page.evaluate(()=>getMyInvoices().filter(x=>x.id.startsWith('INV_SCOPE_')).length)).toBe(2);
 expect(await page.evaluate(()=>getMyPurchases().filter(x=>x.id.startsWith('PUR_SCOPE_')).length)).toBe(2);
 await page.waitForFunction(()=>!syncPending&&!syncRunning);
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await expect(page.locator('#invoice-company-id')).toHaveValue('QA_CO');
 await expect(page.locator('#invoice-archive-table-body')).toContainText('INV-COMPANY-A');
 await expect(page.locator('#invoice-archive-table-body')).not.toContainText('INV-COMPANY-B');
});
test('formal invoice remains editable draft across server reload; explicit posting creates exactly one balanced voucher',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await fillInvoice(page,'FIN-DRAFT-001',2);
 await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server).length,{timeout:13000}).toBe(1);
 expect(remoteInvoices(server)[0].accountingStatus).toBe('draft');
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(0);
 const id=remoteInvoices(server)[0].id;
 // A saved formal draft prints its complete invoice; the print UI must not stamp it
 // as provisional. The underlying draft state and zero-posting invariant remain.
 await page.evaluate(x=>renderAndPrintDirect(x),id);
 await expect(page.locator('#printable-invoice')).toContainText('FIN-DRAFT-۰۰۱');
 await expect(page.locator('#printable-invoice')).toContainText('۳٬۰۰۰');
 await expect(page.locator('#printable-invoice')).not.toContainText('پیش‌نویس — غیرقطعی');
 await expect(page.locator('#printable-invoice [style*="rotate(-12deg)"]')).toHaveCount(0);
 const isolatedPrint=page.frameLocator('#finora-print-frame').locator('#finora-print-document');
 await expect(isolatedPrint).toContainText('FIN-DRAFT-۰۰۱');
 await expect(isolatedPrint).not.toContainText('پیش‌نویس — غیرقطعی');
 expect(remoteInvoices(server)[0].accountingStatus).toBe('draft');
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(0);
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(x=>editInvoice(x),id);
 await expect(page.locator('#edit-invoice-id')).toHaveValue(id);
 await page.locator('#invoice-items-table-body .row-quantity').first().fill('3');
 await page.locator('#invoice-items-table-body .row-quantity').first().dispatchEvent('input');
 await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server)[0]?.grandTotal,{timeout:13000}).toBe(4500);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-document-management-body')).toContainText('FIN-DRAFT-001');
 await expect(page.locator('#finora-document-management-body')).toContainText('پیش‌نویس');
 await page.locator('#finora-document-management-body [data-doc-action="post"]').click();
 // Show a confirmation requiring explicit intent; no automatic posting on Save.
 await expect.poll(()=>remoteInvoices(server)[0].accountingStatus,{timeout:3000}).toBe('draft');
 await page.evaluate(()=>{window.confirm=()=>true});
 await page.locator('#finora-document-management-body [data-doc-action="post"]').click();
 await expect.poll(()=>remoteInvoices(server)[0]?.accountingStatus,{timeout:13000}).toBe('posted');
 const posted=remoteInvoices(server)[0];
 const vouchers=[...server.records.values()].filter(x=>x.collection==='journalVouchers');
 const lines=[...server.records.values()].filter(x=>x.collection==='journalLines');
 expect(vouchers).toHaveLength(1);
 expect(vouchers[0].data.status).toBe('posted');
 expect(lines.length).toBeGreaterThanOrEqual(2);
 expect(lines.reduce((t,x)=>t+Number(x.data.debit||0),0)).toBe(4500);
 expect(lines.reduce((t,x)=>t+Number(x.data.credit||0),0)).toBe(4500);
 expect(posted.journalVoucherId).toBe(vouchers[0].id);
 // Repeat post must be idempotent, and posted source cannot be edited or overwritten.
 await page.evaluate(x=>finalizeInvoiceDocument(x),id);
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(1);
 await page.evaluate(x=>editInvoice(x),id);
 await expect(page.locator('#edit-invoice-id')).toHaveValue('');
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const saved=await page.evaluate(x=>getMyInvoices().find(i=>i.id===x),id);
 expect(saved.documentStatus).toBe('posted');
 expect(saved.grandTotal).toBe(4500);
 expect(saved.documentVersion).toBe(2);
});
test('posted sale can be returned to an editable corrective draft; original voucher stays immutable and balances',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await fillInvoice(page,'PILOT-SALE-001',2);await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server).length,{timeout:13000}).toBe(1);
 const originalId=remoteInvoices(server)[0].id;
 await page.evaluate(id=>finalizeInvoiceDocument(id),originalId);
 await expect.poll(()=>remoteInvoices(server)[0]?.accountingStatus,{timeout:13000}).toBe('posted');
 const before=remoteInvoices(server)[0],originalVoucherId=before.journalVoucherId;
 const originalLines=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===originalVoucherId).map(copy);
 const result=await page.evaluate(id=>reopenPostedInvoiceAsDraft(id,'تصحیح تعداد پایلوت'),originalId);
 expect(result).toBeTruthy();expect(result).not.toBe(originalId);
 await expect.poll(()=>remoteInvoices(server).length,{timeout:13000}).toBe(2);
 const after=remoteInvoices(server),original=after.find(i=>i.id===originalId),draft=after.find(i=>i.id===result);
 expect(original.grandTotal).toBe(3000);
 expect(original.journalVoucherId).toBe(originalVoucherId);
 expect(draft.correctsInvoiceId).toBe(originalId);
 expect(draft.documentStatus).toBe('draft');
 expect(draft.journalVoucherId).toBeUndefined();
 expect(draft.number).not.toBe(original.number);
 const allVouchers=[...server.records.values()].filter(x=>x.collection==='journalVouchers');
 expect(allVouchers).toHaveLength(2);
 expect(allVouchers.find(x=>x.id===originalVoucherId).data.status).toBe('reversed');
 const reversal=allVouchers.find(x=>x.id!==originalVoucherId);
 expect(reversal.data.status).toBe('posted');
 expect(originalLines).toEqual([...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===originalVoucherId).map(copy));
 expect(await page.evaluate(id=>invoiceDocumentStatus(getMyInvoices().find(x=>x.id===id)),originalId)).toBe('reversed');
 // The replacement source uses the normal draft editor and preserves provenance.
 await page.evaluate(id=>editInvoice(id),result);
 await expect(page.locator('#edit-invoice-id')).toHaveValue(result);
 await page.locator('#invoice-items-table-body .row-quantity').first().fill('3');
 await page.locator('#invoice-items-table-body .row-quantity').first().dispatchEvent('input');
 await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server).find(x=>x.id===result)?.grandTotal,{timeout:13000}).toBe(4500);
 await page.evaluate(id=>finalizeInvoiceDocument(id),result);
 await expect.poll(()=>remoteInvoices(server).find(x=>x.id===result)?.accountingStatus,{timeout:13000}).toBe('posted');
 const later=[...server.records.values()].filter(x=>x.collection==='journalVouchers');
 expect(later).toHaveLength(3);
 expect(later.find(x=>x.id===originalVoucherId).data.status).toBe('reversed');
 const lines=[...server.records.values()].filter(x=>x.collection==='journalLines');
 for(const v of later){
  const subset=lines.filter(l=>l.data.voucherId===v.id);
  expect(subset.reduce((t,l)=>t+Number(l.data.debit||0),0)).toBe(subset.reduce((t,l)=>t+Number(l.data.credit||0),0));
 }
 // Reopening the same historical voucher again is blocked.
 const retry=await page.evaluate(async id=>{try{await reopenPostedInvoiceAsDraft(id,'تکرار');return 'unexpected'}catch(e){return String(e.message)}},originalId);
 expect(retry).not.toBe('unexpected');
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const persisted=await page.evaluate(id=>({old:invoiceDocumentStatus(getMyInvoices().find(x=>x.id===id)),drafts:getMyInvoices().filter(i=>i.correctsInvoiceId===id).map(i=>i.accountingStatus)}),originalId);
 expect(persisted.old).toBe('reversed');
 expect(persisted.drafts).toEqual(['posted']);
});

test('pilot manual journal correction uses server transitions, balanced repost and auditable cancellation',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const first=await page.evaluate(()=>{
  const v=jeCreateDraft({number:'8801',refNumber:'8801',draftNumber:'8801',date:'1405/07/19',description:'ثبت آزمایشی',sourceType:'manual',
   lines:[{accountId:'A_CASH',debit:1000,credit:0},{accountId:'A_REV',debit:0,credit:1000}]});
  return v.id;
 });
 // Submit immediately after local draft creation: the UI must flush the
 // debounced datastore write before the server-authoritative transition RPC.
 await page.evaluate(async id=>{
  if(!await jePostUi(id))throw new Error('submit RPC failed');
  if(!await jeReviewUi(id))throw new Error('review RPC failed');
  if(!await jeFinalizeUi(id))throw new Error('finalize RPC failed');
 },first);
 const oldLineData=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===first).map(copy);
 const ids=await page.evaluate(async id=>{
  if(!await jeTransitionUi(id,'reverse','اشتباه مبلغ آزمایشی'))throw new Error('reverse RPC failed');
  const reversal=getMyJournalVouchers().find(x=>x.reversalOf===id);
  if(!reversal)throw new Error('server reversal voucher missing after refresh');
  const draft=jeCopyVoucherToDraft(id);
  draft.correctionOfVoucherId=id;draft.correctionReversalId=reversal.id;draft.correctionReason='اشتباه مبلغ آزمایشی';
  saveDatastore();
  return {draft:draft.id,reversal:reversal.id,old:id};
 },first);
 await page.evaluate(id=>jeUpdateDraft(id,{date:'1405/07/19',description:'اصلاح مبلغ به ۲۰۰۰',
  lines:[{accountId:'A_CASH',debit:2000,credit:0},{accountId:'A_REV',debit:0,credit:2000}]}),ids.draft);
 const details=await page.evaluate(async({draft,old})=>{
  if(!await jePostUi(draft))throw new Error('corrective draft submit RPC failed');
  if(!await jeReviewUi(draft))throw new Error('corrective draft review RPC failed');
  if(!await jeFinalizeUi(draft))throw new Error('corrective draft finalize RPC failed');
  return {old:getMyJournalVouchers().find(x=>x.id===old).status,new:getMyJournalVouchers().find(x=>x.id===draft).status,trial:jeTrialBalance()};
 },ids);
 expect(details.old).toBe('reversed');expect(details.new).toBe('posted');
 expect(details.trial.find(x=>x.accountId==='A_CASH').balance).toBe(2000);
 await page.evaluate(async id=>{if(!await jeTransitionUi(id,'reverse','ابطال پس از آزمون'))throw new Error('cancellation RPC failed');},ids.draft);
 await expect.poll(()=>[...server.records.values()].filter(x=>x.collection==='journalVouchers').length,{timeout:13000}).toBe(4);
 const final=await page.evaluate(()=>jeTrialBalance());
 expect(final.reduce((sum,row)=>sum+row.debit-row.credit,0)).toBe(0);
 expect(final.find(x=>x.accountId==='A_CASH').balance).toBe(0);
 expect(oldLineData).toEqual([...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===first).map(copy));
 const rows=[...server.records.values()].filter(x=>x.collection==='journalVouchers');
 expect(rows.find(x=>x.id===first).data.status).toBe('reversed');
 expect(rows.find(x=>x.id===ids.draft).data.status).toBe('reversed');
 expect(server.voucherEvents.map(x=>x.action)).toEqual(['submit','review','finalize','reverse','submit','review','finalize','reverse']);
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 expect(await page.evaluate(()=>jeTrialBalance().find(x=>x.accountId==='A_CASH').balance)).toBe(0);
});
test('journal lifecycle fails closed when the server transition bridge is absent',async({page})=>{
 const server=fakeServer();
 server.records.set('journalVouchers|JV-FAIL-CLOSED',{collection:'journalVouchers',id:'JV-FAIL-CLOSED',data:{
  id:'JV-FAIL-CLOSED',companyId:'QA_CO',status:'draft',sourceType:'manual',sourceId:'',ownerUserId:'FINORA_F0_FIXTURE_ONLY'
 }});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>{window.jeServerTransition=undefined;});
 const result=await page.evaluate(async()=>await jeSubmitUi('JV-FAIL-CLOSED'));
 expect(result).toBe(false);
 expect(server.records.get('journalVouchers|JV-FAIL-CLOSED').data.status).toBe('draft');
 expect(server.rpcCount).toBe(0);
 expect(await page.evaluate(()=>getMyJournalVouchers().find(x=>x.id==='JV-FAIL-CLOSED').status)).toBe('draft');
});

test('journal lifecycle blocks transition when pending draft sync fails',async({page})=>{
 const server=fakeServer();
 server.records.set('journalVouchers|JV-SYNC-FAIL',{collection:'journalVouchers',id:'JV-SYNC-FAIL',data:{
  id:'JV-SYNC-FAIL',companyId:'QA_CO',status:'draft',sourceType:'manual',sourceId:'',ownerUserId:'FINORA_F0_FIXTURE_ONLY'
 }});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);
 await page.evaluate(()=>{
  syncPending=true;syncRunning=false;syncLastError=null;
  runSync=async()=>{syncPending=false;syncLastError=new Error('QA sync denied');return false;};
 });
 const result=await page.evaluate(async()=>await jeSubmitUi('JV-SYNC-FAIL'));
 expect(result).toBe(false);
 expect(server.rpcCount).toBe(0);
 expect(server.records.get('journalVouchers|JV-SYNC-FAIL').data.status).toBe('draft');
});

test('journal transition aborts when organization changes during pending-write flush',async({page})=>{
 const server=fakeServer();
 server.records.set('journalVouchers|JV-ORG-SWITCH',{collection:'journalVouchers',id:'JV-ORG-SWITCH',data:{
  id:'JV-ORG-SWITCH',companyId:'QA_CO',fiscalYearId:'FY_QA',status:'draft',sourceType:'manual',sourceId:'',
  ownerUserId:'FINORA_F0_FIXTURE_ONLY',createdBy:'FINORA_F0_FIXTURE_ONLY'
 }});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);
 const observed=await page.evaluate(async()=>{
  const oldFlush=window.jeFlushPendingWrites;
  window.__contextAlert='';
  window.alert=(message)=>{window.__contextAlert=String(message);};
  currentUser.organizationId='QA_ORG';
  window.jeFlushPendingWrites=async()=>{currentUser.organizationId='QA_OTHER';return true;};
  try{
   const result=await jeSubmitUi('JV-ORG-SWITCH');
   return {result,org:currentUser.organizationId,alert:window.__contextAlert};
  }finally{window.jeFlushPendingWrites=oldFlush;}
 });
 expect(observed.result).toBe(false);
 expect(observed.org).toBe('QA_OTHER');
 expect(observed.alert).toMatch(/سازمان فعال/);
 expect(server.rpcCount).toBe(0);
 expect(server.records.get('journalVouchers|JV-ORG-SWITCH').data.status).toBe('draft');
});

test('organization-scoped runSync reports success when server accepts pending writes',async({page})=>{
 const server=fakeServer();
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);
 const observed=await page.evaluate(async()=>{
  currentUser.organizationId='QA_ORG';
  syncPending=true;syncRunning=false;syncLastError=null;
  if(typeof syncTimer!=='undefined')clearTimeout(syncTimer);
  const oldCompute=computeDiff,oldRpc=sb.rpc;
  let computeCalls=0,syncCalls=0,syncOrgId=null;
  computeDiff=()=>++computeCalls===1
   ? {up:[{coll:'contacts',id:'QA_CONTACT',key:'contacts|QA_CONTACT',s:'server-accepted',payload:{id:'QA_CONTACT'}}],del:[]}
   : {up:[],del:[]};
  sb.rpc=async(name,args)=>{
   if(name==='finora_sync_records'){syncCalls++;syncOrgId=args.p_organization_id;return {data:{ok:true},error:null};}
   return oldRpc(name,args);
  };
  try{
   await jeFlushPendingWrites(1200);
   return {ok:true,syncCalls,syncOrgId,syncPending,error:String(syncLastError||'')};
  }catch(error){
   return {ok:false,syncCalls,syncPending,error:String(error?.message||error)};
  }finally{computeDiff=oldCompute;sb.rpc=oldRpc;}
 });
 expect(observed).toMatchObject({ok:true,syncCalls:1,syncOrgId:'QA_ORG',syncPending:false,error:''});
});

test('rejected voucher returns to draft through the transition RPC',async({page})=>{
 const server=fakeServer();
 server.records.set('journalVouchers|JV-WITHDRAW',{collection:'journalVouchers',id:'JV-WITHDRAW',data:{
  id:'JV-WITHDRAW',companyId:'QA_CO',status:'rejected',sourceType:'manual',sourceId:'',
  ownerUserId:'FINORA_F0_FIXTURE_ONLY',statusReason:'نیازمند اصلاح'
 }});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);
 await page.evaluate(()=>{window.prompt=()=>'اصلاح مورد درخواست بازبین';});
 const result=await page.evaluate(async()=>await jeReturnRejectedToDraftUi('JV-WITHDRAW'));
 expect(result).toBe(true);
 expect(server.records.get('journalVouchers|JV-WITHDRAW').data.status).toBe('draft');
 expect(server.voucherEvents.map(x=>x.action)).toEqual(['return_to_draft']);
 expect(await page.evaluate(()=>getMyJournalVouchers().find(x=>x.id==='JV-WITHDRAW').status)).toBe('draft');
});

test('test-mode voucher reopen uses the server snapshot and resets the linked source status',async({page})=>{
 const server=fakeServer();server.testMode=true;
 server.records.set('journalVouchers|JV-REOPEN',{collection:'journalVouchers',id:'JV-REOPEN',data:{
  id:'JV-REOPEN',companyId:'QA_CO',status:'posted',sourceType:'payment',sourceId:'PAY-REOPEN',
  finalNumber:'F-REOPEN',ownerUserId:'FINORA_F0_FIXTURE_ONLY'
 }});
 server.records.set('payments|PAY-REOPEN',{collection:'payments',id:'PAY-REOPEN',data:{
  id:'PAY-REOPEN',companyId:'QA_CO',accountingStatus:'posted',documentStatus:'posted',journalVoucherId:'JV-REOPEN'
 }});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);
 await page.evaluate(()=>{window.finoraTestModeState=async()=>({known:true,enabled:true});window.prompt=()=>'بازگشایی آزمایشی';window.confirm=()=>true;});
 const result=await page.evaluate(async()=>await jeReturnToDraftUi('JV-REOPEN'));
 expect(result).toBe(true);
 expect(server.records.get('journalVouchers|JV-REOPEN').data.status).toBe('draft');
 expect(server.records.get('payments|PAY-REOPEN').data.accountingStatus).toBe('draft');
 expect(server.records.get('payments|PAY-REOPEN').data.documentStatus).toBe('draft');
 expect(server.voucherEvents).toHaveLength(1);
 expect(server.voucherEvents[0].snapshotBytes).toBeGreaterThan(0);
});

test('ordinary draft deletion uses the audited pre-posting RPC without requiring test mode',async({page})=>{
 const server=fakeServer();
 server.records.set('journalVouchers|JV-DELETE',{collection:'journalVouchers',id:'JV-DELETE',data:{
  id:'JV-DELETE',companyId:'QA_CO',status:'draft',sourceType:'manual',sourceId:'',
  createdBy:USER,ownerUserId:USER
 }});
 server.records.set('journalLines|JL-DELETE',{collection:'journalLines',id:'JL-DELETE',data:{
  id:'JL-DELETE',voucherId:'JV-DELETE',accountId:'A_CASH',debit:100,credit:0
 }});
 server.records.set('journalLineDimensions|JD-DELETE',{collection:'journalLineDimensions',id:'JD-DELETE',data:{
  id:'JD-DELETE',voucherId:'JV-DELETE',journalLineId:'JL-DELETE',dimensionType:'counterparty',dimensionId:'QA_CONTACT'
 }});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);
 await page.evaluate(()=>{
  window.prompt=()=>'حذف پیش‌نویس';window.confirm=()=>true;
  window.__deleteFlushCalls=0;
  window.jeFlushPendingWrites=async()=>{window.__deleteFlushCalls++;return true;};
 });
 const result=await page.evaluate(async()=>await jeDeleteUi('JV-DELETE'));
 expect(result).toBe(true);
 expect(await page.evaluate(()=>window.__deleteFlushCalls)).toBe(1);
 expect(server.records.has('journalVouchers|JV-DELETE')).toBe(false);
 expect(server.records.has('journalLines|JL-DELETE')).toBe(false);
 expect(server.records.has('journalLineDimensions|JD-DELETE')).toBe(false);
 expect(server.voucherEvents).toHaveLength(1);
 expect(server.voucherEvents[0].action).toBe('delete');
 expect(server.voucherEvents[0].reason).toBe('حذف پیش‌نویس');
});


test('source-linked vouchers stay in their source module and cannot be deleted from the manual journal queue',async({page})=>{
 const server=fakeServer();
 const voucher=(id,status,sourceType,sourceId)=>({id,companyId:'QA_CO',fiscalYearId:'FY_QA',status,
  sourceType,sourceId,number:id,description:id,totalDebit:100,totalCredit:100,ownerUserId:USER,createdBy:USER});
 for(const v of [
  voucher('JV-MANUAL-DRAFT','draft','manual',''),
  voucher('JV-SOURCE-DRAFT','draft','sale','INV-SOURCE'),
  voucher('JV-MANUAL-SUBMITTED','submitted','manual',''),
  voucher('JV-SOURCE-SUBMITTED','submitted','sale','INV-SOURCE-2'),
  {...voucher('JV-INVALID-REVERSAL','draft','reversal','JV-ORIGINAL'),voucherType:'manual',isReversal:true}
 ])server.records.set('journalVouchers|'+v.id,{collection:'journalVouchers',id:v.id,data:copy(v)});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>{window.alert=()=>{};renderJournal();switchView('view-journal');});
 const sourceRow=page.locator('#je-vouchers tr[data-voucher="JV-SOURCE-DRAFT"]');
 await expect(sourceRow).toContainText('مدیریت از ماژول سند منبع');
 await expect(sourceRow.getByRole('button',{name:'ارسال برای بازبینی'})).toHaveCount(0);
 await expect(sourceRow.getByRole('button',{name:'حذف موقت'})).toHaveCount(0);
 const invalidReversalRow=page.locator('#je-vouchers tr[data-voucher="JV-INVALID-REVERSAL"]');
 await expect(invalidReversalRow.getByRole('button',{name:'ارسال برای بازبینی'})).toHaveCount(0);
 await expect(invalidReversalRow.getByRole('button',{name:'حذف موقت'})).toHaveCount(0);
 const manualRow=page.locator('#je-vouchers tr[data-voucher="JV-MANUAL-DRAFT"]');
 await expect(manualRow.getByRole('button',{name:'ارسال برای بازبینی'})).toHaveCount(1);
 await expect(manualRow.getByRole('button',{name:'حذف موقت'})).toHaveCount(1);
 await expect(page.locator('#je-review-queue')).not.toContainText('JV-SOURCE-SUBMITTED');
 await expect(page.locator('#je-review-queue')).toContainText('JV-MANUAL-SUBMITTED');
 const before=server.rpcCount;
 const blocked=await page.evaluate(async()=>await jeDeleteUi('JV-SOURCE-DRAFT'));
 expect(blocked).toBe(false);
 expect(server.rpcCount).toBe(before);
});

test('pilot cancellation preserves posted invoice record while only unposted drafts can be deleted',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await fillInvoice(page,'PILOT-CANCEL-001',2);await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server).length,{timeout:13000}).toBe(1);
 const invoiceId=remoteInvoices(server)[0].id;
 await page.evaluate(id=>finalizeInvoiceDocument(id),invoiceId);
 const original=remoteInvoices(server)[0];
 expect(original.accountingStatus).toBe('posted');
 const blocked=await page.evaluate(id=>{try{deleteInvoicePilotDraft(id);return 'unexpected'}catch(e){return String(e.message)}},invoiceId);
 expect(blocked).not.toBe('unexpected');
 await page.evaluate(id=>cancelPostedInvoicePilot(id,'ابطال سند پایلوت'),invoiceId);
 await expect.poll(()=>[...server.records.values()].filter(x=>x.collection==='journalVouchers').length,{timeout:13000}).toBe(2);
 expect(remoteInvoices(server)[0].id).toBe(invoiceId);
 expect(remoteInvoices(server)[0].grandTotal).toBe(original.grandTotal);
 const status=await page.evaluate(id=>invoiceDocumentStatus(getMyInvoices().find(x=>x.id===id)),invoiceId);
 expect(status).toBe('reversed');
 const bad=await page.evaluate(async id=>{try{await reopenPostedInvoiceAsDraft(id,'تکرار');return 'unexpected'}catch(e){return String(e.message)}},invoiceId);
 expect(bad).not.toBe('unexpected');
 // A separate never-posted invoice may be deleted; posted history stays intact.
 await fillInvoice(page,'PILOT-DELETE-DRAFT-001',1);await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server).length,{timeout:13000}).toBe(2);
 const draft=remoteInvoices(server).find(x=>x.number==='PILOT-DELETE-DRAFT-001');
 expect(draft).toBeTruthy();
 await page.evaluate(id=>deleteInvoicePilotDraft(id),draft.id);
 await expect.poll(()=>remoteInvoices(server).length,{timeout:13000}).toBe(1);
 expect(remoteInvoices(server)[0].id).toBe(invoiceId);
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(2);
});

function remotePurchases(server){return [...server.records.values()].filter(x=>x.collection==='purchases').map(x=>copy(x.data));}
async function createPostedPurchase(page,server,number='PILOT-PUR-001',qty=2){
 const id=await page.evaluate(({number,qty})=>{
  const p={id:'PUR-QA-'+number,ownerUserId:'FINORA_F0_FIXTURE_ONLY',companyId:'QA_CO',number,date:'1405/07/19',supplierId:'QA_CONTACT',supplierName:'خریدار آزمایشی',paymentMethod:'cash',warehouseId:'',projectId:'',items:[{prodId:'QA_PROD',prodName:'بلوک سیمانی',qty,unit:'عدد',price:100,lineTotal:qty*100}],grandTotal:qty*100,vat:0,accountingVersion:1};
  datastore.purchases.push(p);
 // فاز ۲: منبع خودکار موقت می‌سازد؛ برای این سناریو صریح قطعی می‌شود و
 // وضعیت منبع هم پس از قطعی‌سازی هم‌راستا می‌شود (سرور همین را برمی‌گرداند).
 const pv=jePostSourceRecord('purchase',p);
 if(pv && pv.status==='draft'){
  datastore.voucherFinalPreview='9003';
  jePost(pv.id);
  p.accountingStatus='posted';
  p.journalVoucherId=pv.id;
 }
 return p.id;
 },{number,qty});
 await expect.poll(()=>remotePurchases(server).find(x=>x.id===id)?.journalVoucherId,{timeout:13000}).toBeTruthy();
 return id;
}
test('pilot purchase: posted to corrective draft to edited balanced repost via document manager',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const originalId=await createPostedPurchase(page,server);
 const first=remotePurchases(server).find(x=>x.id===originalId);
 expect(first.accountingStatus).toBe('posted');
 const voucher=first.journalVoucherId;
 const untouched=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===voucher).map(copy);
 expect(await page.evaluate(()=>productMovement('QA_PROD').available)).toBe(2);
 await page.evaluate(()=>{
  window.confirm=()=>true;window.prompt=()=> 'اصلاح مقدار خرید';
  navigateShell('accounting','view-journal','documents');
 });
 await expect(page.locator('#finora-purchase-document-management-body')).toContainText('PILOT-PUR-001');
 await expect(page.locator('#finora-purchase-document-management-body button[data-doc-action="reopen"]')).toHaveCount(1);
 // Technical correction primitive remains available for pre-existing in-progress
 // drafts; the new employee UI correctly DOES NOT write on open.
 await page.locator('#finora-purchase-document-management-body button[data-doc-action="reopen"]').click();
 expect(remotePurchases(server)).toHaveLength(1);
 await page.evaluate(()=>purCancelEdit());
 await page.evaluate(id=>returnPostedPurchaseAsDraft(id,'تطبیق پیش‌نویس قدیمی'),originalId);
 await expect.poll(()=>remotePurchases(server).length,{timeout:14000}).toBe(2);
 const corrected=remotePurchases(server).find(x=>x.correctsPurchaseId===originalId);
 expect(corrected.documentStatus).toBe('draft');
 expect(corrected.journalVoucherId).toBeUndefined();
 expect(corrected.number).not.toBe(first.number);
 expect(await page.evaluate(()=>productMovement('QA_PROD').available)).toBe(0);
 expect(await page.evaluate(id=>purchaseDocumentStatus(getMyPurchases().find(x=>x.id===id)),originalId)).toBe('reversed');
 // Internal API fixture made a technical draft without clicking the employee form.
 await page.evaluate(id=>purEdit(id),corrected.id);
 await expect(page.locator('#pur-edit-id')).toHaveValue(corrected.id);
 await page.locator('#pur-items-body .pur-qty').first().fill('3');
 await page.locator('#pur-items-body .pur-qty').first().dispatchEvent('input');
 await page.locator('#pur-save-btn').click();
 await expect.poll(()=>remotePurchases(server).find(x=>x.id===corrected.id)?.grandTotal,{timeout:14000}).toBe(300);
 expect(await page.evaluate(()=>productMovement('QA_PROD').available)).toBe(0);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-purchase-document-management-body button[data-doc-action="post"]')).toHaveCount(1);
 await page.locator('#finora-purchase-document-management-body button[data-doc-action="post"]').click();
 await expect.poll(()=>remotePurchases(server).find(x=>x.id===corrected.id)?.accountingStatus,{timeout:14000}).toBe('posted');
 expect(await page.evaluate(()=>productMovement('QA_PROD').available)).toBe(3);
 const journal=[...server.records.values()].filter(x=>x.collection==='journalVouchers');
 expect(journal).toHaveLength(3);
 expect(journal.find(x=>x.id===voucher).data.status).toBe('reversed');
 expect(untouched).toEqual([...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===voucher).map(copy));
 for(const v of journal){
  const lines=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===v.id);
  expect(lines.reduce((s,l)=>s+Number(l.data.debit||0),0)).toBe(lines.reduce((s,l)=>s+Number(l.data.credit||0),0));
 }
 const retry=await page.evaluate(async id=>{try{await returnPostedPurchaseAsDraft(id,'تکرار');return 'unsafe'}catch(e){return String(e.message)}},originalId);
 expect(retry).not.toBe('unsafe');
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 expect(await page.evaluate(()=>productMovement('QA_PROD').available)).toBe(3);
});

test('pilot purchase denies paid/consumed source; cancels unallocated posting without erasing old voucher',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const purchaseId=await createPostedPurchase(page,server,'PILOT-PUR-GUARDS');
 // A payment allocation blocks both corrective reopen and cancellation.
 const blockedPayment=await page.evaluate(async id=>{
  datastore.payments.push({id:'QA-SETTLE',ownerUserId:currentUser.id,companyId:'QA_CO',direction:'outbound',invoiceType:'purchase',invoiceId:id,amount:10});
  try{await cancelPostedPurchasePilot(id,'ابطال');return 'unsafe'}catch(e){return String(e.message)}
 },purchaseId);
 expect(blockedPayment).toMatch(/پرداخت/);
 await page.evaluate(()=>{datastore.payments=datastore.payments.filter(x=>x.id!=='QA-SETTLE');});
 // Consumption means stock would become negative after purchase reversal.
 const blockedStock=await page.evaluate(async id=>{
  const sale={id:'QA-USE',ownerUserId:currentUser.id,companyId:'QA_CO',kind:'formal',documentStatus:'posted',items:[{prodId:'QA_PROD',qty:2}],grandTotal:200};
  datastore.invoices.push(sale);
  try{await returnPostedPurchaseAsDraft(id,'اصلاح');return 'unsafe'}catch(e){return String(e.message)}
 },purchaseId);
 expect(blockedStock).toMatch(/موجودی/);
 await page.evaluate(()=>{datastore.invoices=datastore.invoices.filter(x=>x.id!=='QA-USE');});
 await page.evaluate(id=>cancelPostedPurchasePilot(id,'ابطال خرید آزمایشی'),purchaseId);
 await expect.poll(()=>[...server.records.values()].filter(x=>x.collection==='journalVouchers').length,{timeout:14000}).toBe(2);
 expect(remotePurchases(server)).toHaveLength(1);
 const original=remotePurchases(server)[0];
 expect(original.id).toBe(purchaseId);
 expect(await page.evaluate(id=>purchaseDocumentStatus(getMyPurchases().find(x=>x.id===id)),purchaseId)).toBe('reversed');
 expect(await page.evaluate(()=>productMovement('QA_PROD').available)).toBe(0);
 expect(await page.evaluate(id=>{try{deletePurchasePilotDraft(id);return 'unsafe'}catch(e){return String(e.message)}},purchaseId)).not.toBe('unsafe');
});
test('seamless sale correction: opening and cancelling leaves ledger unchanged; saving retains visible identity, printing and audit',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await fillInvoice(page,'SAME-SALE-001',2);await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server).length,{timeout:13000}).toBe(1);
 const id=remoteInvoices(server)[0].id;await page.evaluate(x=>finalizeInvoiceDocument(x),id);
 await expect.poll(()=>remoteInvoices(server)[0]?.accountingStatus,{timeout:13000}).toBe('posted');
 const original=copy(remoteInvoices(server)[0]),initialLines=[...server.records.values()].filter(x=>x.collection==='journalLines').map(copy);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-document-management-body tr')).toHaveCount(1);
 await page.locator('#finora-document-management-body [data-doc-action="reopen"]').click();
 await expect(page.locator('#edit-invoice-id')).toHaveValue(id);
 await expect(page.locator('#invoice-number')).toHaveValue('SAME-SALE-001');
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(1);
 await page.evaluate(()=>cancelInvoiceEdit());
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(1);
 expect(remoteInvoices(server)).toHaveLength(1);
 await page.evaluate(x=>beginInvoiceAmendment(x),id);
 await page.locator('#invoice-items-table-body .row-quantity').first().fill('3');
 await page.locator('#invoice-items-table-body .row-quantity').first().dispatchEvent('input');
 await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server).filter(x=>x.correctsInvoiceId===id&&x.accountingStatus==='posted').length,{timeout:20000}).toBe(1);
 expect(remoteInvoices(server)).toHaveLength(2);expect(remoteInvoices(server).find(x=>x.id===id)).toEqual(original);
 const current=remoteInvoices(server).find(x=>x.correctsInvoiceId===id);
 expect(current.grandTotal).toBe(4500);
 expect(current.number).not.toBe(original.number);
 const visible=await page.evaluate(()=>invoiceVisibleRecords().map(x=>({id:x.id,number:invoiceVisibleNumber(x)})));
 expect(visible).toEqual([{id:current.id,number:'SAME-SALE-001'}]);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-document-management-body tr')).toHaveCount(1);
 await expect(page.locator('#finora-document-management-body')).toContainText('SAME-SALE-001');
 await expect(page.locator('#finora-document-management-body')).not.toContainText('-اصلاح');
 await page.evaluate(x=>renderAndPrintDirect(x),id);
 await expect(page.locator('#printable-invoice')).toContainText('SAME-SALE-۰۰۱');
 await expect(page.locator('#printable-invoice')).toContainText('۴٬۵۰۰');
 await expect(page.locator('#printable-invoice')).not.toContainText('-اصلاح');
 expect(initialLines).toEqual([...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===original.journalVoucherId).map(copy));
 const vouchers=[...server.records.values()].filter(x=>x.collection==='journalVouchers');
 expect(vouchers).toHaveLength(3);expect(vouchers.find(v=>v.id===original.journalVoucherId).data.status).toBe('reversed');
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-document-management-body tr')).toHaveCount(1);
 await expect(page.locator('#finora-document-management-body')).toContainText('SAME-SALE-001');
});

test('seamless purchase correction: same visible number, no write on opening, save and print corrected purchase',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const id=await createPostedPurchase(page,server,'SAME-PURCHASE-001',2);
 const initial=copy(remotePurchases(server).find(x=>x.id===id));const before=[...server.records.values()].filter(x=>x.collection==='journalVouchers');
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-purchase-document-management-body tr')).toHaveCount(1);
 await page.locator('#finora-purchase-document-management-body [data-doc-action="reopen"]').click();
 await expect(page.locator('#pur-edit-id')).toHaveValue(id);
 await expect(page.locator('#pur-number')).toHaveValue('SAME-PURCHASE-001');
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(before.length);
 await page.evaluate(()=>purCancelEdit());
 expect(remotePurchases(server)).toHaveLength(1);
 await page.evaluate(x=>beginPurchaseAmendment(x),id);
 await page.locator('#pur-items-body .pur-qty').first().fill('3');
 await page.locator('#pur-items-body .pur-qty').first().dispatchEvent('input');
 await page.locator('#pur-save-btn').click();
 await expect.poll(()=>remotePurchases(server).filter(x=>x.correctsPurchaseId===id&&x.accountingStatus==='posted').length,{timeout:20000}).toBe(1);
 expect(remotePurchases(server).find(x=>x.id===id)).toEqual(initial);
 const current=remotePurchases(server).find(x=>x.correctsPurchaseId===id);
 expect(current.grandTotal).toBe(300);expect(current.number).not.toBe(initial.number);
 const visible=await page.evaluate(()=>purchaseVisibleRecords().map(x=>({id:x.id,number:purchaseVisibleNumber(x)})));
 expect(visible).toEqual([{id:current.id,number:'SAME-PURCHASE-001'}]);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-purchase-document-management-body tr')).toHaveCount(1);
 await expect(page.locator('#finora-purchase-document-management-body')).toContainText('SAME-PURCHASE-001');
 await expect(page.locator('#finora-purchase-document-management-body')).not.toContainText('-اصلاح');
 await page.evaluate(x=>purPrint(x),id);
 await expect(page.locator('#finora-purchase-document-management-body')).toContainText('SAME-PURCHASE-001');
 expect(await page.evaluate(()=>productMovement('QA_PROD').available)).toBe(3);
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-purchase-document-management-body tr')).toHaveCount(1);
});
function remotePayments(server){return [...server.records.values()].filter(x=>x.collection==='payments').map(x=>copy(x.data));}
// قرارداد مرحلهٔ ۳ (Issue #238): ذخیره = پیش‌نویس، قطعی‌سازی = اقدام جداگانه.
// این helper سند را عمداً از طریق همان اقدام UI قطعی می‌کند، چون آزمون‌های زیر
// دربارهٔ اصلاح/ابطال سند **قطعی** هستند، نه دربارهٔ لحظهٔ ذخیره.
async function createUiPayment(page,server,amount=1000,direction='inbound'){
 await page.evaluate(()=>{switchView('view-payments');renderPayments()});
 await page.locator('#pay-direction').selectOption(direction);
 await page.locator('#pay-contact').selectOption('QA_CONTACT');
 await page.locator('#pay-method').selectOption('bank');
 await page.locator('#pay-amount').fill(String(amount));
 await page.locator('#pay-reference').fill('REF-ORIGINAL-001');
 await page.evaluate(()=>commitSavePayment());
 await expect.poll(()=>remotePayments(server).length,{timeout:13000}).toBe(1);
 await expect.poll(()=>remotePayments(server)[0]?.accountingStatus,{timeout:13000}).toBe('draft');
 await page.evaluate(id=>finalizePaymentDocument(id),remotePayments(server)[0].id);
 await expect.poll(()=>remotePayments(server)[0]?.accountingStatus,{timeout:13000}).toBe('posted');
 return remotePayments(server)[0].id;
}

test('treasury amendment in the same form preserves one record and same reference without on-open ledger writes',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const firstId=await createUiPayment(page,server);
 await page.waitForFunction(()=>!syncPending&&!syncRunning);
 const first=copy(remotePayments(server)[0]);
 const oldLines=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===first.journalVoucherId).map(copy);
 const beforeRpc=server.rpcCount;
 await expect(page.locator('#payments-ledger tr')).toHaveCount(1);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-treasury-document-management-body tr')).toHaveCount(1);
 await page.locator('#finora-treasury-document-management-body [data-doc-action="edit"]').click();
 await expect(page.locator('#pay-amount')).toHaveValue('1,000');
 await expect(page.locator('#pay-reference')).toHaveValue('REF-ORIGINAL-001');
 await page.evaluate(()=>resetPaymentForm());
 expect(server.rpcCount).toBe(beforeRpc);
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(1);
 expect(remotePayments(server)).toHaveLength(1);
 await page.locator('#payments-ledger button').first().click();
 await page.locator('#pay-amount').fill('1250');
 await page.locator('#pay-note').fill('اصلاح مبلغ');
 const beforeCorrectionRpc=server.rpcCount;
 await page.locator('#pay-save').click();
 await expect.poll(()=>remotePayments(server).filter(x=>x.correctsPaymentId===firstId&&x.accountingStatus==='posted').length,{timeout:18000}).toBe(1);
 await page.waitForFunction(()=>!syncPending&&!syncRunning);
 // Reversal + new source + repost must be a single server-side sync_records batch.
 expect(server.rpcCount-beforeCorrectionRpc).toBe(1);
 const original=remotePayments(server).find(p=>p.id===firstId);
 expect(original).toEqual(first);
 const amended=remotePayments(server).find(p=>p.correctsPaymentId===firstId);
 expect(amended.amount).toBe(1250);
 expect(amended.reference).toBe(first.reference);
 expect(amended.journalVoucherId).toBeTruthy();
 const vouchers=[...server.records.values()].filter(x=>x.collection==='journalVouchers');
 expect(vouchers).toHaveLength(3);
 expect(vouchers.find(x=>x.id===first.journalVoucherId).data.status).toBe('reversed');
 expect(oldLines).toEqual([...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===first.journalVoucherId).map(copy));
 for(const v of vouchers){
  const lines=[...server.records.values()].filter(x=>x.collection==='journalLines'&&x.data.voucherId===v.id);
  expect(lines.reduce((n,x)=>n+Number(x.data.debit||0),0)).toBe(lines.reduce((n,x)=>n+Number(x.data.credit||0),0));
 }
 expect(await page.evaluate(()=>paymentVisibleRecords().map(x=>x.id))).toEqual([amended.id]);
 expect(await page.evaluate(()=>paymentEffectiveRecords().map(x=>x.amount))).toEqual([1250]);
 await page.evaluate(()=>navigateShell('accounting','view-journal','documents'));
 await expect(page.locator('#finora-treasury-document-management-body tr')).toHaveCount(1);
 await expect(page.locator('#finora-treasury-document-management-body')).toContainText('REF-ORIGINAL-001');
 await page.evaluate(()=>{switchView('view-payments');renderPayments()});
 await expect(page.locator('#payments-ledger tr')).toHaveCount(1);
 await expect(page.locator('#payments-ledger')).toContainText('۱٬۲۵۰');
 await expect(page.locator('#payments-ledger')).toContainText('REF-ORIGINAL-001');
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>{switchView('view-payments');renderPayments()});
 await expect(page.locator('#payments-ledger tr')).toHaveCount(1);
 expect(await page.evaluate(()=>paymentEffectiveRecords().map(x=>x.amount))).toEqual([1250]);
});

test('treasury correction excludes cheque, linked settlements and locked periods; cancellation retains immutable history',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const id=await createUiPayment(page,server,450,'outbound');
 const noCheck=await page.evaluate(async id=>{
  const p=getMyPayments().find(x=>x.id===id);
  const saved=p.method;p.method='cheque';
  try{await paymentAmendPosted(id,{direction:p.direction,contactId:p.contactId,companyId:p.companyId,
   amount:400,method:'cash',invoiceId:'',invoiceType:'',reference:'x',note:'x'});return 'unsafe';}
  catch(e){return String(e.message)}
  finally{p.method=saved}
 },id);
 expect(noCheck).toMatch(/چک|تطبیق/);
 const linked=await page.evaluate(async id=>{
  const p=getMyPayments().find(x=>x.id===id);
  p.invoiceType='purchase';p.invoiceId='QA_LINKED';
  try{await paymentCancelPosted(id,'ابطال');return 'unsafe';}
  catch(e){return String(e.message)}
  finally{p.invoiceType='';p.invoiceId=''}
 },id);
 expect(linked).toMatch(/تسویه|فاکتور|تطبیق/);
 const locked=await page.evaluate(async id=>{
  const fy=getMyFiscalYears()[0],old=fy.status;
  fy.status='locked';
  try{await paymentCancelPosted(id,'ابطال');return 'unsafe';}
  catch(e){return String(e.message)}
  finally{fy.status=old}
 },id);
 expect(locked).toMatch(/قفل|سال مالی/);
 await page.evaluate(()=>{window.confirm=()=>true;window.prompt=()=> 'ابطال اشتباه آزمایشی';});
 await page.evaluate(id=>deletePayment(id),id);
 await expect.poll(()=>[...server.records.values()].filter(x=>x.collection==='journalVouchers').length,{timeout:15000}).toBe(2);
 expect(remotePayments(server)).toHaveLength(1);
 expect(remotePayments(server)[0].id).toBe(id);
 expect(await page.evaluate(id=>paymentPostingStatus(getMyPayments().find(x=>x.id===id)),id)).toBe('reversed');
 expect(await page.evaluate(()=>paymentEffectiveRecords().length)).toBe(0);
 await page.evaluate(()=>{switchView('view-payments');renderPayments()});
 await expect(page.locator('#payments-ledger')).toContainText('ابطال‌شده');
});

test('treasury amend rejection on lost RPC keeps protected original on server and no partial correction payload',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const id=await createUiPayment(page,server);
 await page.waitForFunction(()=>!syncPending&&!syncRunning);
 const before=copy(remotePayments(server)[0]);
 const vouchersBefore=[...server.records.values()].filter(x=>x.collection==='journalVouchers').map(x=>x.id);
 server.failNext=true;
 await page.evaluate(id=>editPayment(id),id);
 await page.locator('#pay-amount').fill('1800');
 await page.locator('#pay-save').click();
 await expect.poll(async()=>await page.evaluate(()=>window.__f0Alerts.some(x=>x.includes('اصلاح کامل نشد'))),{timeout:8000}).toBe(true);
 expect(server.failCount).toBe(1);
 // The RPC did not persist any subset of the combined financial diff.
 expect(remotePayments(server)).toEqual([before]);
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers').map(x=>x.id)).toEqual(vouchersBefore);
 // After uncertain acknowledgment, do not call the amend API again blindly.
});
test('cannot finalize draft if fiscal posting chart has no required account; draft remains intact',async({page})=>{
 const server=fakeServer();server.records.delete('accounts|A_REV');await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await fillInvoice(page,'FIN-NO-REVENUE-ACCOUNT',2);await page.evaluate(()=>commitSaveInvoice());
 await expect.poll(()=>remoteInvoices(server).length,{timeout:13000}).toBe(1);
 const id=remoteInvoices(server)[0].id;
 const result=await page.evaluate(async x=>{try{await finalizeInvoiceDocument(x);return 'unexpected success'}catch(e){return String(e.message)}},id);
 expect(result).toMatch(/حساب|کدینگ/);
 expect(remoteInvoices(server)[0].accountingStatus).toBe('draft');
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(0);
});


test('F2 validates formal invoice then saves a draft without posting any financial journal',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.keyboard.press('F2');
 expect(remoteInvoices(server)).toHaveLength(0);
 expect(await page.evaluate(()=>window.__f0Alerts.at(-1))).toMatch(/حداقل یک کالا|خدمت معتبر/);
 await fillInvoice(page,'F2-SAFE-DRAFT-001',2);
 await page.keyboard.press('F2');
 await expect.poll(()=>remoteInvoices(server).length,{timeout:14000}).toBe(1);
 const saved=remoteInvoices(server)[0];
 expect(saved.number).toBe('F2-SAFE-DRAFT-001');
 expect(saved.accountingStatus).toBe('draft');
 expect(saved.documentStatus).toBe('draft');
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(0);
 await page.keyboard.press('F2');
 expect(remoteInvoices(server)).toHaveLength(1);
 expect([...server.records.values()].filter(x=>x.collection==='journalVouchers')).toHaveLength(0);
});

async function pastePaymentAmount(page,text){
 await page.context().grantPermissions(['clipboard-read','clipboard-write']);
 await page.evaluate(value=>navigator.clipboard.writeText(value),text);
 await page.locator('#pay-amount').focus();
 await page.keyboard.press('ControlOrMeta+A');
 await page.keyboard.press('ControlOrMeta+V');
}

for(const [script,typed,pasted] of [
 ['Latin','1234567','1,234,567'],
 ['Persian','۱۲۳۴۵۶۷','۱٬۲۳۴٬۵۶۷'],
 ['Arabic','١٢٣٤٥٦٧','١٬٢٣٤٬٥٦٧'],
]){
 test(`treasury amount groups ${script} typing and clipboard paste without changing numeric saved value`,async({page})=>{
  const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
  await page.evaluate(()=>{switchView('view-payments');renderPayments()});
  const amount=page.locator('#pay-amount');
  await amount.pressSequentially(typed);
  await expect(amount).toHaveValue('1,234,567');
  await pastePaymentAmount(page,pasted);
  await expect(amount).toHaveValue('1,234,567');
  await page.locator('#pay-contact').selectOption('QA_CONTACT');
  await page.locator('#pay-save').click();
  await expect.poll(()=>remotePayments(server).length,{timeout:13000}).toBe(1);
  expect(remotePayments(server)[0].amount).toBe(1234567);
  // ذخیره فقط پیش‌نویس می‌سازد؛ این آزمون دربارهٔ قالب مبلغ است نه قطعی‌سازی.
  expect(remotePayments(server)[0].accountingStatus).toBe('draft');
 });
}

test('treasury amount editing groups an existing value and preserves numeric correction payload and original history',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 const id=await createUiPayment(page,server,1234567.5);
 const original=copy(remotePayments(server)[0]);
 await page.locator('#payments-ledger button').first().click();
 await expect(page.locator('#pay-amount')).toHaveValue('1,234,567.5');
 await page.locator('#pay-save').click();
 await expect.poll(()=>remotePayments(server).find(x=>x.correctsPaymentId===id)?.amount,{timeout:18000}).toBe(1234567.5);
 const unchanged=remotePayments(server).find(x=>x.correctsPaymentId===id);
 expect(remotePayments(server).find(x=>x.id===id)).toEqual(original);
 await page.locator('#payments-ledger button').first().click();
 await pastePaymentAmount(page,'۲٬۳۴۵٬۶۷۸٫۵');
 await expect(page.locator('#pay-amount')).toHaveValue('2,345,678.5');
 await page.locator('#pay-save').click();
 await expect.poll(()=>remotePayments(server).find(x=>x.correctsPaymentId===unchanged.id)?.amount,{timeout:18000}).toBe(2345678.5);
 expect(remotePayments(server).find(x=>x.id===id)).toEqual(original);
});

test('treasury amount keeps negative and invalid pasted input rejectable with no payment or journal write',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>{switchView('view-payments');renderPayments()});
 await page.locator('#pay-contact').selectOption('QA_CONTACT');
 for(const value of ['-1,234','−۱٬۲۳۴','1,234oops','1.2.3','Infinity','1e6','']){
  await pastePaymentAmount(page,value);
  await page.evaluate(()=>{window.__f0Alerts=[]});
  await page.locator('#pay-save').click();
  expect(await page.evaluate(()=>window.__f0Alerts.length),value).toBe(1);
  expect(await page.evaluate(()=>datastore.payments.length)).toBe(0);
  expect(await page.evaluate(()=>datastore.journalVouchers.length)).toBe(0);
 }
 expect(remotePayments(server)).toEqual([]);
});

test('treasury amount grouping keeps the insertion caret while editing digits in the middle',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>{switchView('view-payments');renderPayments()});
 const amount=page.locator('#pay-amount');
 await amount.pressSequentially('1234567');
 await expect(amount).toHaveValue('1,234,567');
 await amount.press('Home');await amount.press('ArrowRight');
 await amount.pressSequentially('9');
 await expect(amount).toHaveValue('19,234,567');
 expect(await amount.evaluate(el=>el.selectionStart)).toBe(2);
});

for(const direction of ['outbound','inbound'])test('contact operational balance includes effective '+direction+' settlements once and isolates company',async({page})=>{
 const server=fakeServer();await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(({direction,USER})=>{
  const base={ownerUserId:USER,companyId:'QA_CO',contactId:'QA_CONTACT'};
  datastore.companies.push({id:'QA_OTHER',ownerUserId:USER,name:'Other company'});
  const voucher=(id,status='posted')=>({id,ownerUserId:USER,companyId:'QA_CO',status});
  datastore.journalVouchers.push(voucher('J_TRADE'),voucher('J_OLD','reversed'),voucher('J_NEW'),voucher('J_CANCEL','reversed'),{...voucher('J_FOREIGN'),companyId:'QA_OTHER'});
  const trade={...base,id:'TRADE',supplierId:'QA_CONTACT',kind:'formal',grandTotal:1000,paymentMethod:'credit',journalVoucherId:'J_TRADE',number:'TRADE-VALID'};
  const cashTrade={...trade,id:'CASH',number:'CASH-EXCLUDED',grandTotal:7000,paymentMethod:'cash',journalVoucherId:'J_CASH'};
  datastore.journalVouchers.push(voucher('J_CASH'));
  datastore[direction==='outbound'?'purchases':'invoices']=[trade,cashTrade,{...trade,id:'DRAFT',number:'DRAFT-EXCLUDED',journalVoucherId:'',accountingStatus:'draft',documentStatus:'draft',grandTotal:99999},{...trade,id:'FOREIGN',number:'FOREIGN-EXCLUDED',companyId:'QA_OTHER',journalVoucherId:'J_FOREIGN',grandTotal:8000}];
  if(direction==='inbound')datastore.invoices.push({...trade,id:'PROFORMA',number:'PROFORMA-EXCLUDED',kind:'pre_invoice'});
  datastore.payments=[
   {...base,id:'ALLOC',direction,method:'bank',amount:200,invoiceType:direction==='outbound'?'purchase':'sale',invoiceId:'TRADE'},
   {...base,id:'OLD',direction,method:'bank',amount:600,journalVoucherId:'J_OLD'},
   {...base,id:'NEW',direction,method:'bank',amount:300,journalVoucherId:'J_NEW',correctsPaymentId:'OLD'},
   {...base,id:'CANCEL',direction,method:'bank',amount:700,journalVoucherId:'J_CANCEL'},
   {...base,id:'RAW-CHEQUE',direction,method:'cheque',amount:900},
   {...base,id:'OTHER',direction,method:'bank',amount:9000,companyId:'QA_OTHER'},
   {...base,id:'UNSCOPED',direction,method:'bank',amount:5555,companyId:''},
   {...base,id:'BADALLOC',direction,method:'bank',amount:6666,reference:'BADALLOC-EXCLUDED',invoiceType:direction==='outbound'?'purchase':'sale',invoiceId:'FOREIGN'},
   {...base,id:'DRAFT-PAYMENT',direction,method:'bank',amount:7777,reference:'DRAFT-PAYMENT-EXCLUDED',accountingStatus:'draft'}
  ];
  datastore.cheques=[{...base,id:'CHQ',direction,amount:9999,status:'registered',contactName:'خریدار آزمایشی'}];
  window.__contactBefore=JSON.stringify([datastore.invoices,datastore.purchases,datastore.payments,datastore.journalVouchers,datastore.cheques]);
  switchView('view-contacts');renderContacts();
 },{direction,USER});
 const row=page.locator('#contacts-ledger-table-body tr').first();
 await expect(row.locator('td').nth(6)).toContainText('۵۰۰');
 await row.locator('td').nth(6).locator('button').click();
 const body=page.locator('#finora-drill-body');
 await expect(body.locator('[data-contact-net]')).toHaveAttribute('data-contact-net',direction==='outbound'?'-500':'500');
 await expect(body).not.toContainText('DRAFT-EXCLUDED');await expect(body).not.toContainText('FOREIGN-EXCLUDED');await expect(body).not.toContainText('PROFORMA-EXCLUDED');
 await expect(body).not.toContainText('BADALLOC-EXCLUDED');await expect(body).not.toContainText('DRAFT-PAYMENT-EXCLUDED');
 expect(await page.evaluate(()=>JSON.stringify([datastore.invoices,datastore.purchases,datastore.payments,datastore.journalVouchers,datastore.cheques])===window.__contactBefore)).toBe(true);
 await page.evaluate(({direction,USER})=>{
  datastore.journalVouchers.push({id:'J_CHEQUE',ownerUserId:USER,companyId:'QA_CO',status:'posted'});
  const scope={ownerUserId:USER,companyId:'QA_CO',contactId:'QA_CONTACT',direction,amount:100,journalVoucherId:'J_CHEQUE'};
  datastore.payments.push({...scope,id:'PAY_CHEQUE',method:'cheque'});
  datastore.cheques.push({...scope,id:'REGISTER_CHEQUE',status:'registered'});
  renderContacts();openContactLedger('QA_CONTACT');
 },{direction,USER});
 await expect(body.locator('[data-contact-net]')).toHaveAttribute('data-contact-net',direction==='outbound'?'-400':'400');
 await page.evaluate(()=>{closeFinoraDrill();getMySettings().default_company_id='QA_OTHER';renderContacts();openContactLedger('QA_CONTACT')});
 await expect(body.locator('[data-contact-net]')).toHaveAttribute('data-contact-net',direction==='outbound'?'1000':'-1000');
 await expect(body).toContainText(direction==='outbound'?'پیش‌پرداخت':'پیش‌دریافت');
});


test('contact operational balance reflects a saved unallocated supplier payment after reload',async({page})=>{
 const server=fakeServer();
 server.records.set('journalVouchers|J_PUR',{collection:'journalVouchers',id:'J_PUR',data:{companyId:'QA_CO',status:'posted'}});
 server.records.set('purchases|P_BAL',{collection:'purchases',id:'P_BAL',data:{companyId:'QA_CO',supplierId:'QA_CONTACT',number:'PUR-BAL',grandTotal:1000,paymentMethod:'credit',journalVoucherId:'J_PUR'}});
 await installServerlessInit(page);await installHarness(page,server);await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>{switchView('view-payments');renderPayments()});
 await page.locator('#pay-direction').selectOption('outbound');
 await page.locator('#pay-contact').selectOption('QA_CONTACT');
 await page.locator('#pay-method').selectOption('bank');
 await page.locator('#pay-amount').fill('450');
 await page.locator('#pay-save').click();
 // قرارداد #238: ذخیره = پیش‌نویس؛ قطعی‌سازی اقدام جداست. این آزمون دربارهٔ
 // مانده طرف حساب روی سند **قطعی** است، پس هر دو گام صریح سنجیده می‌شود.
 await expect.poll(()=>remotePayments(server)[0]?.accountingStatus,{timeout:13000}).toBe('draft');
 await page.evaluate(id=>finalizePaymentDocument(id),remotePayments(server)[0].id);
 await expect.poll(()=>remotePayments(server)[0]?.accountingStatus,{timeout:13000}).toBe('posted');
 await page.evaluate(()=>{switchView('view-contacts');renderContacts();openContactLedger('QA_CONTACT')});
 await expect(page.locator('#finora-drill-body [data-contact-net]')).toHaveAttribute('data-contact-net','-550');
 await expect(page.locator('#finora-drill-body')).toContainText('پرداخت — بدون تخصیص');
 await page.reload({waitUntil:'domcontentloaded'});await authenticatedMockBrowser(page);await declareServerlessNumbering(page);
 await page.evaluate(()=>openContactLedger('QA_CONTACT'));
 await expect(page.locator('#finora-drill-body [data-contact-net]')).toHaveAttribute('data-contact-net','-550');
 expect(remotePayments(server)).toHaveLength(1);
});


test('registered received cheque reduces receivable in with-drafts before finalization, then in both balances', async ({page}) => {
 const server=fakeServer();await installHarness(page,server);await authenticatedMockBrowser(page);
 await page.evaluate(({USER})=>{
  const companyId='QA_CO',contactId='QA_CONTACT';
  for(const key of ['contacts','invoices','purchases','cheques','journalVouchers','journalLines','journalLineDimensions','dimensionTypes'])if(!Array.isArray(datastore[key]))datastore[key]=[];
  let contact=getMyContacts().find(x=>x.id===contactId);
  if(!contact){contact={id:contactId,ownerUserId:USER,companyId,name:'Cheque Test Customer',role:'customer'};datastore.contacts.push(contact);}
  contact.name='Cheque Test Customer';contact.companyId=companyId;contact.ownerUserId=USER;
  let cp=getMyDimensionTypes().find(x=>x.code==='COUNTERPARTY');
  if(!cp){cp={id:'DT_CP_CHEQUE_QA',ownerUserId:USER,companyId,code:'COUNTERPARTY',name:'طرف حساب',title:'طرف حساب',sourceEntity:'contact'};datastore.dimensionTypes.push(cp);}
  const ar=jeReceivableAccount();if(!ar)throw new Error('QA fixture has no receivable control account');
  const addVoucher=(id,status,sourceType,sourceId)=>datastore.journalVouchers.push({id,ownerUserId:USER,companyId,status,sourceType,sourceId,date:'2026/12/14',description:'آزمون اثر چک دریافتی'});
  const addLine=(id,voucherId,accountId,debit,credit)=>{
   datastore.journalLines.push({id,ownerUserId:USER,companyId,voucherId,accountId,debit,credit,lineNo:1,description:'سطر آزمون'});
   datastore.journalLineDimensions.push({id:'DIM-'+id,ownerUserId:USER,companyId,journalLineId:id,dimensionTypeId:cp.id,dimensionValueId:contactId});
  };
  datastore.invoices.push({id:'INV-CHQ-REC',ownerUserId:USER,companyId,contactId,kind:'non_formal',number:'S-CHQ-REC',date:'2026/12/14',grandTotal:500,paymentMethod:'credit',status:'posted',accountingStatus:'posted',documentStatus:'posted',journalVoucherId:'J-SALE-CHQ-REC',description:'فروش آزمایشی'});
  addVoucher('J-SALE-CHQ-REC','posted','sale','INV-CHQ-REC');
  addLine('L-SALE-CHQ-REC','J-SALE-CHQ-REC',ar.id,500,0);
  datastore.cheques.push({id:'CHQ-REC',ownerUserId:USER,companyId,contactId,direction:'inbound',amount:100,status:'registered',journalVoucherId:'J-CHQ-REC',accountingStatus:'draft',bank:'آزمایشی',sayad_id:'TEST-REC',due_date:'2026/12/20'});
  addVoucher('J-CHQ-REC','draft','cheque_event','CHQ-REC:registration');
  addLine('L-CHQ-REC','J-CHQ-REC',ar.id,0,100);
  // A rejected cheque voucher must not affect either balance; a different
  // dimension type reusing the contact identifier must not enter this ledger.
  addVoucher('J-CHQ-REJECT','rejected','cheque_event','CHQ-REC:rejected-test');
  addLine('L-CHQ-REJECT','J-CHQ-REJECT',ar.id,0,70);
  addVoucher('J-CHQ-WRONG-DIM','posted','cheque_event','CHQ-REC:wrong-dimension-test');
  addLine('L-CHQ-WRONG-DIM','J-CHQ-WRONG-DIM',ar.id,0,60);
  datastore.journalLineDimensions.find(d=>d.journalLineId==='L-CHQ-WRONG-DIM').dimensionTypeId='DT_NOT_COUNTERPARTY';
  renderContacts();openContactLedger(contactId);
 },{USER});
 const read=()=>page.evaluate(()=>{
  const listRow=[...document.querySelectorAll('#contacts-ledger-table-body tr')].find(tr=>tr.cells?.[0]?.textContent.includes('Cheque Test Customer'));
  const listCell=listRow?.cells?.[6],summary=document.querySelector('#finora-drill-body [data-contact-net]'),ledger=document.querySelector('#finora-drill-body [data-cp-ledger]');
  return {listNet:Number(listCell?.dataset.contactNet),operationalNet:Number(summary?.dataset.contactNet),withDrafts:Number(ledger?.dataset.withDrafts),final:Number(ledger?.dataset.final),draftCheques:Number(ledger?.dataset.draftCheques),draftChequeEffect:Number(ledger?.dataset.draftChequeEffect),notice:document.querySelector('#finora-drill-body')?.textContent||''};
 });
 const before=await read();
 expect(before.listNet).toBe(400);expect(before.operationalNet).toBe(400);
 expect(before.withDrafts).toBe(400);expect(before.final).toBe(500);
 expect(before.draftCheques).toBe(1);expect(before.draftChequeEffect).toBe(-100);
 expect(before.notice).toMatch(/چک ثبت‌شده با سند موقت/);
 const primary=page.locator('#finora-drill-body #cp-with-drafts');
 const primaryLabel=page.locator('#finora-drill-body #cp-primary-label');
 await expect(primary).toContainText('۴۰۰');
 await expect(primaryLabel).toHaveText('مانده (شامل موقت)');
 await page.locator('#cp-ledger-toggle').click();
 await expect(primary).toContainText('۵۰۰');
 await expect(primaryLabel).toHaveText('مانده (فقط قطعی)');
 await expect(page.locator('#cp-balance-side')).toHaveText('بدهکار');
 await page.locator('#cp-ledger-toggle').click();
 await expect(primary).toContainText('۴۰۰');
 await expect(primaryLabel).toHaveText('مانده (شامل موقت)');
 await page.evaluate(()=>{
  const voucher=getMyJournalVouchers().find(v=>v.id==='J-CHQ-REC');voucher.status='posted';
  const cheque=getMyCheques().find(c=>c.id==='CHQ-REC');cheque.accountingStatus='posted';
  renderContacts();openContactLedger('QA_CONTACT');
 });
 const after=await read();
 expect(after.listNet).toBe(400);expect(after.operationalNet).toBe(400);
 expect(after.withDrafts).toBe(400);expect(after.final).toBe(400);
 expect(after.draftCheques).toBe(0);
});

test('registered issued cheque reduces payable in with-drafts before finalization, then in both balances', async ({page}) => {
 const server=fakeServer();await installHarness(page,server);await authenticatedMockBrowser(page);
 await page.evaluate(({USER})=>{
  const companyId='QA_CO',contactId='QA_CONTACT';
  for(const key of ['contacts','invoices','purchases','cheques','journalVouchers','journalLines','journalLineDimensions','dimensionTypes'])if(!Array.isArray(datastore[key]))datastore[key]=[];
  let contact=getMyContacts().find(x=>x.id===contactId);
  if(!contact){contact={id:contactId,ownerUserId:USER,companyId,name:'Cheque Test Supplier',role:'supplier'};datastore.contacts.push(contact);}
  contact.name='Cheque Test Supplier';contact.companyId=companyId;contact.role='supplier';contact.ownerUserId=USER;
  let cp=getMyDimensionTypes().find(x=>x.code==='COUNTERPARTY');
  if(!cp){cp={id:'DT_CP_CHEQUE_QA',ownerUserId:USER,companyId,code:'COUNTERPARTY',name:'طرف حساب',title:'طرف حساب',sourceEntity:'contact'};datastore.dimensionTypes.push(cp);}
  const ap=jePayableAccount();if(!ap)throw new Error('QA fixture has no payable control account');
  const addVoucher=(id,status,sourceType,sourceId)=>datastore.journalVouchers.push({id,ownerUserId:USER,companyId,status,sourceType,sourceId,date:'2026/12/14',description:'آزمون اثر چک پرداختی'});
  const addLine=(id,voucherId,accountId,debit,credit)=>{
   datastore.journalLines.push({id,ownerUserId:USER,companyId,voucherId,accountId,debit,credit,lineNo:1,description:'سطر آزمون'});
   datastore.journalLineDimensions.push({id:'DIM-'+id,ownerUserId:USER,companyId,journalLineId:id,dimensionTypeId:cp.id,dimensionValueId:contactId});
  };
  datastore.purchases.push({id:'PUR-CHQ-OUT',ownerUserId:USER,companyId,supplierId:contactId,number:'P-CHQ-OUT',date:'2026/12/14',grandTotal:500,paymentMethod:'credit',status:'posted',accountingStatus:'posted',documentStatus:'posted',journalVoucherId:'J-PUR-CHQ-OUT',description:'خرید آزمایشی'});
  addVoucher('J-PUR-CHQ-OUT','posted','purchase','PUR-CHQ-OUT');
  addLine('L-PUR-CHQ-OUT','J-PUR-CHQ-OUT',ap.id,0,500);
  datastore.cheques.push({id:'CHQ-OUT',ownerUserId:USER,companyId,contactId,direction:'outbound',amount:100,status:'registered',journalVoucherId:'J-CHQ-OUT',accountingStatus:'draft',bank:'آزمایشی',sayad_id:'TEST-OUT',due_date:'2026/12/20'});
  addVoucher('J-CHQ-OUT','draft','cheque_event','CHQ-OUT:registration');
  addLine('L-CHQ-OUT','J-CHQ-OUT',ap.id,100,0);
  renderContacts();openContactLedger(contactId);
 },{USER});
 const read=()=>page.evaluate(()=>{
  const listRow=[...document.querySelectorAll('#contacts-ledger-table-body tr')].find(tr=>tr.cells?.[0]?.textContent.includes('Cheque Test Supplier'));
  const listCell=listRow?.cells?.[6],summary=document.querySelector('#finora-drill-body [data-contact-net]'),ledger=document.querySelector('#finora-drill-body [data-cp-ledger]');
  return {listNet:Number(listCell?.dataset.contactNet),operationalNet:Number(summary?.dataset.contactNet),withDrafts:Number(ledger?.dataset.withDrafts),final:Number(ledger?.dataset.final),draftCheques:Number(ledger?.dataset.draftCheques),draftChequeEffect:Number(ledger?.dataset.draftChequeEffect),notice:document.querySelector('#finora-drill-body')?.textContent||''};
 });
 const before=await read();
 expect(before.listNet).toBe(-400);expect(before.operationalNet).toBe(-400);
 expect(before.withDrafts).toBe(-400);expect(before.final).toBe(-500);
 expect(before.draftCheques).toBe(1);expect(before.draftChequeEffect).toBe(100);
 expect(before.notice).toMatch(/چک ثبت‌شده با سند موقت/);
 await page.evaluate(()=>{
  const voucher=getMyJournalVouchers().find(v=>v.id==='J-CHQ-OUT');voucher.status='posted';
  const cheque=getMyCheques().find(c=>c.id==='CHQ-OUT');cheque.accountingStatus='posted';
  renderContacts();openContactLedger('QA_CONTACT');
 });
 const after=await read();
 expect(after.listNet).toBe(-400);expect(after.operationalNet).toBe(-400);
 expect(after.withDrafts).toBe(-400);expect(after.final).toBe(-400);
 expect(after.draftCheques).toBe(0);
});


// Exercise the actual registration form, not a preconstructed cheque/voucher.
for(const direction of ['outbound','inbound'])test('cheque form creates one balanced temporary voucher and rejects repeated Sayad '+direction,async({page})=>{
 const server=fakeServer();
 for(const [id,code,title,role] of [['QA_NR','1114','اسناد دریافتنی','receivable_notes'],['QA_NP','2111','اسناد پرداختنی','payable_notes']])
  server.records.set('accounts|'+id,{collection:'accounts',id,data:{ownerUserId:USER,companyId:'QA_CO',code,title,systemRole:role,active:true,postingAllowed:true}});
 // The cheque control accounts used by jeRegisterChequeDraft must also be
 // visible in the selected QA company; fakeServer's generic seed omits scope.
 for(const id of ['A_AR','A_AP']){
  const row=server.records.get('accounts|'+id);
  row.data.ownerUserId=USER;row.data.companyId='QA_CO';
 }
 // Opening balance is a posted invoice/purchase with a real counterparty dimension.
 const inbound=direction==='inbound',baseId=inbound?'BASE-SALE-CHQ':'BASE-PUR-CHQ';
 server.records.set('journalVouchers|'+baseId,{collection:'journalVouchers',id:baseId,data:copy({
  id:baseId,companyId:'QA_CO',fiscalYearId:'FY_QA',status:'posted',
  sourceType:inbound?'sale':'purchase',sourceId:inbound?'INV-BASE-CHQ':'PUR-BASE-CHQ',
  voucherType:inbound?'sale':'purchase',number:'BASE',totalDebit:500,totalCredit:500})});
 const baseLineId=baseId+'-L1';
 server.records.set('journalLines|'+baseLineId,{collection:'journalLines',id:baseLineId,data:copy({
  id:baseLineId,voucherId:baseId,companyId:'QA_CO',accountId:inbound?'A_AR':'A_AP',
  debit:inbound?500:0,credit:inbound?0:500,lineNo:1,description:'ماندهٔ افتتاحی آزمون'})});
 server.records.set('journalLineDimensions|'+baseLineId+'-D1',{collection:'journalLineDimensions',id:baseLineId+'-D1',data:copy({
  id:baseLineId+'-D1',voucherId:baseId,journalLineId:baseLineId,companyId:'QA_CO',
  dimensionTypeId:'DT_CP_QA',dimensionValueId:'QA_CONTACT'})});
 await installHarness(page,server);await authenticatedMockBrowser(page);
 await page.evaluate(()=>switchView('view-cheques'));
 const fill=async()=>{
  await page.locator('#chq-direction-input').selectOption(direction);
  const combo=page.locator('.finora-combobox').filter({has:page.locator('#chq-contact-select')});
  await combo.locator('.finora-combobox-input').fill('خریدار');
  await combo.locator('.finora-combobox-option[data-value="QA_CONTACT"]').click();
  await expect(page.locator('#chq-contact-select')).toHaveValue('QA_CONTACT');
  await page.locator('#chq-sayad-input').fill('1234567890123456');
  await page.locator('#chq-bank-input').fill('QA Bank');
  await page.locator('#chq-amount-input').fill('100');
  await page.locator('#chq-due-input').fill('1405/12/20');
 };
 const read=()=>page.evaluate(()=>{
  const cheques=getMyCheques().filter(q=>q.sayad_id==='1234567890123456');
  const vouchers=getMyJournalVouchers().filter(v=>v.sourceType==='cheque_event'&&cheques.some(q=>v.sourceId===q.id+':registration'));
  const lines=getMyJournalLines().filter(l=>vouchers.some(v=>v.id===l.voucherId));
  return {cheques:cheques.length,vouchers:vouchers.length,status:vouchers[0]?.status,linked:!!vouchers[0]?.id&&cheques[0]?.journalVoucherId===vouchers[0]?.id,
   debit:lines.reduce((s,l)=>s+Number(l.debit||0),0),credit:lines.reduce((s,l)=>s+Number(l.credit||0),0),error:window.__finoraChequeDraftError||''};
 });
 await fill();await page.locator('#cheque-save-btn').click();
 await expect.poll(read).toEqual({cheques:1,vouchers:1,status:'draft',linked:true,debit:100,credit:100,error:''});
 expect(await page.evaluate(()=>window.qaF0ChequeRegistrationCalls())).toBe(1);
 const voucherId=await page.evaluate(()=>getMyJournalVouchers().find(v=>v.sourceType==='cheque_event'&&String(v.sourceId||'').endsWith(':registration'))?.id);
 await page.evaluate(()=>{renderContacts();openContactLedger('QA_CONTACT')});
 const before=await page.evaluate(()=>{
  const ledger=document.querySelector('#finora-drill-body [data-cp-ledger]');
  return {withDrafts:Number(ledger?.dataset.withDrafts),final:Number(ledger?.dataset.final),
   draftCheques:Number(ledger?.dataset.draftCheques),draftChequeEffect:Number(ledger?.dataset.draftChequeEffect)};
 });
 expect(before.withDrafts).toBe(direction==='inbound'?400:-400);
 expect(before.final).toBe(direction==='inbound'?500:-500);
 expect(before.draftCheques).toBe(1);
 expect(before.draftChequeEffect).toBe(direction==='inbound'?-100:100);
 await page.evaluate(()=>{closeFinoraDrill();switchView('view-journal');renderJournal()});
 expect(await page.evaluate(id=>jeWorkflowManagedVoucher(getMyJournalVouchers().find(v=>v.id===id)),voucherId)).toBe(true);
 await expect(page.locator('#je-vouchers')).toContainText('ثبت چک');
 await page.evaluate(async id=>{if(!await jeSubmitUi(id))throw new Error('cheque submit UI failed')},voucherId);
 await expect(page.locator('#je-review-queue')).toContainText('ثبت چک');
 await page.evaluate(async id=>{if(!await jeReviewUi(id))throw new Error('cheque review UI failed')},voucherId);
 await expect(page.locator('#je-finalize-queue')).toContainText('ثبت چک');
 await page.evaluate(async id=>{if(!await jeFinalizeUi(id))throw new Error('cheque finalize UI failed')},voucherId);
 await page.evaluate(()=>{switchView('view-contacts');renderContacts();openContactLedger('QA_CONTACT')});
 const after=await page.evaluate(()=>{
  const ledger=document.querySelector('#finora-drill-body [data-cp-ledger]');
  const cheque=getMyCheques().find(q=>q.sayad_id==='1234567890123456');
  return {withDrafts:Number(ledger?.dataset.withDrafts),final:Number(ledger?.dataset.final),
   draftCheques:Number(ledger?.dataset.draftCheques),accountingStatus:cheque?.accountingStatus,
   documentStatus:cheque?.documentStatus};
 });
 expect(after.withDrafts).toBe(direction==='inbound'?400:-400);
 expect(after.final).toBe(direction==='inbound'?400:-400);
 expect(after.draftCheques).toBe(0);
 expect(after.accountingStatus).toBe('posted');expect(after.documentStatus).toBe('posted');
 await page.evaluate(()=>{closeFinoraDrill();switchView('view-cheques')});
 await fill();await page.locator('#cheque-save-btn').click();
 await expect.poll(read).toEqual({cheques:1,vouchers:1,status:'posted',linked:true,debit:100,credit:100,error:''});
 expect(await page.evaluate(()=>window.qaF0ChequeRegistrationCalls())).toBe(1);
 expect(await page.evaluate(()=>window.__f0Alerts.some(x=>x.includes('شناسهٔ صیادی تکراری')))).toBe(true);
});
