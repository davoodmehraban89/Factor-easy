const {test,expect}=require('@playwright/test');
const path=require('node:path');
async function boot(page,owner=true){
 await page.setContent('<input id="af-grace-date-FY1" type="date" value="2026-12-31"><input id="af-grace-reason-FY1" value="تطبیق مستند پایان سال"><div id="af-grace-history-FY1"></div>');
 await page.addScriptTag({content:`
  var currentUser={id:'OWNER',organizationId:'ORG-1',isOrganizationOwner:${owner}};
  var datastore={companies:[{id:'COMP-1',ownerUserId:'OWNER'}],settings:[{ownerUserId:'OWNER',default_company_id:'COMP-1'}],fiscalYears:[{id:'FY1',ownerUserId:'OWNER',companyId:'COMP-1'}]};
  window.rpcCalls=[];window.alertMessages=[];
  function getMySettings(){return datastore.settings[0]}
  function getMyCompanies(){return datastore.companies}
  function requireWrite(){return true}
  function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
  window.alert=(m)=>window.alertMessages.push(String(m));
  window.confirm=()=>true;
  var sb={rpc:async(name,args)=>{window.rpcCalls.push({name,args});if(name==='finora_list_voucher_grace')return {data:[{deadline:'2026-12-31',reason:'تطبیق مستند پایان سال',decided_by:'OWNER',decided_at:'2026-12-18T12:00:00Z'}],error:null};return {data:null,error:null}}};
 `});
 await page.addScriptTag({path:path.resolve('js/accounting-foundation.js')});
}
test('fiscal grace decisions are owner-only, reasoned, scoped and auditable',async({page})=>{
 await boot(page,true);
 await page.evaluate(()=>afSaveFiscalGrace('FY1'));
 const calls=await page.evaluate(()=>window.rpcCalls);
 expect(calls[0].name).toBe('finora_set_voucher_grace');
 expect(calls[0].args).toEqual({p_org:'ORG-1',p_company:'COMP-1',p_year:'FY1',p_until:'2026-12-31',p_reason:'تطبیق مستند پایان سال'});
 expect(calls[1].name).toBe('finora_list_voucher_grace');
 await expect(page.locator('#af-grace-history-FY1')).toContainText('تطبیق مستند پایان سال');
 await expect(page.locator('#af-grace-history-FY1')).toContainText('OWNER');
});
test('non-owner cannot invoke fiscal grace write or history RPCs from the UI',async({page})=>{
 await boot(page,false);
 await page.evaluate(()=>afSaveFiscalGrace('FY1'));
 await page.evaluate(()=>afLoadFiscalGraceHistory('FY1'));
 expect(await page.evaluate(()=>window.rpcCalls.length)).toBe(0);
 await expect(page.locator('#af-grace-history-FY1')).toContainText('فقط برای مالک سازمان');
});
