const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_TEST_BASE_URL||'http://127.0.0.1:4173/index.html';

// This catches treating a financial-position balance as period movement. All
// journals are synthetic; the actual journal projection, report and UI run.
test('financial report filters retain opening balances and disclose period profit separately',async({page,context})=>{
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await context.route('**/*',route=>new URL(route.request().url()).origin===new URL(BASE).origin?route.continue():route.abort());
 await page.goto(BASE,{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.FinoraStartupStatus?.extensionsReady&&window.FinoraStartupStatus?.authChecked);
 await page.evaluate(()=>{
  const ownerUserId='QA_REPORT_OWNER',companyId='QA_REPORT_COMPANY';
  currentUser={id:ownerUserId,role:'admin',organizationId:'QA_REPORT_ORG',isOrganizationOwner:true,organizations:[],modules:['full_suite'],commercialModules:['full_suite'],modulePermissions:[],subscription:{type:'lifetime',status:'active',endDate:'2099-01-01'}};
  COLLS.forEach(key=>datastore[key]=[]);
  datastore.companies=[{id:companyId,ownerUserId,name:'شرکت گزارش آزمایشی'}];
  datastore.settings=[{ownerUserId,default_company_id:companyId,currency_mode:'rial',currency_custom:''}];
  datastore.accounts=[
   ['CASH','1101','صندوق','asset','cash_default'],
   ['EQUITY','3101','سرمایه','equity',''],
   ['REV','4101','درآمد','revenue','revenue_default'],
   ['EXP','6101','هزینه','expense','expense_default']
  ].map(([id,code,title,accountType,systemRole])=>({id,code,title,accountType,systemRole,ownerUserId,companyId,active:true,postingAllowed:true}));
  const add=(id,date,status,amount,debitAccount,creditAccount,scope=companyId)=>{
   datastore.journalVouchers.push({id,ownerUserId,companyId:scope,number:id,date,status,totalDebit:amount,totalCredit:amount});
   datastore.journalLines.push(
    {id:id+'D',voucherId:id,ownerUserId,companyId:scope,accountId:debitAccount,debit:amount,credit:0},
    {id:id+'C',voucherId:id,ownerUserId,companyId:scope,accountId:creditAccount,debit:0,credit:amount});
  };
  add('OPENING','1405/01/01','posted',1000,'CASH','EQUITY');
  add('EARLIER_SALE','1405/01/10','reversed',100,'CASH','REV');
  add('CURRENT_SALE','1405/02/01','posted',200,'CASH','REV');
  add('EXPENSE','1405/02/02','posted',50,'EXP','CASH');
  add('REVERSAL','1405/02/03','posted',100,'REV','CASH');
  add('FUTURE','1405/03/01','posted',777,'CASH','REV');
  add('DRAFT','1405/02/10','draft',999,'CASH','REV');
  add('OTHER_COMPANY','1405/02/01','posted',5000,'CASH','REV','QA_OTHER_COMPANY');
  // Intercept the write boundary, not the read/model functions under test.
  window.__reportWrites=0;
  saveDatastore=()=>{window.__reportWrites++};
  sb.rpc=async()=>{window.__reportWrites++;return {data:[],error:null}};
  window.__reportBookBefore=JSON.stringify({vouchers:datastore.journalVouchers,lines:datastore.journalLines,accounts:datastore.accounts});
  document.querySelector('#auth-screen').style.display='none';
  document.body.classList.remove('shell-panel-collapsed');
  applyLicensedModuleUI();
 });
 await page.locator('#module-rail [data-module="reports"]').click();
 await page.locator('#module-panel-links [data-task="financials"]').click();
 const report=page.locator('#p6-reporting-root [data-finora-task="financials"]');
 await expect(report).toBeVisible();
 const valueAfter=label=>report.getByRole('cell',{name:label,exact:true}).locator('xpath=following-sibling::td[1]');
 const filter=async(from,to)=>{
  await page.locator('#p6-from').fill(from);
  await page.locator('#p6-to').fill(to);
  await page.getByRole('button',{name:'اعمال فیلتر',exact:true}).click();
  await expect(page.locator('#p6-from')).toHaveValue(from);
  await expect(page.locator('#p6-to')).toHaveValue(to);
 };
 await filter('1405/02/01','1405/02/28');
 await expect(valueAfter('دارایی')).toHaveText('۱٬۱۵۰');
 await expect(valueAfter('درآمد')).toHaveText('۱۰۰');
 await expect(valueAfter('هزینه و بهای تمام‌شده')).toHaveText('۵۰');
 await expect(valueAfter('حقوق مالکانه ثبت‌شده')).toHaveText('۱٬۰۰۰');
 await expect(valueAfter('سود/زیان انباشته حساب‌های بسته‌نشده')).toHaveText('۱۵۰');
 await expect(valueAfter('جمع حقوق مالکانه')).toHaveText('۱٬۱۵۰');
 await expect(report).toContainText('سود و زیان دوره');
 await expect(report).toContainText('وضعیت مالی تا 1405/02/28');
 expect(await page.evaluate(()=>{
  const f=P6Reports.financials('1405/02/01','1405/02/28');
  return {profit:f.profit,equity:f.equity,accumulatedProfit:f.accumulatedProfit,totalEquity:f.totalEquity};
 })).toEqual({profit:50,equity:1000,accumulatedProfit:150,totalEquity:1150});
 // A period with no posted movements still has its brought-forward balance.
 await filter('1405/02/10','1405/02/20');
 await expect(valueAfter('دارایی')).toHaveText('۱٬۱۵۰');
 await expect(valueAfter('درآمد')).toHaveText('۰');
 await expect(valueAfter('هزینه و بهای تمام‌شده')).toHaveText('۰');
 await expect(valueAfter('سود/زیان انباشته حساب‌های بسته‌نشده')).toHaveText('۱۵۰');
 await expect(valueAfter('جمع حقوق مالکانه')).toHaveText('۱٬۱۵۰');
 // The inclusive cutoff before the reversal retains the earlier sale.
 await filter('1405/02/01','1405/02/02');
 await expect(valueAfter('دارایی')).toHaveText('۱٬۲۵۰');
 await expect(valueAfter('درآمد')).toHaveText('۲۰۰');
 await expect(valueAfter('سود/زیان انباشته حساب‌های بسته‌نشده')).toHaveText('۲۵۰');
 await expect(valueAfter('جمع حقوق مالکانه')).toHaveText('۱٬۲۵۰');
 expect(await page.evaluate(()=>({
  unchanged:window.__reportBookBefore===JSON.stringify({vouchers:datastore.journalVouchers,lines:datastore.journalLines,accounts:datastore.accounts}),
  writes:window.__reportWrites
 }))).toEqual({unchanged:true,writes:0});
 expect(errors).toEqual([]);
 if(new URL(BASE).pathname.includes('/_site/')){
  expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')).not.toMatch(/script-src[^;]*'unsafe-inline'/);
 }
});
