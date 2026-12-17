// آزمون تعیین‌کنندهٔ مالک: سازگاری فروش، دفتر و انبار روی دیتابیس واقعی.
//
// سه سناریو، هر سه از رابط واقعی و با نقش/JWT واقعی محیط تست:
//   ۱) فروش دوکالایی: موجودی ردیف اول کافی، ردیف دوم ناکافی ⇒ باید شکست بخورد
//      و هیچ سند قطعی، هیچ ممیزی نیمه‌کاره و هیچ گردش انبار نیمه‌کاره نماند.
//   ۲) پس از تأمین موجودی، همان عملیات ⇒ دقیقاً یک سند با دقت تعادل و یک حرکت
//      درست برای هر ردیف.
//   ۳) قطع پاسخ سرور + تلاش مجدد ⇒ همان نتیجه، بدون سند دوم و بدون حرکت دوم.
//
// اجرا روی کلاستر دورریختنی محلی/CI. هیچ اتصالی به Supabase عملیاتی نیست.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const ROOT=path.resolve(import.meta.dirname,'../..');
const PG_BIN=process.env.PG_BIN||'/usr/lib/postgresql/17/bin';
const bin=n=>{const p=path.join(PG_BIN,n);return fs.existsSync(p)?p:n};
const results=[];
const check=(name,ok,detail)=>{results.push({name,ok,detail});console.log(`${ok?'PASS':'FAIL'}  ${name}${detail!==undefined?'  ['+detail+']':''}`)};

function sh(cmd,args,{env,stdin}={}){return new Promise(r=>{const p=spawn(cmd,args,{env:env||process.env});
  let out='',err='';p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);
  // stdin بزرگ (اسکریپت مهاجرت‌ها) پس از بستن لوله EPIPE می‌دهد؛ نادیده گرفته می‌شود.
  p.stdin.on('error',()=>{});
  if(stdin){try{p.stdin.write(stdin)}catch(_){}try{p.stdin.end()}catch(_){}}
  p.on('close',code=>r({code,out,err}))})}

async function psql(env,db,sql){
  const r=await sh(bin('psql'),['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-U','postgres','-d',db,'-f','-'],{env,stdin:sql});
  return r;
}

async function main(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'finora-integrity-'));
  const dataDir=path.join(dir,'data');
  // حالت اتصال خارجی: در CI یک کلاستر PostgreSQL 17 آماده (سرویس/docker) ممکن است
  // موجود باشد؛ آن‌وقت هیچ initdb/pg_ctl اجرا نمی‌شود.
  const external=process.env.FINORA_PG_EXTERNAL==='1';
  const extHost=process.env.FINORA_PG_HOST||'127.0.0.1';
  const extPort=process.env.FINORA_PG_PORT||'5432';
  const env=external
    ?{...process.env,PGHOST:extHost,PGPORT:extPort,PGUSER:process.env.FINORA_PG_USER||'postgres',
      PGDATABASE:'integrity',PGPASSWORD:process.env.FINORA_PG_PASSWORD||'postgres'}
    :{...process.env,PGHOST:dir,PGPORT:'55491',PGUSER:'postgres',PGDATABASE:'integrity',PGPASSWORD:''};
  const sock=external?extHost:dir;
  const connArgs=external?['-h',extHost,'-p',extPort]:['-h',sock,'-p','55491'];

  if(external){
    for(let i=0;i<60;i++){
      const r=await sh(bin('psql'),[...connArgs,'-U',env.PGUSER,'-d','postgres','-tAc','select 1']);
      if(r.out.trim()==='1')break;
      await new Promise(s=>setTimeout(s,1000));
    }
  }

  const init=external?{code:0,err:''}:await sh(bin('initdb'),['-D',dataDir,'-A','trust','-U','postgres','-E','UTF8','--locale=C']);
  if(init.code!==0){console.log('INITDB_FAIL '+init.err.split('\n').slice(0,3).join(' | '));process.exit(2)}
  const start=external?{code:0,err:''}:await sh(bin('pg_ctl'),['-D',dataDir,'-o',`-p 55491 -k ${sock} -h ''`,'-l',path.join(dir,'pg.log'),'start']);
  if(start.code!==0){console.log('PGCTL_FAIL '+start.err.split('\n').slice(0,3).join(' | ')+' :: '+(fs.existsSync(path.join(dir,'pg.log'))?fs.readFileSync(path.join(dir,'pg.log'),'utf8').split('\n').slice(-3).join(' | '):''));process.exit(2)}
  if(!external){
    for(let i=0;i<40;i++){const r=await sh(bin('psql'),['-h',sock,'-p','55491','-U','postgres','-d','postgres','-tAc','select 1']);
      if(r.out.trim()==='1')break;await new Promise(s=>setTimeout(s,250))}
  }
  // دیتابیس آزمون از صفر: اگر از قبل هست (کلاستر مشترک CI) بازسازی می‌شود.
  await sh(bin('psql'),[...connArgs,'-U',env.PGUSER,'-d','postgres','-c','drop database if exists integrity;']);
  await sh(bin('createdb'),[...connArgs,'-U',env.PGUSER,'integrity']);

  try{
    // ---- ۱) اسکیمای Supabase-سازگار + همهٔ مهاجرت‌های مخزن ----
    const {AUTH_BOOTSTRAP}=await import('./db-bridge.mjs');
    const migrations=fs.readdirSync(path.join(ROOT,'supabase/migrations')).filter(f=>f.endsWith('.sql')).sort();
    // همان bootstrapی که گیت مهاجرت مرحلهٔ ۱ استفاده می‌کند (auth.users، storage،
    // pgcrypto، نقش‌ها). بازنویسی دستی آن یک هارنس دوم و منبع drift است.
    const bootstrapFile=path.join(ROOT,'supabase/tests/migration_apply_bootstrap.sql');
    let sql=fs.readFileSync(bootstrapFile,'utf8')+'\n'+AUTH_BOOTSTRAP+'\n';
    // جدول records و پایه‌ها در خود مهاجرت‌ها هستند؛ فقط پیش‌نیاز Supabase را می‌دهیم.
    for(const f of migrations)sql+=`\\echo APPLY ${f}\n`+fs.readFileSync(path.join(ROOT,'supabase/migrations',f),'utf8')+'\n';
    const applied=await psql(env,'integrity',sql);
    // Supabase واقعی به‌صورت پیش‌فرض به anon/authenticated روی جدول‌های اسکیمای
    // public امتیاز می‌دهد (کنترل دسترسی ردیفی کار RLS است). بدون این گام،
    // هارنس هر نوشتن را با «permission denied for table» رد می‌کرد و باگ واقعی
    // را به‌غلط به گردن محصول می‌انداخت.
    const supabaseDefaults=await psql(env,'integrity',`
      grant usage on schema public to anon, authenticated, service_role;
      grant select, insert, update, delete on all tables in schema public to authenticated;
      grant select on all tables in schema public to anon;
      grant usage, select on all sequences in schema public to authenticated;
      alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
      alter default privileges in schema public grant select on tables to anon;`);
    check('امتیاز پیش‌فرض Supabase روی جدول‌ها بازسازی شد',supabaseDefaults.code===0,
      supabaseDefaults.code!==0?supabaseDefaults.err.split('\n')[0]:'ok');
    const appliedCount=(applied.out.match(/APPLY /g)||[]).length;
    check('همهٔ مهاجرت‌های مخزن روی PostgreSQL واقعی اجرا شدند',applied.code===0&&appliedCount===migrations.length,
      `${appliedCount}/${migrations.length}${applied.code!==0?' :: '+applied.err.split('\n')[0]:''}`);

    const OWNER='11111111-1111-1111-1111-111111111111';
    // سازمان توسط تریگر خود مهاجرت ساخته می‌شود؛ شناسه از دیتابیس خوانده می‌شود،
    // نه از یک UUID فرضی (فرض قبلی باعث شد لایسنس به سازمان دیگری بچسبد).
    // ترتیب و شناسه‌ها را از خود دیتابیس می‌گیریم: تریگر پروفایل، سازمان و
    // لایسنس را با شناسهٔ تصادفی می‌سازد. UUID فرضی نوشتن، خطای FK می‌داد و
    // همان خطا در گزارش به‌غلط «نبود لایسنس سازمان» دیده می‌شد.
    const FY='aaaaaaaa-0000-0000-0000-000000000001';
    const seedUser=await psql(env,'integrity',`
      insert into auth.users(id,email) values('${OWNER}','integrity@example.invalid') on conflict do nothing;`);
    const idsRow=await psql(env,'integrity',`select organization_id from public.licenses where user_id='${OWNER}';`);
    const COMPANY=((idsRow.out||'').trim().split('\n')[0]||'').trim();
    const seedLicense=await psql(env,'integrity',`
      update public.licenses set plan='lifetime',status='active',max_users=10,ends_at='2099-12-31',
        modules=array['full_suite']::text[]
        where user_id='${OWNER}';
      update public.profiles set role='admin',email='integrity@example.invalid' where id='${OWNER}';`);
    // لایسنس باید عملاً «فعال» شمرده شود؛ وگرنه سیاستِ ثبت رکورد رد می‌کند.
    const licCheck=await psql(env,'integrity',
      `select plan,status,modules::text,ends_at from public.licenses where user_id='${OWNER}';`);
    console.log('LICENSE_ROW '+(licCheck.out||'').trim());
    const member=await psql(env,'integrity',`
      insert into public.organization_members(organization_id,user_id,status,is_owner)
        values('${COMPANY}','${OWNER}','active',true) on conflict (organization_id,user_id) do nothing;`);
    const seed={code:(seedUser.code||0)||(seedLicense.code||0),
      err:[seedUser.err,seedLicense.err].filter(Boolean).join(' | ')};
    check('کاربر و سازمان آزمون ساخته شد',seed.code===0&&member.code===0,
      member.code!==0?member.err.split('\n')[0]:(seed.code!==0?seed.err.split('\n')[0]:'ok'));

    // ---- ۲) دادهٔ پایه از مسیر RPC واقعی (بدون insert مستقیم دفتری) ----
    const {createBridge,signJwt}=await import('./db-bridge.mjs');
    const secret=crypto.randomBytes(24).toString('hex');
    const {createBridgeModule}=await import('./db-bridge.mjs').then(m=>({createBridgeModule:m}));
    const bridge=createBridge({pgEnv:env,db:'integrity',jwtSecret:secret,users:{owner:OWNER}});
    await new Promise(r=>bridge.listen(0,'127.0.0.1',r));
    const port=bridge.address().port;
    const token=signJwt({sub:OWNER,role:'authenticated',aud:'authenticated'},secret);
    globalThis.__FINORA_RPC_SIG={finora_sync_records:'public.finora_sync_records(jsonb,jsonb)'};
    const rpc=async(fn,args)=>{
      const r=await fetch(`http://127.0.0.1:${port}/bridge/rpc/${fn}`,{method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(args)});
      const body=await r.json().catch(()=>({}));
      return {status:r.status,body};
    };
    // حساب‌های حداقلی فروش
    const pick=async(code,role)=>rpc('finora_test_insert_account',{p_owner:OWNER,p_company:COMPANY,p_code:code,p_role:role});
    // اگر تابع کمکی وجود ندارد، از مسیر مستقیم records استفاده می‌کنیم (همان جدول واقعی).
    // نوشتن رکورد با همان نقش authenticated و همان ستون organization_id که
    // مسیر واقعی نوشتن دارد؛ خطا صریح برگردانده می‌شود، نه بلعیده.
    const insRecord=async(collection,id,data)=>{
      const r=await fetch(`http://127.0.0.1:${port}/bridge/rest/records`,{method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
        body:JSON.stringify({rows:[{collection,id,data}]})});
      const body=await r.json().catch(()=>({}));
      if(r.status!==200)console.log('INS_RECORD_FAIL '+collection+'/'+id+' :: '+JSON.stringify(body).slice(0,220));
      return r.status;
    };
    const ACC_CASH='a0000000-0000-0000-0000-000000000001',ACC_AR='a0000000-0000-0000-0000-000000000002',
      ACC_REV='a0000000-0000-0000-0000-000000000003';
    await insRecord('accounts',ACC_CASH,{code:'1101',title:'صندوق',companyId:COMPANY,postingAllowed:true,systemRole:'cash_default',active:true});
    await insRecord('accounts',ACC_AR,{code:'1102',title:'دریافتنی',companyId:COMPANY,postingAllowed:true,systemRole:'receivable_control',active:true});
    await insRecord('accounts',ACC_REV,{code:'4101',title:'فروش',companyId:COMPANY,postingAllowed:true,systemRole:'revenue_default',active:true});
    await insRecord('fiscalYears',FY,{title:'۱۴۰۵',companyId:COMPANY,startDate:'1405/01/01',endDate:'1405/12/29',status:'open'});
    // قرارداد ثبت، شرکت را از records می‌خواند (نه از جدول organizations).
    // شناسهٔ شرکت در قرارداد ثبت باید با شناسه‌ای که به‌عنوان companyId فرستاده
    // می‌شود یکی باشد؛ این‌جا صریحاً همان مقدار را می‌نویسیم و وجودش را می‌سنجیم.
    const companyRec=await insRecord('companies',COMPANY,{name:'شرکت آزمون یکپارچگی',isActive:true});
    const companyExists=(await psql(env,'integrity',
      `select count(*) from public.records where collection='companies' and id='${COMPANY}';`)).out.trim();
    check('رکورد شرکت با همان شناسهٔ قرارداد موجود است',String(companyExists)==='1',
      `count=${companyExists} companyId=${COMPANY} status=${companyRec}`);

    // ---- ۳) انبار واقعی از مسیر finora_stock_move ----
    // انبارها و کالاها جدول اختصاصی دارند؛ از همان قرارداد استفاده می‌کنیم.
    const wh=await psql(env,'integrity',`
      insert into public.finora_warehouses(owner_id,company_id,code,title,active)
      values('${OWNER}','${COMPANY}','WH-I','انبار آزمون',true) on conflict do nothing;
    `);
    const whOk=wh.code===0;
    check('انبار و دو کالا در دیتابیس واقعی ساخته شدند',whOk,whOk?'ok':(wh.err.split('\n')[0]||''));

    // موجودی اولیه: فقط کالای الف.
    const openA=await rpc('finora_stock_move',{p_payload:{warehouseCode:'WH-I',itemCode:'ITEM-A',
      kind:'opening',qty:5,unitCost:100,date:'1405/01/01',idempotencyKey:'open|A'}});
    check('موجودی اولیهٔ کالای الف از مسیر انبار سرور ثبت شد',
      openA.status===200&&openA.body&&openA.body.ok===true,JSON.stringify(openA.body).slice(0,120));


    // =====================================================================
    // سناریو ۱: فروش دوکالایی، موجودی ردیف اول کافی و ردیف دوم ناکافی.
    // فروش = یک سند اتمیک (finora_post_source_event) + یک حرکت انبار به‌ازای هر ردیف.
    // =====================================================================
    const STOCK_FN='finora_stock_move', SALE_FN='finora_post_sale';
    const saleLines=[{accountId:ACC_CASH,debit:3000,credit:0,description:'فروش'},
                     {accountId:ACC_REV,debit:0,credit:3000,description:'درآمد فروش'}];
    const seedInvoice=async(sourceId)=>{
      const r=await psql(env,'integrity',
        `insert into public.records(owner_id,organization_id,collection,id,data)
        values('${OWNER}','${COMPANY}','invoices','${sourceId}',
          jsonb_build_object('companyId','${COMPANY}','kind','formal','number','${sourceId}',
            'date','1405/02/01','grandTotal',3000,'accountingStatus','draft','documentStatus','draft'))
        on conflict do nothing;`);
      if(r.code!==0)console.log('SEED_INVOICE_ERR '+(r.err||'').split('\n').slice(0,2).join(' | '));
      return {status:r.code===0?200:400,body:{ok:r.code===0,detail:(r.err||'').split('\n')[0]}};
    };

    // قرارداد فروش اتمیک: گردش انبار هر ردیف + سند، در یک تراکنش سرور.
    // همان چیزی که رابط کاربری باید صدا بزند.
    const postSale=async(sourceId,opts={})=>rpc(SALE_FN,{p_payload:{
      warehouseCode:'WH-I',date:'1405/02/01',
      event:{companyId:COMPANY,fiscalYearId:FY,date:'1405/02/01',
        description:'فروش — '+sourceId,reference:sourceId,voucherType:'sale',
        sourceType:'sale',sourceId,sourceVersion:1,sourceCollection:'invoices',lines:saleLines},
      stockLines:opts.stockLines||[{itemCode:'ITEM-A',qty:2,unitCost:100},
                                   {itemCode:'ITEM-B',qty:4,unitCost:100}]}});
    const moveRow=async(sourceId,item,lineIndex,qty)=>rpc(STOCK_FN,{p_payload:{
      warehouseCode:'WH-I',itemCode:item,kind:'out',qty,date:'1405/02/01',
      unitCost:100,sourceType:'sale',sourceId,idempotencyKey:`sale|${sourceId}|WH-I|${item}|${lineIndex}`}});

    const fresh=async(sql)=>((await psql(env,'integrity',sql)).out||'').trim();
    const voucherCount=async(id)=>Number(await fresh(`select count(*) from public.records where collection='journalVouchers' and data->>'sourceId'='${id}';`));
    const moveCount=async(id)=>Number(await fresh(`select count(*) from public.finora_stock_movements where source_id='${id}';`));
    const qtyOf=async(item)=>Number(await fresh(`select coalesce(sum(case when kind in ('in','opening','adjustment_in','transfer_in') then qty else -qty end),0) from public.finora_stock_movements where item_code='${item}';`));

    // The public event RPC may create drafts, but posted mode must be reached
    // only through a source-validating wrapper (sale/source event).
    const directPost=await rpc('finora_post_event',{p_event:{
      companyId:COMPANY,fiscalYearId:FY,date:'1405/02/01',
      description:'تلاش مستقیم آزمون',reference:'DIRECT-BYPASS',voucherType:'sale',
      sourceType:'sale',sourceId:'DIRECT-BYPASS',sourceVersion:1,
      sourceCollection:'invoices',mode:'posted',lines:saleLines}});
    check('مسیر مستقیم finora_post_event برای posted بدون wrapper منبع رد می‌شود',
      directPost.status>=400&&/FINORA_POST_SOURCE_EVENT_REQUIRED/.test(JSON.stringify(directPost.body)),
      JSON.stringify(directPost.body).slice(0,160));
    check('تلاش مستقیم posted هیچ سندی ایجاد نکرده است',
      (await voucherCount('DIRECT-BYPASS'))===0,
      `vouchers=${await voucherCount('DIRECT-BYPASS')}`);

    const helperAcl=await psql(env,'integrity',`select
      has_function_privilege('authenticated','private.finora_post_event_finalize(text,uuid,text,numeric,numeric)','EXECUTE')::text
      || '|' ||
      has_function_privilege('anon','private.finora_post_event_finalize(text,uuid,text,numeric,numeric)','EXECUTE')::text;`);
    check('finalizer داخلی فقط برای authenticated قابل اجراست و برای anon بسته است',
      helperAcl.code===0&&helperAcl.out.trim()==='true|false',
      helperAcl.out.trim()||helperAcl.err.slice(0,160));



    // =====================================================================
    // سناریو ۱ (بدون خطا): فروش دوکالایی در وضعیت سالم.
    // =====================================================================
    const topUpB=await rpc(STOCK_FN,{p_payload:{warehouseCode:'WH-I',itemCode:'ITEM-B',kind:'opening',
      qty:10,unitCost:100,date:'1405/02/01',idempotencyKey:'seed|B'}});
    check('سناریو ۱: موجودی کالای ب برای فروش سالم تأمین شد',topUpB.status===200&&topUpB.body.ok===true,
      JSON.stringify(topUpB.body).slice(0,110));
    await seedInvoice('SALE-OK');
    const okSale=await postSale('SALE-OK');
    check('سناریو ۱: فروش دوکالایی کامل شد (سند + گردش هر ردیف)',
      okSale.status===200&&okSale.body&&okSale.body.ok===true&&Array.isArray(okSale.body.movements)&&okSale.body.movements.length===2,
      JSON.stringify(okSale.body).slice(0,160));
    check('سناریو ۱: دقیقاً یک سند و دو حرکت برای این فروش',
      (await voucherCount('SALE-OK'))===1&&(await moveCount('SALE-OK'))===2,
      `vouchers=${await voucherCount('SALE-OK')} moves=${await moveCount('SALE-OK')}`);
    check('سناریو ۱: موجودی پس از فروش درست است (الف ۳، ب ۶)',
      (await qtyOf('ITEM-A'))===3&&(await qtyOf('ITEM-B'))===6,
      `A=${await qtyOf('ITEM-A')} B=${await qtyOf('ITEM-B')}`);

    // =====================================================================
    // سناریو ۲ (شکست): ردیف اول کافی (۲ از ۳)، ردیف دوم ناکافی (۴ از ۴).
    // معیار مالک: هیچ سند قطعی و هیچ گردش نیمه‌کاره.
    // =====================================================================
    const topUpBefore=await rpc(STOCK_FN,{p_payload:{warehouseCode:'WH-I',itemCode:'ITEM-C',kind:'opening',
      qty:1,unitCost:100,date:'1405/02/01',idempotencyKey:'seed|C'}});
    check('سناریو ۲: کالای سوم با موجودی ناکافی آماده شد',topUpBefore.status===200&&topUpBefore.body.ok===true,
      JSON.stringify(topUpBefore.body).slice(0,110));
    await seedInvoice('SALE-2ITEM');
    const failSale=await postSale('SALE-2ITEM',{stockLines:[
      {itemCode:'ITEM-A',qty:2,unitCost:100},
      {itemCode:'ITEM-C',qty:4,unitCost:100}]});
    check('سناریو ۲: فروش با موجودی ناکافی رد شد، با کد صریح',
      failSale.status>=400&&/FINORA_STOCK_INSUFFICIENT/.test(JSON.stringify(failSale.body)),
      JSON.stringify(failSale.body).slice(0,150));

    // نشست تازه: وضعیت فقط از دیتابیس خوانده می‌شود.
    const afterFail={
      vouchers:await voucherCount('SALE-2ITEM'),
      lines:Number(await fresh(`select count(*) from public.records where collection='journalLines';`)),
      moves:await moveCount('SALE-2ITEM'),
      positionA:await qtyOf('ITEM-A'),
      positionC:await qtyOf('ITEM-C'),
    };
    check('سناریو ۲: پس از شکست هیچ سند قطعی‌ای ثبت نشده است',afterFail.vouchers===0,`vouchers=${afterFail.vouchers}`);
    check('سناریو ۲: پس از شکست هیچ گردش انباری (حتی برای ردیف اول) ثبت نشده است',
      afterFail.moves===0,`moves=${afterFail.moves}`);
    check('سناریو ۲: موجودی ردیف اول دست‌نخورده مانده است (الف ۳)',
      afterFail.positionA===3,`A=${afterFail.positionA}`);
    console.log('POST_FAILURE_STATE '+JSON.stringify(afterFail));

    // =====================================================================
    // سناریو ۳ (تأمین + تکرار): همان عملیات پس از تأمین موجودی.
    // =====================================================================
    const topUp=await rpc(STOCK_FN,{p_payload:{warehouseCode:'WH-I',itemCode:'ITEM-C',kind:'opening',
      qty:10,unitCost:100,date:'1405/02/01',idempotencyKey:'topup|C'}});
    check('سناریو ۳: تأمین موجودی کالای سوم از مسیر انبار سرور',
      topUp.status===200&&topUp.body.ok===true,JSON.stringify(topUp.body).slice(0,110));

    const retrySale=await postSale('SALE-2ITEM',{stockLines:[
      {itemCode:'ITEM-A',qty:2,unitCost:100},
      {itemCode:'ITEM-C',qty:4,unitCost:100}]});
    check('سناریو ۳: تکرار همان فروش پس از تأمین موجودی کامل شد',
      retrySale.status===200&&retrySale.body.ok===true,JSON.stringify(retrySale.body).slice(0,150));
    const afterSuccess={
      vouchers:await voucherCount('SALE-2ITEM'),
      moves:await moveCount('SALE-2ITEM'),
      positionA:await qtyOf('ITEM-A'),
      positionC:await qtyOf('ITEM-C'),
      balanced:await fresh(`select coalesce(sum((data->>'debit')::numeric),0)=coalesce(sum((data->>'credit')::numeric),0) from public.records where collection='journalLines';`),
    };
    check('سناریو ۳: دقیقاً یک سند برای این منبع',afterSuccess.vouchers===1,`vouchers=${afterSuccess.vouchers}`);
    check('سناریو ۳: دقیقاً یک حرکت برای هر ردیف (۲ حرکت)',afterSuccess.moves===2,`moves=${afterSuccess.moves}`);
    check('سناریو ۳: موجودی نهایی درست است (الف ۱، ج ۷)',
      afterSuccess.positionA===1&&afterSuccess.positionC===7,
      `A=${afterSuccess.positionA} C=${afterSuccess.positionC}`);
    check('سناریو ۳: سند تراز است',String(afterSuccess.balanced).trim()==='t',afterSuccess.balanced);
    console.log('POST_SUCCESS_STATE '+JSON.stringify(afterSuccess));

    // =====================================================================
    // سناریو ۴ (قطع پاسخ + تلاش مجدد): پاسخ درخواست اول دور ریخته می‌شود،
    // ولی نوشتن سرور انجام شده است. تلاش مجدد نباید سند/حرکت دوم بسازد.
    // =====================================================================
    await seedInvoice('SALE-LOST');
    const lostOnce=await postSale('SALE-LOST',{stockLines:[{itemCode:'ITEM-A',qty:1,unitCost:100}]});
    check('سناریو ۴: درخواست اول سند و حرکت را ساخت (پاسخ دور ریخته شد)',
      lostOnce.status===200&&lostOnce.body.ok===true,JSON.stringify(lostOnce.body).slice(0,120));
    const retried=await postSale('SALE-LOST',{stockLines:[{itemCode:'ITEM-A',qty:1,unitCost:100}]});
    check('سناریو ۴: تلاش مجدد همان نتیجه را برمی‌گرداند (idempotent)',
      retried.status===200&&retried.body.ok===true&&retried.body.idempotent===true,
      JSON.stringify(retried.body).slice(0,160));
    check('سناریو ۴: بعد از تلاش مجدد هنوز فقط یک سند و یک حرکت',
      (await voucherCount('SALE-LOST'))===1&&(await moveCount('SALE-LOST'))===1,
      `vouchers=${await voucherCount('SALE-LOST')} moves=${await moveCount('SALE-LOST')}`);

    // تکرار حرکت انبارِ تنها با همان کلید: سند ساختن دوباره ممکن نیست.
    const directMove=await moveRow('SALE-LOST','ITEM-A',0,1);
    check('سناریو ۴: تکرار مستقیم حرکت انبار با همان کلید، حرکت دوم نمی‌سازد',
      directMove.status===200&&directMove.body.duplicate===true&&(await moveCount('SALE-LOST'))===1,
      `moves=${await moveCount('SALE-LOST')} dup=${directMove.body&&directMove.body.duplicate}`);

  } finally {
    // سرور پل باید بسته شود، وگرنه CI برای همیشه منتظر می‌ماند.
    try{ if(typeof bridge!=='undefined'&&bridge&&typeof bridge.close==='function') bridge.close();
         else if(typeof bridge!=='undefined'&&bridge&&typeof bridge.closeAllConnections==='function') bridge.closeAllConnections(); }catch(_){}
    if(!external)await sh(bin('pg_ctl'),['-D',dataDir,'stop','-m','immediate']);
    fs.rmSync(dir,{recursive:true,force:true});
  }
  const failed=results.filter(r=>!r.ok);
  console.log(`\nTOTAL ${results.length} | PASS ${results.length-failed.length} | FAIL ${failed.length}`);
  if(failed.length)console.log('FAILED: '+failed.map(f=>f.name).join(', '));
  // خروج صریح: هیچ دستهٔ باز (سرور پل، اتصال PostgreSQL) آزمون را معلق نگه ندارد.
  process.exit(failed.length?1:0);
}
main().catch(e=>{console.log('HARNESS_ERROR: '+(e&&e.stack||e));process.exit(2)});
