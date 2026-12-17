// گیت: خطاهای سرور در سه مسیر **جدا** باید فارسی و قابل‌اقدام شوند.
//   ۱) مسیر فروش (finalizeInvoiceDocumentUi → postSale)
//   ۲) مسیر ثبت منبع (postSourceEvent)
//   ۳) مسیر ویرایش منبع (updateSourceEvent)
// پیش از این، پیام خام انگلیسی سرور به کاربر می‌رسید؛ آزمون زیر همان را می‌سنجد.
const {test,expect}=require('@playwright/test');
const FA=/[\u0600-\u06FF]/;
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';

test('server posting errors reach the user as actionable Persian, per path',async({page})=>{
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.FinoraStartupStatus?.appAssetsReady===true&&window.FinoraStartupStatus?.extensionsReady===true,null,{timeout:30000});
  const out=await page.evaluate(()=>{
    // تابع پیام‌رسانی بدون نیاز به ورود/شبکه، همان کدی که UI استفاده می‌کند.
    const cases={
      sale:{code:'SALE_ATOMIC_REQUIRED',message:'SALE_ATOMIC_REQUIRED'},
      post:{code:'FINORA_POSTING_DIRECTION_MISMATCH',message:'FINORA_POSTING_DIRECTION_MISMATCH: sale:A1د/A2ب'},
      edit:{code:'FINORA_ACCOUNT_NOT_IN_PROFILE',message:'FINORA_ACCOUNT_NOT_IN_PROFILE: sale'},
      legacy:{code:'',message:'FINORA_SOURCE_IMMUTABLE: source record linked to posted/reversed accounting history is immutable'},
      amount:{code:'',message:'FINORA_AMOUNT_NOT_AUTHORITATIVE: I9: source=100 event=30'},
      srcAmount:{code:'FINORA_SOURCE_AMOUNT_INVALID',message:'FINORA_SOURCE_AMOUNT_INVALID: S: abc'}
    };
    const res={};
    for(const [k,v] of Object.entries(cases)){
      const e=new Error(v.message);if(v.code)e.code=v.code;
      res[k]=typeof finoraPostingErrorMessage==='function'?finoraPostingErrorMessage(e):'MISSING_FN';
    }
    return res;
  });
  console.log('POSTING_FA_MESSAGES '+JSON.stringify(out));
  expect(out.sale).not.toBe('MISSING_FN');
  for(const [k,msg] of Object.entries(out)){
    // فارسی، و بدون رسیدن پیام خام سرور به کاربر
    expect(msg,'پیام فارسی نیست: '+k).toMatch(FA);
    expect(msg,'کد فنی خام به کاربر رسید: '+k).not.toMatch(/^FINORA_[A-Z_]+:/);
    expect(msg,'کد پیگیری ندارد: '+k).toContain('کد:');
  }
  // هر سه مسیر کد و اقدام متفاوت دارند، نه یک پیام عمومی
  expect(new Set([out.sale,out.post,out.edit]).size,'سه مسیر باید پیام متفاوت بدهند').toBe(3);
  expect(pageErrors).toEqual([]);
});
