// بازتولید و پذیرش «LOGIN_CORE_LOAD_FAILED» (گزارش کاربر با تصویر):
// اگر js/core.js حتی یک‌بار در بارگذاری شکست بخورد (شبکهٔ ناپایدار، پاسخ
// نیمه‌کاره، کش خراب)، دکمه‌های ورود برای همیشه غیرفعال می‌ماندند و تنها راه،
// رفرش دستی بود که همان درخواست شکست‌خورده را تکرار می‌کرد.
//
// این آزمون روی خروجی واقعی build (_site/index.html) اجرا می‌شود، اما با
// شبیه‌سازی شکست شبکه برای فایل core. سرور Auth در این آزمون لازم نیست؛ فقط
// آماده‌شدن فرم ورود و مسیر نجات سنجیده می‌شود.
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_LOGIN_PAGES_BASE||'http://127.0.0.1:4173/_site/index.html';

async function blockSupabase(page){
  await page.route('https://*.supabase.co/**',route=>route.abort('blockedbyclient'));
  await page.route('https://cdn.jsdelivr.net/**',route=>route.abort('blockedbyclient'));
  await page.route('https://cdnjs.cloudflare.com/**',route=>route.abort('blockedbyclient'));
  page.on('dialog',dialog=>dialog.dismiss());
}

const status=page=>page.evaluate(()=>({
  text:document.getElementById('auth-login-status')?.textContent||'',
  state:document.getElementById('auth-login-status')?.dataset.state,
  loginDisabled:document.getElementById('auth-login-button')?.disabled,
  retryHidden:document.getElementById('auth-core-retry')?.hidden,
  ready:window.FinoraStartupStatus?.authFormReady===true,
}));

test('a single failed core.js load is retried with a fresh URL and the form becomes usable',async({page})=>{
  await blockSupabase(page);
  const attempts=[];
  await page.route('**/js/core.js*',async route=>{
    attempts.push(route.request().url());
    if(attempts.length===1)return route.abort('failed');   // اولین بار شبکه قطع شد
    return route.continue();
  });
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await expect.poll(async()=>(await status(page)).ready,{timeout:20000}).toBe(true);
  const s=await status(page);
  expect(s.loginDisabled).toBe(false);
  expect(s.retryHidden).toBe(true);
  expect(attempts.length).toBeGreaterThanOrEqual(2);
  // تلاش دوم باید URL تازه داشته باشد (کش‌شکن) تا پاسخ خراب کش‌شده تکرار نشود.
  const [first,second]=attempts;
  expect(second).not.toBe(first);
  expect(new URL(second).searchParams.get('v')).not.toBe(new URL(first).searchParams.get('v'));
});

test('when every automatic retry fails the user gets an explicit retry action, not a dead form',async({page})=>{
  await blockSupabase(page);
  let attempts=0;
  await page.route('**/js/core.js*',async route=>{
    attempts++;
    if(attempts<=3)return route.abort('failed');          // سه شکست پیاپی
    return route.continue();                               // سپس کاربر «تلاش دوباره» می‌زند
  });
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  // Wait for the terminal state, not just the button: the retry button appears
  // between attempts and only the final failure carries the error text.
  await expect.poll(async()=>(await status(page)).text.includes('LOGIN_CORE_LOAD_FAILED'),{timeout:20000}).toBe(true);
  const failed=await status(page);
  expect(failed.retryHidden,JSON.stringify(failed)).toBe(false);
  // دکمهٔ نجات باید واقعاً روی صفحه باشد، نه فقط در DOM.
  const retryBox=await page.locator('#auth-core-retry').boundingBox();
  expect(retryBox?.height||0).toBeGreaterThan(0);
  expect(failed.text).toContain('LOGIN_CORE_LOAD_FAILED');
  expect(failed.loginDisabled).toBe(true);
  await page.locator('#auth-core-retry').click();
  await expect.poll(async()=>(await status(page)).ready,{timeout:20000}).toBe(true);
  const recovered=await status(page);
  expect(recovered.loginDisabled).toBe(false);
  expect(recovered.retryHidden).toBe(true);
  expect(attempts).toBeGreaterThanOrEqual(4);
});

test('a slow but successful core.js never triggers a duplicate core load',async({page})=>{
  await blockSupabase(page);
  const attempts=[];
  await page.route('**/js/core.js*',async route=>{
    attempts.push(route.request().url());
    await new Promise(resolve=>setTimeout(resolve,8000));  // کندتر از مهلت ۶ ثانیه‌ای
    return route.continue();
  });
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await expect.poll(async()=>(await status(page)).ready,{timeout:25000}).toBe(true);
  // بارگذاری کند نباید «شکست» تلقی شود یا نسخهٔ دوم را اجرا کند (تعریف دوباره سراسری/راستی‌آزمایی).
  expect(attempts.length).toBe(1);
  expect(await page.evaluate(()=>window.FinoraStartupStatus?.coreRetryCount||0)).toBe(0);
});

test('the hidden core-retry action takes no layout space on a healthy short desktop login',async({page})=>{
  // رگرسیون واقعیِ CI: دکمهٔ مخفی بدون قاعدهٔ [hidden] یک ردیف ۴۴ پیکسلی اشغال
  // می‌کرد و یادداشت پایین فرم از کادر ۶۰۰ پیکسلی بیرون می‌زد.
  await blockSupabase(page);
  await page.setViewportSize({width:1024,height:600});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await expect.poll(async()=>(await status(page)).ready,{timeout:20000}).toBe(true);
  const s=await status(page);
  expect(s.retryHidden).toBe(true);
  expect(await page.locator('#auth-core-retry').evaluate(el=>el.offsetHeight)).toBe(0);
  expect(await page.locator('#auth-core-retry').boundingBox()).toBeNull();
  const note=await page.locator('.auth-note').boundingBox();
  expect(note.y+note.height).toBeLessThanOrEqual(600);
});
