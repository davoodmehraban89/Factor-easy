/* Finora R1 — لایهٔ فراخوانی موتور ثبت اتمیک (فقط افزودنی).
   این فایل هیچ رفتاری از مسیر قبلی را حذف نمی‌کند؛ فقط یک API رسمی برای ثبت سند
   از طریق RPC سرور (finora_post_event) و برگشت (finora_reverse_voucher) می‌دهد.

   قرارداد ADR-002: سرویس دامنه رخداد می‌فرستد؛ تعادل/شماره/قفل/ممیزی را سرور اعمال می‌کند.
   رفتار در محیط بدون سرور مهاجرت‌شده: خطای صریح FINORA_ENGINE_UNAVAILABLE — هرگز سند محلی نمی‌سازد.
*/
(function(){
  const ENGINE='post_event/v1';
  const DEFAULT_TIMEOUT_MS=15000;
  const REAL_UNAVAILABLE=(window.FINORA_ENGINE_AVAILABLE===false);
  function engineError(code,detail){
    const e=new Error(code+(detail?': '+detail:''));
    e.code=code;e.detail=detail||'';e.finoraEngine=true;
    return e;
  }
  function normalizeLines(lines){
    if(!Array.isArray(lines)||lines.length<2)throw engineError('FINORA_MIN_TWO_LINES',String(lines&&lines.length||0));
    return lines.map(l=>({
      accountId:String(l.accountId||''),
      debit:Number(l.debit||0),
      credit:Number(l.credit||0),
      description:String(l.description||''),
      dimensions:(l.dimensions||[]).map(d=>({dimensionTypeId:String(d.dimensionTypeId||''),dimensionValueId:String(d.dimensionValueId||'')}))
    }));
  }
  function buildEvent(input){
    const ev=input||{};
    const companyId=String(ev.companyId||(typeof afCompanyId==='function'?afCompanyId():'')||'');
    const fiscalYearId=String(ev.fiscalYearId||'');
    const date=String(ev.date||(typeof getJalaliNumeric==='function'?getJalaliNumeric():'')||'');
    if(!companyId)throw engineError('FINORA_COMPANY_REQUIRED');
    if(!fiscalYearId)throw engineError('FINORA_FISCAL_YEAR_REQUIRED');
    if(!/^\d{4}\/\d{2}\/\d{2}$/.test(date))throw engineError('FINORA_DATE_FORMAT',date);
    return {
      eventId:String(ev.eventId||''),
      companyId,fiscalYearId,date,
      description:String(ev.description||''),
      reference:String(ev.reference||''),
      voucherType:String(ev.voucherType||ev.sourceType||'manual'),
      sourceType:String(ev.sourceType||'manual'),
      sourceId:String(ev.sourceId||''),
      sourceVersion:Number(ev.sourceVersion||1),
      number:ev.number?String(ev.number):undefined,
      lines:normalizeLines(ev.lines)
    };
  }
  async function rpc(fn,args,timeoutMs){
    if(REAL_UNAVAILABLE||typeof sb==='undefined'||!sb||typeof sb.rpc!=='function')throw engineError('FINORA_ENGINE_UNAVAILABLE');
    const budget=Number(timeoutMs||DEFAULT_TIMEOUT_MS);
    let timer=null;
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(engineError('FINORA_ENGINE_TIMEOUT',budget+'ms')),budget)});
    try{
      const call=sb.rpc(fn,args);
      const {data,error}=await Promise.race([call,timeout]);
      if(error){
        const msg=String(error.message||'');
        const code=(msg.match(/FINORA_[A-Z_]+/)||['FINORA_RPC_FAILED'])[0];
        throw engineError(code,msg.slice(0,200));
      }
      return data;
    }finally{clearTimeout(timer)}
  }
  // ثبت اتمیک رخداد مالی. خروجی: {ok,idempotent,voucherId,number,debit,credit,txnId}
  async function postEvent(input,opts){
    const event=buildEvent(input);
    const result=await rpc('finora_post_event',{p_event:event},opts&&opts.timeoutMs);
    if(!result||result.ok!==true)throw engineError('FINORA_RPC_FAILED','unexpected payload');
    return {...result,engine:ENGINE};
  }
  // برگشت با سند جبرانی. دلیل اجباری است (ADR-004).
  async function reverseVoucher(voucherId,reason,date,opts){
    const id=String(voucherId||'');const why=String(reason||'').trim();
    if(!id)throw engineError('FINORA_VOUCHER_ID_REQUIRED');
    if(!why)throw engineError('FINORA_REVERSAL_REASON_REQUIRED');
    const result=await rpc('finora_reverse_voucher',{
      p_voucher_id:id,
      p_date:String(date||(typeof getJalaliNumeric==='function'?getJalaliNumeric():'')),
      p_reason:why
    },opts&&opts.timeoutMs);
    if(!result||result.ok!==true)throw engineError('FINORA_RPC_FAILED','unexpected payload');
    return {...result,engine:ENGINE};
  }
  // پیش‌بررسی سبک سمت کلاینت: فقط برای پیام‌دادن سریع به کاربر، نه جای اعتبارسنجی سرور.
  function preflight(input){
    try{buildEvent(input);return {ok:true};}
    catch(e){return {ok:false,code:e.code,message:e.message};}
  }
  window.FinoraPostingEngine={version:ENGINE,postEvent,reverseVoucher,preflight,buildEvent,REAL_UNAVAILABLE};
})();
