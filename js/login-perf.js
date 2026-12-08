/* Finora — سنجش تفکیکی مسیر ورود.
   کتابچه «کندی ورود» را به‌صورت یک عدد کلی نمی‌پذیرد؛ هر مرحله جدا سنجیده
   می‌شود (اجزای نرم‌افزار، مشخصات حساب، اطلاعات شرکت، نمایش پوسته) تا معلوم
   شود زمان کجا می‌رود.

   این فایل هیچ رفتاری را تغییر نمی‌دهد: فقط زمان‌ها را در حافظه نگه می‌دارد و
   یک خلاصهٔ p95 برای پشتیبانی قابل خواندن می‌کند. هیچ داده‌ای به شبکه نمی‌رود. */
(function(){
  const STAGES=['APP_ASSETS','ACCOUNT_CONTEXT','TENANT_RECORDS','SHELL_READY'];
  const KEEP=50;                       // آخرین ۵۰ ورود؛ کافی برای p95 و سبک.
  let current=null;                    // {startedAt, stages:{}, done:false}
  const history=[];

  function percentile(values,p){
    if(!values.length)return null;
    const s=[...values].sort((a,b)=>a-b);
    return s[Math.min(s.length-1,Math.ceil(s.length*p)-1)];
  }
  function ensure(){
    if(current)return current;
    current={startedAt:Date.now(),stages:{},done:false};
    return current;
  }
  function summarise(rows){
    const stages={};
    STAGES.forEach(name=>{
      const xs=rows.map(r=>r.stages[name]).filter(v=>typeof v==='number');
      if(xs.length)stages[name]={count:xs.length,p50:percentile(xs,0.5),p95:percentile(xs,0.95),max:Math.max(...xs)};
    });
    const totals=rows.map(r=>r.total).filter(v=>typeof v==='number');
    return {samples:rows.length,stages,total:totals.length?{p50:percentile(totals,0.5),p95:percentile(totals,0.95),max:Math.max(...totals)}:null};
  }

  // ضبط زمان یک مرحله؛ اول هر ورود، ورودی تازه باز می‌شود.
  window.finoraRecordLoginStage=function(stage,ms){
    if(!current||current.done){
      current={startedAt:Date.now(),stages:{},done:false};
      window.FinoraStartupStatus=window.FinoraStartupStatus||{};
      window.FinoraStartupStatus.loginStartedAt=current.startedAt;
    }
    const value=Math.max(0,Math.round(Number(ms)||0));
    // اگر مرحله چند بار صدا زده شد، مجموع زمان آن مرحله ثبت می‌شود.
    current.stages[stage]=(current.stages[stage]||0)+value;
  };

  // پایان ورود: پوسته آماده است. خلاصه در FinoraStartupStatus می‌نشیند.
  window.finoraMarkLoginComplete=function(){
    const c=ensure();
    if(c.done)return window.FinoraStartupStatus.loginSummary;
    c.done=true;
    const sample={at:new Date().toISOString(),startedAt:c.startedAt,
      total:Date.now()-c.startedAt,stages:{...c.stages}};
    history.push(sample);
    while(history.length>KEEP)history.shift();
    window.FinoraStartupStatus=window.FinoraStartupStatus||{};
    window.FinoraStartupStatus.loginSamples=history.length;
    window.FinoraStartupStatus.lastLogin=sample;
    window.FinoraStartupStatus.loginSummary=summarise(history);
    return window.FinoraStartupStatus.loginSummary;
  };

  // خلاصهٔ قابل خواندن برای پشتیبانی (متنی، بدون داده حساس).
  window.finoraLoginPerfReport=function(){
    const s=window.FinoraStartupStatus?.loginSummary||summarise(history);
    const lines=['مسیر ورود — '+s.samples+' نمونه'];
    if(s.total)lines.push('کل ورود: p50 '+s.total.p50+'ms · p95 '+s.total.p95+'ms · بدترین '+s.total.max+'ms');
    STAGES.forEach(name=>{
      const v=s.stages[name];
      if(v)lines.push(name+': p50 '+v.p50+'ms · p95 '+v.p95+'ms · بدترین '+v.max+'ms');
    });
    return lines.join('\n');
  };

  window.finoraResetLoginPerf=function(){history.length=0;current=null;
    if(window.FinoraStartupStatus){delete window.FinoraStartupStatus.loginSummary;
      delete window.FinoraStartupStatus.lastLogin;delete window.FinoraStartupStatus.loginSamples;}};
})();
