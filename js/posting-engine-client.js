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
  // ارقام فارسی/عربی → ASCII. تاریخ و مبالغ در UI فارسی وارد می‌شوند؛ قرارداد
  // سرور فقط ASCII را می‌پذیرد. تبدیل باید در همین مرز انجام شود، نه با تغییر
  // معنای ورودی کاربر.
  const FA_DIGITS=/[۰-۹٠-٩]/g;
  function normalizeDigits(v){
    return String(v==null?'':v).replace(FA_DIGITS,d=>{
      const code=d.charCodeAt(0);
      return String(code>=0x06F0&&code<=0x06F9?code-0x06F0:code-0x0660);
    });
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
    const date=normalizeDigits(ev.date||(typeof getJalaliNumeric==='function'?getJalaliNumeric():'')||'');
    if(!companyId)throw engineError('FINORA_COMPANY_REQUIRED');
    if(!fiscalYearId)throw engineError('FINORA_FISCAL_YEAR_REQUIRED');
    if(!/^\d{4}\/\d{2}\/\d{2}$/.test(date))throw engineError('FINORA_DATE_FORMAT',date);
    return {
      eventId:String(ev.eventId||''),
      companyId,fiscalYearId,date,
      description:String(ev.description||''),
      reference:String(ev.reference||''),
      voucherType:String(ev.voucherType||ev.sourceType||'manual'),
      // F03: سرور مرجع انتخاب پروفایل ثبت خودکار است؛ نوع ثبت باید صریح برود
      // وگرنه ثبت با «نبود پروفایل» رد می‌شود، هرچند پروفایل همان نوع وجود دارد.
      postingKind:String(ev.postingKind||ev.voucherType||ev.sourceType||'manual'),
      sourceType:String(ev.sourceType||'manual'),
      sourceId:String(ev.sourceId||''),
      sourceVersion:Number(ev.sourceVersion||1),
      number:ev.number?String(ev.number):undefined,
      // مرحلهٔ ۳ (خرید): «ذخیرهٔ عادی» سند را موقت می‌گذارد؛ قطعی‌سازی اقدام
      // جداست. اگر mode از این پاکت حذف شود، سرور همیشه posted می‌کند و کلاینت
      // مجبور می‌شود سند را در مرورگر بسازد (همان نقصی که بسته شد).
      mode:ev.mode==='draft'?'draft':undefined,
      // قطعی‌سازی پیش‌نویس متصل: سرور باید بداند کدام سند موقت ارتقا یابد.
      // اگر این فیلد از allow-list حذف شود، سرور سند **دوم** می‌سازد و
      // پیش‌نویس یتیم می‌ماند (شاهد: security gate finalize-linked-draft).
      voucherId:ev.voucherId?String(ev.voucherId):undefined,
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
      if(data===undefined||data===null){
        // تشخیص دقیق نبودِ پاسخ: نام تابع و طول پاسخ، بدون هیچ داده حساس.
        const diag='empty payload for '+fn;
        try{window.FinoraStartupStatus=window.FinoraStartupStatus||{};window.FinoraStartupStatus.lastEngineRpc={fn,empty:true,at:Date.now()};}catch(_){}
        throw engineError('FINORA_RPC_EMPTY_RESPONSE',diag);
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
  // ثبت چک از مسیر RPC اختصاصی؛ کلاینت حق ساخت محلی سند ثبت چک را ندارد.
  // رکورد چک باید ابتدا از sync تأییدشده روی سرور موجود باشد.
  async function registerChequeDraft(chequeId,date,opts){
    const id=String(chequeId||'').trim();
    if(!id)throw engineError('FINORA_CHEQUE_ID_REQUIRED');
    requireFinoraCapability('create');
    const result=await rpc('finora_cheque_register_draft',{
      p_cheque_id:id,p_date:date?normalizeDigits(date):null
    },opts&&opts.timeoutMs);
    if(!result||result.ok!==true||!result.voucherId||!['draft','submitted','reviewed','posted','reversed'].includes(result.status))
      throw engineError('FINORA_CHEQUE_REGISTRATION_UNCONFIRMED','server did not confirm the linked voucher');
    return {...result,engine:ENGINE,atomic:true};
  }
  // برگشت با سند جبرانی. دلیل اجباری است (ADR-004).
  // ------------------------------------------------------------------------
  // ثبت منبع از مسیر اتمیک سرور (فاز ۰ هستهٔ مالی).
  //
  // قرارداد `finora_post_source_event` هم سند و هم پیوند رکورد منبع را در یک
  // تراکنش می‌سازد. تا این مهاجرت روی محیط تست اعمال نشده باشد، این تابع با
  // کد خطای مشخص رد می‌شود؛ فراخوان باید «مسیر جایگزین» را آگاهانه انتخاب کند،
  // نه اینکه یک نوشتن همگام‌سازی عمومی را «ثبت اتمیک» بنامد.
  // ------------------------------------------------------------------------
  const SOURCE_FN='finora_post_source_event';
  // F02/F03: کنترل دسترسی پیش از هر درخواست. سرور هم مالک است؛ این لایه
  // جلوی رفتن درخواستِ بی‌مجوز را می‌گیرد و پیام فارسی روشن می‌دهد.
  function requireFinoraCapability(action){
    if(typeof window==='undefined')return true;
    const decide=window.finoraAccountingWriteAllowed;
    // بدون تصمیم‌گیر در دامنهٔ برنامه (مثلاً آزمون واحد لایه): مالکیت و مجوز را
    // سرور می‌سنجد. گارد محلی فقط با شاهد واقعی RBAC اعمال می‌شود.
    if(typeof decide!=='function')return true;
    const actions=Array.isArray(action)?action:[action];
    let allowed=false;
    try{allowed=actions.some(a=>decide(a)===true);}catch(_){allowed=false;}
    if(!allowed){
      const labels={edit:'ویرایش',create:'ایجاد',review:'بازبینی',approve:'تأیید',
        finalize:'قطعی‌سازی',configure:'مدیریت'};
      const label=actions.map(a=>labels[a]||a).join(' یا ');
      const e=engineError('FINORA_CAPABILITY_REQUIRED',actions.join('|'));
      e.persian='برای این کار در حسابداری دسترسی «'+label+'» لازم است؛ از مدیر سازمان درخواست شود.';
      throw e;
    }
    return true;
  }
  async function postSourceEvent(input,opts){
    requireFinoraCapability('create');
    const ev=input||{};
    const sourceType=String(ev.sourceType||'');
    const sourceId=String(ev.sourceId||'');
    if(!sourceType)throw engineError('FINORA_SOURCE_TYPE_REQUIRED');
    if(!sourceId)throw engineError('FINORA_SOURCE_ID_REQUIRED');
    if(!String(ev.sourceCollection||''))throw engineError('FINORA_SOURCE_COLLECTION_REQUIRED');
    const event=buildEvent(Object.assign({},ev,{voucherType:ev.voucherType||sourceType}));
    let result;
    try{
      result=await rpc(SOURCE_FN,{p_event:Object.assign({},event,{
        sourceCollection:String(ev.sourceCollection),eventId:event.eventId||''
      })},opts&&opts.timeoutMs);
    }catch(e){
      // نبودِ تابع روی سرور یعنی قرارداد اعمال نشده است؛ این وضعیت باید صریح و
      // قابل تشخیص باشد تا فراخوان ناخواسته به مسیر غیراتمیک سقوط نکند.
      const msg=String((e&&e.detail)||(e&&e.message)||'');
      if(/could not find|does not exist|schema cache|PGRST202/i.test(msg))
        throw engineError('FINORA_SOURCE_POSTING_NOT_APPLIED',SOURCE_FN);
      throw e;
    }
    if(!result||result.ok!==true)throw engineError('FINORA_RPC_FAILED','unexpected payload');
    return {...result,engine:ENGINE};
  }
  async function reverseVoucher(voucherId,reason,date,opts){
    const id=String(voucherId||'');const why=String(reason||'').trim();
    if(!id)throw engineError('FINORA_VOUCHER_ID_REQUIRED');
    if(!why)throw engineError('FINORA_REVERSAL_REASON_REQUIRED');
    // برگشت نیز از همان state machine سازمانی می‌گذرد؛ RPC قدیمیِ owner-only
    // دیگر مسیر مجاز نیست. تاریخ برگشت در سرور از سیاست سند/دوره تعیین می‌شود.
    const result=await transitionVoucher(id,'reverse',why,opts);
    if(!result||result.ok!==true)throw engineError('FINORA_RPC_FAILED','unexpected payload');
    return {...result,voucherId:result.reversalVoucherId||null,engine:ENGINE,atomic:true};
  }

  // چرخهٔ سند حسابداری: وضعیت فقط از دروازهٔ سرور تغییر می‌کند.
  // نبود Migration/RPC باید fail-closed باشد؛ هیچ مسیر محلی جایگزین ندارد.
  const VOUCHER_ACTION_CAPABILITIES={
    submit:['create'],
    review:['review','approve'],
    reject:['review','approve','finalize','configure'],
    finalize:['finalize','configure'],
    reverse:['finalize','configure'],
    return_to_draft:['create','configure']
  };
  const VOUCHER_ACTION_TARGET={
    submit:'submitted',review:'reviewed',reject:'rejected',
    finalize:'posted',reverse:'reversed',return_to_draft:'draft'
  };
  function voucherWorkflowNotApplied(e,fn,code){
    const msg=String((e&&(e.detail||e.message))||'');
    if(/PGRST202|could not find|schema cache|does not exist/i.test(msg))
      return engineError(code,fn);
    return e;
  }
  async function transitionVoucher(voucherId,action,reason,opts){
    const id=String(voucherId||''),act=String(action||''),why=String(reason||'').trim();
    if(!id)throw engineError('FINORA_VOUCHER_ID_REQUIRED');
    const caps=VOUCHER_ACTION_CAPABILITIES[act],target=VOUCHER_ACTION_TARGET[act];
    if(!caps||!target)throw engineError('FINORA_OPERATION_INVALID',act);
    if(act==='reverse'&&!why)throw engineError('FINORA_REVERSAL_REASON_REQUIRED');
    requireFinoraCapability(caps);
    let result;
    try{
      result=await rpc('finora_voucher_transition',{
        p_voucher_id:id,p_action:act,p_reason:why||null
      },opts&&opts.timeoutMs);
    }catch(e){throw voucherWorkflowNotApplied(e,'finora_voucher_transition','FINORA_VOUCHER_WORKFLOW_NOT_APPLIED');}
    if(!result||result.ok!==true||result.to!==target)
      throw engineError('FINORA_VOUCHER_TRANSITION_UNCONFIRMED','server did not confirm '+act+' → '+target);
    return {...result,engine:ENGINE,atomic:true};
  }
  async function returnVoucherToDraft(voucherId,reason,opts){
    const id=String(voucherId||''),why=String(reason||'').trim();
    if(!id)throw engineError('FINORA_VOUCHER_ID_REQUIRED');
    if(!why)throw engineError('FINORA_REASON_REQUIRED');
    requireFinoraCapability(['configure','finalize']);
    let result;
    try{
      result=await rpc('finora_voucher_return_to_draft',{p_voucher_id:id,p_reason:why},opts&&opts.timeoutMs);
    }catch(e){throw voucherWorkflowNotApplied(e,'finora_voucher_return_to_draft','FINORA_VOUCHER_REOPEN_NOT_APPLIED');}
    if(!result||result.ok!==true||result.voucherId!==id||result.to!=='draft')
      throw engineError('FINORA_VOUCHER_REOPEN_UNCONFIRMED','server did not confirm return to draft');
    return {...result,engine:ENGINE,atomic:true};
  }
  async function deleteVoucher(voucherId,reason,opts){
    const id=String(voucherId||''),why=String(reason||'').trim();
    if(!id)throw engineError('FINORA_VOUCHER_ID_REQUIRED');
    if(!why)throw engineError('FINORA_REASON_REQUIRED');
    requireFinoraCapability(['create','configure']);
    let result;
    try{
      result=await rpc('finora_voucher_delete',{p_voucher_id:id,p_reason:why},opts&&opts.timeoutMs);
    }catch(e){throw voucherWorkflowNotApplied(e,'finora_voucher_delete','FINORA_VOUCHER_DELETE_NOT_APPLIED');}
    if(!result||result.ok!==true||result.deleted!==id)
      throw engineError('FINORA_VOUCHER_DELETE_UNCONFIRMED','server did not confirm deletion');
    return {...result,engine:ENGINE,atomic:true};
  }
  async function deleteVoucherDirect(voucherId,reason,opts){
    const id=String(voucherId||''),why=String(reason||'').trim();
    if(!id)throw engineError('FINORA_VOUCHER_ID_REQUIRED');
    if(!why)throw engineError('FINORA_REASON_REQUIRED');
    requireFinoraCapability(['configure','finalize']);
    let result;
    try{
      result=await rpc('finora_voucher_direct_delete',{p_voucher_id:id,p_reason:why},opts&&opts.timeoutMs);
    }catch(e){throw voucherWorkflowNotApplied(e,'finora_voucher_direct_delete','FINORA_VOUCHER_DELETE_NOT_APPLIED');}
    if(!result||result.ok!==true||result.deleted!==id)
      throw engineError('FINORA_VOUCHER_DELETE_UNCONFIRMED','server did not confirm deletion');
    return {...result,engine:ENGINE,atomic:true};
  }
  // Alias retained for the journal UI. The alias is always an RPC call, never a
  // local status mutation.
  window.jeServerTransition=transitionVoucher;
  // پیش‌بررسی سبک سمت کلاینت: فقط برای پیام‌دادن سریع به کاربر، نه جای اعتبارسنجی سرور.
  function preflight(input){
    try{buildEvent(input);return {ok:true};}
    catch(e){return {ok:false,code:e.code,message:e.message};}
  }

  // تخصیص دریافت/پرداخت به فاکتور (R2/G08). سرور مالک سقف است؛ این فقط پیش‌بررسی است.
  // اگر تخصیص از ماندهٔ اعلام‌شده بیشتر باشد، همان‌جا با کد روشن رد می‌شود.
  function checkAllocation(input){
    const i=input||{};
    const amount=Number(i.amount||0);
    const already=Number(i.alreadyAllocated||0);
    const settleable=Number(i.settleable||0);
    if(!i.invoiceId)throw engineError('FINORA_INVOICE_ID_REQUIRED');
    if(!(amount>0))throw engineError('FINORA_ALLOCATION_POSITIVE_REQUIRED',String(amount));
    if(settleable<=0)throw engineError('FINORA_INVOICE_NOT_FOUND',String(i.invoiceId));
    const remaining=settleable-already;
    if(amount>remaining)throw engineError('FINORA_ALLOCATION_EXCEEDS_INVOICE',amount+' > '+remaining);
    return {ok:true,remaining:remaining-amount};
  }
  // خواندن جمع تخصیص‌های یک فاکتور از سرور (مرجع نهایی، نه محاسبهٔ محلی)
  async function invoiceAllocatedTotal(invoiceType,invoiceId,opts){
    if(!invoiceType||!invoiceId)throw engineError('FINORA_INVOICE_ID_REQUIRED');
    const data=await rpc('finora_allocation_totals',{p_invoice_type:String(invoiceType),p_invoice_id:String(invoiceId)},opts&&opts.timeoutMs);
    return data;
  }

  // چرخهٔ عمر چک (R3/G10). وضعیت فقط با تابع سروری تغییر می‌کند؛ این لایه فقط
  // انتقال را درخواست می‌دهد و خطای سرور را با کد FINORA_* برمی‌گرداند.
  const CHEQUE_TERMINAL=['settled','returned','cancelled'];
  function chequeTransitionAllowed(from,to,direction){
    const g=new Set([
      'registered>deposited','registered>cleared','registered>cancelled','registered>endorsed',
      'deposited>cleared','deposited>bounced','deposited>cancelled',
      'bounced>returned','bounced>redeposited','redeposited>cleared','redeposited>bounced',
      'cleared>settled','endorsed>cleared','endorsed>bounced'
    ]);
    if(CHEQUE_TERMINAL.includes(from))return false;
    if(!g.has(from+'>'+to))return false;
    if(to==='deposited'&&direction!=='received')return false;
    if(to==='endorsed'&&direction!=='received')return false;
    return true;
  }
  function preflightCheque(input){
    const i=input||{};
    const from=String(i.from||'');const to=String(i.to||'');
    if(!i.chequeId)return {ok:false,code:'FINORA_CHEQUE_ID_REQUIRED'};
    if(!to)return {ok:false,code:'FINORA_CHEQUE_STATUS_REQUIRED'};
    if(from===to)return {ok:false,code:'FINORA_CHEQUE_NO_TRANSITION'};
    if(CHEQUE_TERMINAL.includes(from))return {ok:false,code:'FINORA_CHEQUE_TERMINAL_STATE'};
    if(!chequeTransitionAllowed(from,to,String(i.direction||'')))return {ok:false,code:'FINORA_CHEQUE_TRANSITION_INVALID'};
    if(['bounced','cancelled','returned','redeposited'].includes(to)&&!String(i.reason||'').trim())
      return {ok:false,code:'FINORA_CHEQUE_REASON_REQUIRED'};
    return {ok:true};
  }
  async function chequeTransition(input,opts){
    const pre=preflightCheque(input);
    if(!pre.ok)throw engineError(pre.code);
    return rpc('finora_cheque_transition',{
      p_cheque_id:String(input.chequeId),
      p_to_status:String(input.to),
      p_reason:String(input.reason||'')
    },opts&&opts.timeoutMs);
  }


  // حرکت انبار از مسیر اتمیک سرور. موجودی و میانگین بهای تمام‌شده فقط سمت
  // سرور تعیین می‌شوند؛ کلاینت فقط درخواست و نتیجه را منتقل می‌کند.
  // کلید idempotency از منبع + ردیف ساخته می‌شود تا تکرار همان فروش موجودی را
  // دو بار کم نکند.
  async function stockMove(input,opts){
    const p=input||{};
    const kind=String(p.kind||'');
    if(!kind)throw engineError('FINORA_STOCK_KIND_INVALID');
    if(!String(p.warehouseCode||''))throw engineError('FINORA_WAREHOUSE_UNKNOWN');
    if(!String(p.itemCode||''))throw engineError('FINORA_ITEM_REQUIRED');
    const qty=Number(p.qty||0);
    if(!(qty>0))throw engineError('FINORA_STOCK_QTY_INVALID');
    const payload={
      warehouseCode:String(p.warehouseCode),itemCode:String(p.itemCode),kind,qty,
      date:normalizeDigits(p.date||''),unitCost:p.unitCost==null?'':String(p.unitCost),
      sourceType:String(p.sourceType||''),sourceId:String(p.sourceId||''),
      idempotencyKey:String(p.idempotencyKey||'')
    };
    const result=await rpc('finora_stock_move',{p_payload:payload},opts&&opts.timeoutMs);
    if(!result||result.ok!==true||!result.movementId)
      throw engineError('FINORA_STOCK_MOVE_FAILED','server did not confirm the stock movement');
    return {...result,engine:ENGINE,atomic:true};
  }
  // ------------------------------------------------------------------------
  // Issues #245 / #246 — قطعی‌سازی انبار اقدام جداگانه است، نه اثر جانبی ذخیره.
  //
  // قبل: دکمهٔ «ثبت قطعی گردش» رکورد را با status='posted' خودِ کلاینت می‌نوشت و
  // سرور هم می‌پذیرفت؛ هیچ مجوزی به نام approve در کد نبود. پس هر عضو با
  // inventory:create اثر انبار و سند قطعی می‌ساخت.
  // بعد: نوشتن = پیش‌نویس؛ effect فقط از finora_inventory_approve که مجوز
  // 'approve' را در سرور می‌سنجد. پیام موفقیت فقط با ok===true سرور.
  // ------------------------------------------------------------------------
  function inventoryApproveError(code){
    const map={
      FINORA_INVENTORY_APPROVE_DENIED:'مجوز «تأیید انبار» لازم است؛ این کار را به تأییدکنندهٔ انبار بسپارید.',
      FINORA_INVENTORY_APPROVE_REQUIRED:'قطعی‌سازی انبار فقط از دکمهٔ «تأیید» انجام می‌شود.',
      FINORA_INVENTORY_RECORD_NOT_FOUND:'رکورد انبار پیدا نشد؛ ابتدا پیش‌نویس را ذخیره کنید.',
      FINORA_STOCK_INSUFFICIENT:'موجودی انبار برای این خروج کافی نیست.',
      FINORA_WAREHOUSE_UNKNOWN:'انبار شناخته نشد.',
      FINORA_INVENTORY_PAYLOAD_INVALID:'کالا و انبار برای تأیید لازم است.'
    };
    return map[code]||'تأیید انبار انجام نشد؛ پیام سرور: '+code;
  }
  async function inventoryApprove(input,opts){
    const i=input||{};
    const recordId=String(i.recordId||'');
    const collection=String(i.collection||'stockMovements');
    if(!recordId)throw engineError('FINORA_INVENTORY_RECORD_REQUIRED');
    const fn=collection==='inventoryCounts'?'finora_inventory_count_approve':'finora_inventory_approve';
    let result;
    try{
      result=await rpc(fn,{p_record_id:recordId,p_payload:i.payload||{}},opts&&opts.timeoutMs);
    }catch(e){
      const code=(e&&(e.code||(String(e.message||'').match(/FINORA_[A-Z_]+/)||[''])[0]))||'FINORA_RPC_FAILED';
      const err=engineError(code,String(e&&e.message||''));
      err.persian=inventoryApproveError(code);
      throw err;
    }
    // موفقیت فقط با تأیید صریح سرور؛ نه با خوش‌بینی کلاینت.
    if(!result||result.ok!==true||result.status!=='posted')
      throw engineError('FINORA_INVENTORY_APPROVE_UNCONFIRMED','server did not confirm the approval');
    return {...result,engine:ENGINE,atomic:true};
  }
  // ------------------------------------------------------------------------
  // فروش اتمیک: گردش انبار هر ردیف و سند حسابداری در یک تراکنش سرور.
  //
  // چرا این تابع جدا از postSourceEvent است: در مسیر قدیمی اول سند قطعی می‌شد
  // و بعد موجودی کم می‌شد؛ اگر ردیف دوم موجودی نداشت، سند قطعی بدون گردش
  // انبار می‌ماند (شاهد: POST_FAILURE_STATE با vouchers=1 و moves=1).
  // قرارداد `finora_post_sale` هر دو را در یک تراکنش انجام می‌دهد: خطا ⇒ نه
  // سند، نه حرکت؛ تکرار با همان کلید ⇒ همان یک سند و همان حرکت‌ها.
  // ------------------------------------------------------------------------
  const SALE_FN='finora_post_sale';
  async function postSale(input,opts){
    // همان گارد مسیر ثبت: فروش هم نوشتن در حسابداری است. بدون آن، دکمهٔ
    // قطعی‌سازی فروش با مجوز نداشته هم به سرور می‌رسید.
    requireFinoraCapability('create');
    const ev=input||{};
    const sourceId=String(ev.sourceId||'');
    if(!sourceId)throw engineError('FINORA_SOURCE_ID_REQUIRED');
    if(!String(ev.warehouseCode||''))throw engineError('FINORA_WAREHOUSE_UNKNOWN');
    const event=buildEvent(Object.assign({},ev,{voucherType:ev.voucherType||'sale'}));
    const stockLines=(Array.isArray(ev.stockLines)?ev.stockLines:[]).map(l=>({
      itemCode:String(l.itemCode||''),
      qty:Number(l.qty||0),
      unitCost:l.unitCost==null?'':String(l.unitCost)
    }));
    let result;
    try{
      result=await rpc(SALE_FN,{p_payload:{
        warehouseCode:String(ev.warehouseCode),
        date:normalizeDigits(ev.date||event.date||''),
        event:Object.assign({},event,{sourceCollection:String(ev.sourceCollection||'')}),
        stockLines
      }},opts&&opts.timeoutMs);
    }catch(e){
      const msg=String((e&&e.detail)||(e&&e.message)||'');
      if(/could not find|does not exist|schema cache|PGRST202/i.test(msg))
        throw engineError('FINORA_SALE_POSTING_NOT_APPLIED',SALE_FN);
      throw e;
    }
    if(!result||result.ok!==true||!result.voucherId)
      throw engineError('FINORA_RPC_FAILED','unexpected payload');
    return {...result,engine:ENGINE,atomic:true};
  }
  // ویرایش اتمیک منبع متصل: منبع و آرتیکل‌های سند متصل با هم، فقط اگر سند
  // هنوز draft باشد. مجوز این کار سرور است؛ کلاینت بدون تأیید صریح
  // )ok && edited( هرگز وضعیت را تغییر نمی‌دهد.
  async function updateSourceEvent(input,opts){
    requireFinoraCapability('edit');
    const event=buildEvent(input);
    const sourceCollection=String(input&&input.sourceCollection||'');
    if(!sourceCollection||!event.sourceId)throw engineError('FINORA_SOURCE_REQUIRED');
    const payload={...event,sourceCollection};
    if(input&&input.voucherId)payload.voucherId=String(input.voucherId);
    if(input&&input.sourceData&&typeof input.sourceData==='object')payload.sourceData=input.sourceData;
    const result=await rpc('finora_update_source_event',{p_event:payload},opts&&opts.timeoutMs);
    if(!result||result.ok!==true||result.edited!==true)
      throw engineError('FINORA_SOURCE_EDIT_UNCONFIRMED','server did not confirm the edit');
    return {...result,engine:ENGINE,atomic:true};
  }
  window.FinoraPostingEngine={version:ENGINE,normalizeDigits,postEvent,registerChequeDraft,postSourceEvent,postSale,updateSourceEvent,stockMove,inventoryApprove,inventoryApproveError,reverseVoucher,transitionVoucher,returnVoucherToDraft,deleteVoucher,deleteVoucherDirect,preflight,buildEvent,checkAllocation,invoiceAllocatedTotal,chequeTransition,preflightCheque,REAL_UNAVAILABLE};
})();
