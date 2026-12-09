// Issues #245 / #246 — مرز مجوز انبار از دکمهٔ واقعی مرورگر.
// قرارداد: ذخیره = پیش‌نویس؛ اثر انبار فقط با «تأیید» و تأیید صریح سرور؛
// رد مجوز ⇒ نه وضعیت عوض می‌شود نه پیام موفقیت.
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';

async function openApp(page){
  const st={calls:[],alerts:[],approveResult:null,payloads:[]};
  await page.exposeFunction('qaApprove',async(name,args)=>{
    st.calls.push(name);st.payloads.push(args);
    if(st.approveResult&&st.approveResult.error)throw new Error(st.approveResult.error);
    return st.approveResult||{ok:true,status:'posted',postedAt:'1405/09/15T10:00:00'};
  });
  await page.exposeFunction('qaRead',async()=>[]);
  await page.exposeFunction('qaWrite',async()=>({error:null}));
  await page.route(/https:\/\/[^/]*supabase\.co\//,r=>r.abort());
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  await page.evaluate(async()=>{
    window.__f0Alerts=[];window.alert=m=>window.__f0Alerts.push(String(m));window.confirm=()=>true;
    fetchCurrentUser=async()=>({id:'FINORA_INV_QA',username:'qa',email:'qa@example.invalid',fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeMigrateLegacyData=()=>{};
    sb.from=c=>({select:()=>({order(){return this;},async range(){return {data:[],error:null};}})});
    sb.rpc=async(n,a)=>{
      if(n==='finora_inventory_approve'||n==='finora_inventory_count_approve')return {data:await window.qaApprove(n,a),error:null};
      if(n==='finora_sync_records'){const r=await window.qaWrite(a);return {data:null,error:r.error||null};}
      throw Error('Unexpected RPC '+n);
    };
    await enterApp();
    const u=currentUser.id;
    datastore.companies=[{id:'CO-INV',ownerUserId:u,name:'شرکت آزمون انبار',isActive:true}];
    datastore.settings=[{id:'SET-INV',ownerUserId:u,default_company_id:'CO-INV',active_company_id:'CO-INV'}];
    datastore.fiscalYears=[{id:'FY-INV',ownerUserId:u,companyId:'CO-INV',title:'۱۴۰۵',startDate:'1405/01/01',endDate:'1405/12/29',status:'open'}];
    datastore.warehouses=[{id:'WH-1',ownerUserId:u,companyId:'CO-INV',code:'WH1',name:'انبار مرکزی',active:true}];
    datastore.products=[{id:'P-1',ownerUserId:u,companyId:'CO-INV',code:'IT1',name:'کالای آزمون',unit:'عدد',
      type:'goods',buy_price:1000,sale_price:1500,salePrice:1500,purchase_price:1000,purchasePrice:1000,stock:0,isActive:true}];
    if(typeof afSetCompanyId==='function'){try{afSetCompanyId('CO-INV');}catch(_){}}
    if(typeof p5EnsureSeed==='function'){try{p5EnsureSeed();}catch(_){}}
    // مودال خوش‌آمدگویی کلیک را می‌گیرد؛ در آزمون رفتاری بسته می‌شود (نه با ترفند).
    document.querySelectorAll('.modal-backdrop.active').forEach(x=>x.classList.remove('active'));
    datastore.warehouses=[{id:'WH-1',ownerUserId:u,companyId:'CO-INV',code:'WH1',name:'انبار مرکزی',active:true}];
    // صفحهٔ انبار باید واقعاً نمای فعال باشد تا دکمه‌ها قابل کلیک باشند.
    switchView('view-inventory');p5Render('view-inventory');p5RenderInventory();
    document.querySelectorAll('.modal-backdrop.active').forEach(x=>x.classList.remove('active'));
  });
  return st;
}

test('ذخیرهٔ گردش انبار فقط پیش‌نویس است و اثر انبار/سند نمی‌سازد',async({page})=>{
  const st=await openApp(page);
  const before=await page.evaluate(()=>({vouchers:(datastore.journalVouchers||[]).length}));
  await page.evaluate(()=>{
    document.getElementById('p5-mv-kind').value='adjustment_in';
    document.getElementById('p5-mv-product').value='P-1';
    document.getElementById('p5-mv-from').value='WH-1';
    document.getElementById('p5-mv-qty').value='5';
    document.getElementById('p5-mv-cost').value='1000';
  });
  await page.click('button:has-text("ذخیرهٔ پیش‌نویس گردش")');
  await page.waitForTimeout(300);
  const after=await page.evaluate(()=>({
    moves:(datastore.stockMovements||[]).map(m=>({status:m.status,hasVoucher:!!m.journalVoucherId})),
    vouchers:(datastore.journalVouchers||[]).length,
    alerts:window.__f0Alerts.slice()
  }));
  expect(after.moves.length).toBe(1);
  expect(after.moves[0].status).toBe('draft');
  expect(after.moves[0].hasVoucher).toBe(false);
  expect(after.vouchers).toBe(before.vouchers);
  expect(after.alerts.join(' ')).toContain('پیش‌نویس');
  expect(st.calls.length).toBe(0);
});

test('تأیید مجاز: وضعیت فقط با تأیید سرور posted می‌شود',async({page})=>{
  const st=await openApp(page);
  await page.evaluate(()=>{
    datastore.stockMovements=[{id:'SM-QA-1',ownerUserId:currentUser.id,companyId:'CO-INV',kind:'adjustment_in',
      productId:'P-1',warehouseId:'WH-1',warehouseCode:'WH1',qty:4,unitCost:1000,date:'1405/09/15',
      status:'draft',accountingStatus:'draft'}];
    switchView('view-inventory');p5Render('view-inventory');p5RenderInventory();
    document.querySelectorAll('.modal-backdrop.active').forEach(x=>x.classList.remove('active'));
  });
  await page.locator('#p5-inventory-root button:has-text("تأیید")').first().click();
  await page.waitForTimeout(400);
  const after=await page.evaluate(()=>({
    status:datastore.stockMovements.find(m=>m.id==='SM-QA-1').status,
    alerts:window.__f0Alerts.slice()
  }));
  expect(st.calls).toEqual(['finora_inventory_approve']);
  expect(st.payloads[0].p_record_id).toBe('SM-QA-1');
  expect(after.status).toBe('posted');
  expect(after.alerts.join(' ')).toContain('تأیید شد');
});

test('رد مجوز: پیام فارسی سرور نمایش داده می‌شود و وضعیت دست نمی‌خورد',async({page})=>{
  const st=await openApp(page);
  st.approveResult={error:'FINORA_INVENTORY_APPROVE_DENIED: مجوز تأیید انبار لازم است'};
  await page.evaluate(()=>{
    datastore.stockMovements=[{id:'SM-QA-2',ownerUserId:currentUser.id,companyId:'CO-INV',kind:'adjustment_in',
      productId:'P-1',warehouseId:'WH-1',warehouseCode:'WH1',qty:2,unitCost:1000,date:'1405/09/15',
      status:'draft',accountingStatus:'draft'}];
    switchView('view-inventory');p5Render('view-inventory');p5RenderInventory();
    document.querySelectorAll('.modal-backdrop.active').forEach(x=>x.classList.remove('active'));
  });
  await page.locator('#p5-inventory-root button:has-text("تأیید")').first().click();
  await page.waitForTimeout(400);
  const after=await page.evaluate(()=>({
    status:datastore.stockMovements.find(m=>m.id==='SM-QA-2').status,
    alerts:window.__f0Alerts.slice()
  }));
  expect(after.status).toBe('draft');
  expect(after.alerts.join(' ')).toContain('مجوز');
  expect(after.alerts.join(' ')).not.toContain('تأیید شد');
});
