const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_LOGIN_PAGES_BASE||'http://127.0.0.1:4173/_site/index.html';

async function syntheticLogin(page,{restoreSession=false,holdSessionCheck=false,authDelayMs=0}={}){
  // Patch transport before core.js calls createClient; initAuthSystem, the CSP
  // handlers, organization hydration and records loading remain the real code.
  await page.addInitScript(({restoreSession,holdSessionCheck,authDelayMs})=>{
    const fixture=window.finoraLoginFixture={passwordCalls:0,profileReads:[],recordReads:0,writes:0,authResolvedAt:null};
    const sessionCheck=holdSessionCheck?new Promise(resolve=>{window.finoraReleaseSessionCheck=resolve;}):Promise.resolve();
    let sdk;
    Object.defineProperty(window,'supabase',{
      configurable:true,
      get(){return sdk;},
      set(value){
        sdk=value;
        const create=value.createClient;
        value.createClient=function(...args){
          const client=create.apply(this,args);
          client.auth.getSession=async()=>{
            await sessionCheck;
            return {data:{session:restoreSession?{user:{id:'fixture-restored'}}:null},error:null};
          };
          client.auth.signInWithPassword=async()=>{
            fixture.passwordCalls++;
            if(authDelayMs)await new Promise(resolve=>setTimeout(resolve,authDelayMs));
            fixture.authResolvedAt=performance.now();
            return {data:{user:{id:'fixture-password'}},error:null};
          };
          client.rpc=async()=>{fixture.writes++;throw new Error('Unexpected fixture write');};
          client.from=table=>{
            const filters={};
            let single=false;
            const query={
              select(){return this;},in(){return this;},order(){return this;},range(){return this;},abortSignal(){return this;},
              eq(key,value){filters[key]=value;return this;},
              single(){single=true;return this;},
              then(resolve){
                const uid=filters.id||filters.user_id||'fixture-password';
                let rows=[];
                if(table==='profiles'){
                  fixture.profileReads.push(uid);
                  rows=[{id:uid,email:'fixture@example.test',full_name:'Synthetic Login',role:'accountant'}];
                }else if(table==='organization_members'){
                  rows=[{id:'fixture-membership',user_id:uid,organization_id:'fixture-org',status:'active',is_owner:true}];
                }else if(table==='organizations'){
                  rows=[{id:'fixture-org',name:'Synthetic Company',status:'active'}];
                }else if(table==='licenses'){
                  rows=[{organization_id:'fixture-org',plan:'lifetime',status:'active',starts_at:'2026-01-01',ends_at:'2099-01-01',modules:['full_suite'],max_companies:5,max_users:5}];
                }else if(table==='records')fixture.recordReads++;
                return Promise.resolve(resolve({data:single?rows[0]:rows,error:null}));
              }
            };
            return query;
          };
          return client;
        };
      }
    });
  },{restoreSession,holdSessionCheck,authDelayMs});
  // Defense in depth: a fixture must never send credentials or read a real tenant.
  await page.route('https://*.supabase.co/**',route=>route.abort('blockedbyclient'));
  await page.route('https://cdn.jsdelivr.net/**',route=>route.abort('blockedbyclient'));
  await page.route('https://cdnjs.cloudflare.com/**',route=>route.abort('blockedbyclient'));
  page.on('dialog',dialog=>dialog.dismiss());
}

async function holdBundle(page,name){
  let release,arrived,requestUrl='';
  const held=new Promise(resolve=>{release=resolve;});
  const requested=new Promise(resolve=>{arrived=resolve;});
  await page.route('**/js/finora-pages-'+name+'.js*',async route=>{
    requestUrl=route.request().url();
    arrived();
    await held;
    await route.continue().catch(()=>{});
  });
  return {release,requested,getUrl:()=>requestUrl};
}


// کلیک زودهنگام روی «ورود با رمز» را مثل کاربر تولیدی می‌فرستد: رویداد واقعی
// کلیک روی دکمه. (locator.click منتظر «قابل‌کلیک شدن» می‌ماند و در بازهٔ
// آماده‌سازی فرم، کلیک را دیر می‌فرستد — یعنی همان چیزی را می‌سنجد که کاربر
// نمی‌بیند.)
async function dispatchLoginClick(page){
  await page.locator('#auth-email').fill('fixture@example.test');
  await page.locator('#auth-password').fill('synthetic-password-only');
  await page.evaluate(()=>document.getElementById('auth-login-button').click());
}

async function submitPassword(page){
  await page.locator('#auth-email').fill('fixture@example.test');
  await page.locator('#auth-password').fill('synthetic-password-only');
  await page.locator('#auth-login-button').click({noWaitAfter:true});
}

test('Pages login does not wait for a separate recovery script download',async({page})=>{
  await syntheticLogin(page);
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  const recoveryRequests=[];
  await page.route('**/js/password-recovery.js*',async route=>{
    recoveryRequests.push(route.request().url());
    await held;
    await route.continue().catch(()=>{});
  });
  try{
    await page.goto(BASE,{waitUntil:'commit'});
    await expect(page.locator('#auth-login-button')).toBeEnabled({timeout:2500});
    expect(await page.evaluate(()=>({
      bound:window.FinoraLoginActionsBound,
      ready:window.FinoraStartupStatus?.authFormReady,
      recovery:typeof window.finoraRequestPasswordRecovery,
      active:window.FinoraPasswordRecovery?.active
    }))).toEqual({bound:true,ready:true,recovery:'function',active:false});
    await submitPassword(page);
    await expect(page.locator('#auth-screen')).toBeHidden({timeout:15000});
    expect(await page.evaluate(()=>({user:currentUser?.id,...window.finoraLoginFixture})))
      .toEqual({user:'fixture-password',passwordCalls:1,profileReads:['fixture-password'],recordReads:1,writes:0});
    expect(recoveryRequests).toEqual([]);
  }finally{release();}
});

test('Pages preload and execute one core URL versioned from its complete auth content',async({page,request})=>{
  await syntheticLogin(page);
  const coreRequests=[];
  page.on('request',req=>{if(new URL(req.url()).pathname.endsWith('/core.js'))coreRequests.push(req.url());});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  const urls=await page.evaluate(()=>({
    preload:document.querySelector('link[rel="preload"][href*="/core.js"]')?.href,
    script:document.querySelector('script[src*="/core.js"]')?.src
  }));
  expect(urls.preload).toBe(urls.script);
  const response=await request.get(urls.script);
  expect(response.ok()).toBe(true);
  const hash=require('node:crypto').createHash('sha256').update(await response.body()).digest('hex').slice(0,16);
  expect(new URL(urls.script).searchParams.get('v')).toBe(hash);
  expect(coreRequests).toEqual([urls.script]);
});

test('Pages static button handlers have a content version for their DOM order',async({page,request})=>{
  await syntheticLogin(page);
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  const url=await page.locator('script[src*="generated-event-handlers.js"]').evaluate(el=>el.src);
  const response=await request.get(url);
  expect(response.ok()).toBe(true);
  const hash=require('node:crypto').createHash('sha256').update(await response.body()).digest('hex').slice(0,16);
  expect(new URL(url).searchParams.get('v')).toBe(hash);
  await submitPassword(page);
  await expect(page.locator('#auth-screen')).toBeHidden();
  expect(await page.evaluate(()=>window.finoraLoginFixture.passwordCalls)).toBe(1);
});

for(const bundle of ['business','accounting']){
  test('early successful Pages login survives a slow '+bundle+' bundle before company-read timeout starts',async({page})=>{
    await syntheticLogin(page);
    await page.clock.install();
    const asset=await holdBundle(page,bundle);
    await page.goto(BASE,{waitUntil:'commit'});
    await asset.requested;
    await expect(page.locator('#auth-login-button')).toBeEnabled();
    expect(await page.evaluate(()=>document.readyState)).not.toBe('loading');
    await submitPassword(page);
    await expect(page.locator('#auth-login-status')).toHaveAttribute('data-state','loading');
    // The credentials have already succeeded. A slow local ERP download must
    // not consume the separate 25-second account/data-read deadline.
    await page.clock.fastForward(26000);
    expect(await page.evaluate(()=>({
      status:document.getElementById('auth-login-status').dataset.state,
      profileReads:window.finoraLoginFixture.profileReads,
      user:currentUser
    }))).toEqual({status:'loading',profileReads:[],user:null});
    await expect(page.locator('#auth-screen')).toBeVisible();
    asset.release();
    await expect(page.locator('#auth-screen')).toBeHidden({timeout:15000});
    expect(await page.evaluate(()=>({
      user:currentUser?.id,
      organization:currentUser?.organizationId,
      license:currentUser?.subscription?.type,
      ...window.finoraLoginFixture
    }))).toEqual({user:'fixture-password',organization:'fixture-org',license:'lifetime',passwordCalls:1,profileReads:['fixture-password'],recordReads:1,writes:0});
  });
}

test('stalled Pages assets expire visibly without late entry and a fresh click recovers after download',async({page})=>{
  await syntheticLogin(page);
  await page.clock.install();
  const asset=await holdBundle(page,'accounting');
  await page.goto(BASE,{waitUntil:'commit'});
  await asset.requested;
  await expect(page.locator('#auth-login-button')).toBeEnabled();
  await submitPassword(page);
  await page.clock.fastForward(36000);
  await expect(page.locator('#auth-login-status')).toHaveAttribute('data-state','error');
  await expect(page.locator('#auth-login-status')).toContainText('BOOT_APP_ASSETS');
  expect(await page.evaluate(()=>({user:currentUser,profileReads:window.finoraLoginFixture.profileReads})))
    .toEqual({user:null,profileReads:[]});
  asset.release();
  await expect.poll(()=>page.evaluate(()=>window.FinoraStartupStatus?.extensionsReady),{timeout:15000}).toBe(true);
  await expect(page.locator('#auth-screen')).toBeVisible();
  await expect(page.locator('#auth-login-status')).toHaveAttribute('data-state','error');
  expect(await page.evaluate(()=>window.finoraLoginFixture.profileReads)).toEqual([]);
  await submitPassword(page);
  await expect(page.locator('#auth-screen')).toBeHidden({timeout:15000});
  expect(await page.evaluate(()=>({user:currentUser?.id,...window.finoraLoginFixture})))
    .toEqual({user:'fixture-password',passwordCalls:2,profileReads:['fixture-password'],recordReads:1,writes:0});
});

test('a password attempt during a pending restore is never blocked, and only one identity wins',async({page})=>{
  await syntheticLogin(page,{restoreSession:true});
  const asset=await holdBundle(page,'accounting');
  await page.goto(BASE,{waitUntil:'commit'});
  await asset.requested;
  await expect(page.locator('#auth-login-button')).toBeEnabled();
  // قرارداد تازه (حادثهٔ ورود): کلیک کاربر هرگز پشت «بازیابی نشست» قفل نمی‌شود.
  await dispatchLoginClick(page);
  await asset.release();
  await expect(page.locator('#auth-screen')).toBeHidden({timeout:15000});
  const after=await page.evaluate(()=>({user:currentUser?.id||null,pw:window.finoraLoginFixture.passwordCalls,
    profiles:window.finoraLoginFixture.profileReads.length}));
  // دقیقاً یک هویت: یا تلاش کاربر، یا استقرار خودکار — نه هر دو.
  expect(['fixture-password','fixture-restored']).toContain(after.user);
  expect(after.profiles).toBe(1);
  console.log('RESTORE_RACE',JSON.stringify(after));
});

test('early password click waits for the pending initial session check then continues once without another click',async({page})=>{
  await syntheticLogin(page,{restoreSession:true,holdSessionCheck:true});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await expect(page.locator('#auth-login-button')).toBeEnabled();
  await dispatchLoginClick(page);
  expect(await page.evaluate(()=>window.finoraLoginFixture.passwordCalls)).toBe(0);
  // کلیک صف شد و هیچ درخواست رمزی پیش از پایان بررسی نشست نرفت.
  expect(await page.evaluate(()=>window.finoraLoginFixture.passwordCalls)).toBe(0);
  expect(await page.evaluate(()=>({user:currentUser,profileReads:window.finoraLoginFixture.profileReads})))
    .toEqual({user:null,profileReads:[]});
  await page.evaluate(()=>window.finoraReleaseSessionCheck());
  await expect(page.locator('#auth-screen')).toBeHidden({timeout:15000});
  expect(await page.evaluate(()=>({user:currentUser?.id,...window.finoraLoginFixture})))
    .toEqual({user:'fixture-password',passwordCalls:1,profileReads:['fixture-password'],recordReads:1,writes:0});
});

test('Pages keeps DOMContentLoaded free and preloads the extension bundle while ordered workspace assets are pending',async({page})=>{
  await syntheticLogin(page);
  const requested=[];
  page.on('request',request=>{
    if(new URL(request.url()).pathname.endsWith('/finora-extension-bundle.js'))requested.push(request.url());
  });
  await page.route('**/js/finora-extension-bundle.js*',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:await response.text()+';window.finoraFixtureBundleExecutions=(window.finoraFixtureBundleExecutions||0)+1;'});
  });
  const asset=await holdBundle(page,'accounting');
  try{
    await page.goto(BASE,{waitUntil:'commit'});
    await asset.requested;
    await expect(page.locator('#auth-login-button')).toBeEnabled();
    await page.waitForLoadState('domcontentloaded');
    expect(await page.evaluate(()=>document.readyState)).not.toBe('loading');
    expect(await page.evaluate(()=>window.FinoraStartupStatus?.pendingAsset)).toBe('finora-pages-accounting.js');
    await expect.poll(()=>requested.length,{timeout:5000}).toBe(1);
    expect(await page.evaluate(()=>({
      executions:window.finoraFixtureBundleExecutions||0,
      scripts:document.querySelectorAll('script[src*="finora-extension-bundle.js"]').length,
      extensionsReady:window.FinoraStartupStatus?.extensionsReady
    }))).toEqual({executions:0,scripts:0,extensionsReady:false});
    asset.release();
    await expect.poll(()=>page.evaluate(()=>window.FinoraStartupStatus?.extensionsReady),{timeout:20000}).toBe(true);
    expect(await page.evaluate(()=>({
      executions:window.finoraFixtureBundleExecutions,
      failures:window.FinoraStartupStatus.failedExtensionCount,
      scripts:document.querySelectorAll('script[src*="finora-extension-bundle.js"]').length
    }))).toEqual({executions:1,failures:0,scripts:1});
    expect(requested).toHaveLength(1);
  }finally{asset.release();}
});

test('deferred Pages initializers run after the full asset chain without dependency errors',async({page})=>{
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await syntheticLogin(page);
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.FinoraStartupStatus?.appAssetsReady===true&&
    window.FinoraStartupStatus?.extensionsReady===true,{timeout:30000});
  const result=await page.evaluate(()=>({
    invoiceRows:document.querySelectorAll('#invoice-items-table-body tr').length,
    accountingView:!!document.getElementById('view-accounting-foundation'),
    journalView:!!document.getElementById('view-journal'),
    paymentsView:!!document.getElementById('view-payments'),
    purchasesView:!!document.getElementById('view-purchases'),
    helper:typeof window.finoraWhenAppAssetsReady
  }));
  expect(errors).toEqual([]);
  expect(result).toEqual({
    invoiceRows:1,
    accountingView:true,
    journalView:true,
    paymentsView:true,
    purchasesView:true,
    helper:'function'
  });
});


test('cold-cache 400ms RTT asset readiness and per-asset timing do not regress versus main',async({browser})=>{
  test.setTimeout(180000);
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const child=require('node:child_process'),http=require('node:http');
  const repoRoot=process.cwd();
  const baselineDir=path.join(os.tmpdir(),'finora-main-baseline-'+process.pid);
  let worktreeAdded=false,server=null;
  try{
    fs.rmSync(baselineDir,{recursive:true,force:true});
    child.execFileSync('git',['fetch','--no-tags','--depth=1','origin','+refs/heads/main:refs/remotes/origin/main'],{cwd:repoRoot,stdio:'pipe'});
    const baselineSha=child.execFileSync('git',['rev-parse','refs/remotes/origin/main'],{cwd:repoRoot,encoding:'utf8'}).trim();
    child.execFileSync('git',['worktree','add','--detach',baselineDir,'refs/remotes/origin/main'],{cwd:repoRoot,stdio:'pipe'});
    worktreeAdded=true;
    child.execFileSync(process.execPath,['scripts/build-pages.mjs'],{cwd:baselineDir,stdio:'pipe'});
    const roots={main:path.join(baselineDir,'_site'),candidate:path.join(repoRoot,'_site')};
    for(const label of Object.keys(roots)){
      if(!fs.existsSync(path.join(roots[label],'index.html')))throw new Error('Missing built Pages index for '+label);
    }
    server=http.createServer((req,res)=>{
      const parsed=new URL(req.url,'http://127.0.0.1');
      const parts=parsed.pathname.split('/').filter(Boolean);
      const label=parts.shift(),root=roots[label];
      if(!root){res.writeHead(404);res.end('not found');return;}
      const relative=parts.join('/')||'index.html';
      const target=path.resolve(root,relative);
      if(!target.startsWith(path.resolve(root)+path.sep)){res.writeHead(403);res.end('forbidden');return;}
      fs.readFile(target,(error,data)=>{
        if(error){res.writeHead(404);res.end('not found');return;}
        const ext=path.extname(target);
        const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
        res.writeHead(200,{'content-type':types[ext]||'application/octet-stream','cache-control':'no-store'});
        res.end(data);
      });
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const baseUrl='http://127.0.0.1:'+server.address().port;
    const measure=async(label)=>{
      const context=await browser.newContext(),page=await context.newPage();
      page.setDefaultTimeout(45000);
      page.setDefaultNavigationTimeout(60000);
      await syntheticLogin(page);
      await page.addInitScript(()=>{
        window.__finoraPerf={started:performance.now(),formReadyAt:null};
        const mark=()=>{
          const button=document.getElementById('auth-login-button');
          if(button&&!button.disabled&&window.__finoraPerf.formReadyAt===null)window.__finoraPerf.formReadyAt=performance.now();
        };
        new MutationObserver(mark).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled']});
        document.addEventListener('DOMContentLoaded',mark,{once:true});
      });
      await page.route('**/*',async route=>{
        if(new URL(route.request().url()).hostname!=='127.0.0.1')await route.abort('blockedbyclient');
        else await route.continue();
      });
      const errors=[],assetTimings=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.on('requestfinished',request=>{
        const pathname=new URL(request.url()).pathname;
        if(pathname.includes('/js/finora-pages-')||pathname.endsWith('/js/finora-extension-bundle.js')||pathname.endsWith('/js/generated-dynamic-handlers.js')){
          const timing=request.timing();
          assetTimings.push({asset:path.basename(pathname),durationMs:Math.round(timing.responseEnd-timing.requestStart)});
        }
      });
      const cdp=await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
      await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:400,downloadThroughput:64*1024,uploadThroughput:64*1024,connectionType:'cellular3g'});
      try{
        await page.goto(baseUrl+'/'+label+'/index.html',{waitUntil:'domcontentloaded',timeout:60000});
        await expect(page.locator('#auth-login-button')).toBeEnabled({timeout:15000});
        await page.waitForFunction(()=>window.FinoraStartupStatus?.extensionsReady===true&&
          (typeof window.FinoraStartupStatus.appAssetsReady!=='boolean'||window.FinoraStartupStatus.appAssetsReady===true),null,{timeout:45000});
        const timing=await page.evaluate(()=>({
          formReadyMs:window.__finoraPerf.formReadyAt===null?null:Math.round(window.__finoraPerf.formReadyAt-window.__finoraPerf.started),
          assetReadyMs:Math.round(performance.now()-window.__finoraPerf.started),
          status:{
            appAssetsReady:window.FinoraStartupStatus?.appAssetsReady??null,
            extensionsReady:window.FinoraStartupStatus?.extensionsReady,
            failedExtensionCount:window.FinoraStartupStatus?.failedExtensionCount??null,
            assetRetryCount:window.FinoraStartupStatus?.assetRetryCount??0
          }
        }));
        expect(errors,'no runtime pageerror on '+label).toEqual([]);
        expect(timing.formReadyMs,'login form readiness must be observable on '+label).not.toBeNull();
        expect(timing.status.failedExtensionCount??0).toBe(0);
        expect(assetTimings.length,'all five production assets must be measured on '+label).toBe(5);
        return {...timing,assetTimings};
      }finally{
        await cdp.detach().catch(()=>{});
        await context.close();
      }
    };
    const mainSamples=[],candidateSamples=[];
    for(let i=0;i<2;i++){
      mainSamples.push(await measure('main'));
      candidateSamples.push(await measure('candidate'));
    }
    const median=values=>{
      const sorted=values.slice().sort((a,b)=>a-b);
      return sorted.length%2?sorted[Math.floor(sorted.length/2)]:(sorted[0]+sorted[1])/2;
    };
    const main={formReadyMs:median(mainSamples.map(x=>x.formReadyMs)),assetReadyMs:median(mainSamples.map(x=>x.assetReadyMs))};
    const candidate={formReadyMs:median(candidateSamples.map(x=>x.formReadyMs)),assetReadyMs:median(candidateSamples.map(x=>x.assetReadyMs))};
    console.log('PAGES_COLD_CACHE_MAIN_VS_CANDIDATE',JSON.stringify({baselineSha,main,candidate,mainSamples,candidateSamples}));
    expect(candidate.formReadyMs,'deferred workspace loading must not delay the login form versus main').toBeLessThanOrEqual(main.formReadyMs+1000);
    expect(candidate.assetReadyMs,'total workspace readiness must stay within 1.5s of main').toBeLessThanOrEqual(main.assetReadyMs+1500);
  }finally{
    if(server)await new Promise(resolve=>server.close(resolve));
    if(worktreeAdded){
      try{child.execFileSync('git',['worktree','remove','--force',baselineDir],{cwd:repoRoot,stdio:'ignore'});}catch(_){}
    }
    fs.rmSync(baselineDir,{recursive:true,force:true});
    try{child.execFileSync('git',['worktree','prune'],{cwd:repoRoot,stdio:'ignore'});}catch(_){}
  }
});

test('cold slow-3G login reports the exact stalled Pages asset before the outer timeout',async({page})=>{
  await syntheticLogin(page,{authDelayMs:1200});
  await page.addInitScript(()=>{window.__FINORA_LOGIN_DEADLINES={enterApp:7000,appAssets:2500};});
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
  await cdp.send('Network.emulateNetworkConditions',{
    offline:false,latency:400,downloadThroughput:64*1024,uploadThroughput:64*1024,connectionType:'cellular3g'
  });
  const asset=await holdBundle(page,'accounting');
  try{
    await page.goto(BASE,{waitUntil:'domcontentloaded'});
    await asset.requested;
    console.log('CONTROLLED_STALLED_REQUEST',asset.getUrl());
    await expect(page.locator('#auth-login-button')).toBeEnabled();
    await submitPassword(page);
    await expect(page.locator('#auth-login-status')).toContainText('BOOT_APP_ASSETS_TIMEOUT',{timeout:6000});
    const result=await page.evaluate(()=>({
      status:document.getElementById('auth-login-status')?.textContent||'',
      report:window.finoraLoginAttempts.report(),
      reads:window.finoraLoginFixture.profileReads,
      entered:window.finoraLoginAttempts.history().at(-1)?.entered||null,
      pendingAsset:window.FinoraStartupStatus?.pendingAsset
    }));
    expect(result.status).toContain('BOOT_APP_ASSETS_TIMEOUT');
    expect(result.report).toContain('finora-pages-accounting.js');
    expect(result.report).toContain('APP_ASSETS');
    expect(result.entered?.code).toBe('BOOT_APP_ASSETS_TIMEOUT');
    expect(result.entered?.pendingAsset).toBe('finora-pages-accounting.js');
    expect(result.reads).toHaveLength(0);
  }finally{
    asset.release();
    await cdp.detach().catch(()=>{});
  }
});

test('late first Pages response and retry both arrive, but each asset executes exactly once without pageerror',async({page})=>{
  test.setTimeout(60000);
  await syntheticLogin(page,{authDelayMs:1200});
  const pageErrors=[],businessRequests=[],businessResponses=[],responseOrder=[];
  let businessAttempts=0;
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('request',request=>{
    if(new URL(request.url()).pathname.endsWith('/finora-pages-business.js'))businessRequests.push(request.url());
  });
  page.on('response',response=>{
    if(new URL(response.url()).pathname.endsWith('/finora-pages-business.js'))businessResponses.push(response.status());
  });
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
  await cdp.send('Network.emulateNetworkConditions',{
    offline:false,latency:400,downloadThroughput:64*1024,uploadThroughput:64*1024,connectionType:'cellular3g'
  });
  const instrument=(name,body)=>'window.__finoraAssetExecutionCounts=window.__finoraAssetExecutionCounts||{};'+
    'window.__finoraAssetExecutionOrder=window.__finoraAssetExecutionOrder||[];'+
    'window.__finoraAssetExecutionCounts['+JSON.stringify(name)+']=(window.__finoraAssetExecutionCounts['+JSON.stringify(name)+']||0)+1;'+
    'window.__finoraAssetExecutionOrder.push('+JSON.stringify(name)+');'+body;
  const fulfillInstrumented=async(route,name)=>{
    const response=await route.fetch();
    await route.fulfill({response,body:instrument(name,await response.text())});
  };
  await page.route('**/js/finora-pages-*.js*',async route=>{
    const name=new URL(route.request().url()).pathname.split('/').pop();
    await fulfillInstrumented(route,name);
  });
  await page.route('**/js/finora-pages-business.js*',async route=>{
    businessAttempts++;
    const response=await route.fetch();
    const body=await response.text();
    if(businessAttempts===1)await new Promise(resolve=>setTimeout(resolve,7600));
    await route.fulfill({response,body:instrument('finora-pages-business.js',body)});
    responseOrder.push(businessAttempts===1?'late-first':'retry');
  });
  await page.route('**/js/generated-dynamic-handlers.js*',route=>fulfillInstrumented(route,'generated-dynamic-handlers.js'));
  await page.route('**/js/finora-extension-bundle.js*',route=>fulfillInstrumented(route,'finora-extension-bundle.js'));
  try{
    await page.goto(BASE,{waitUntil:'domcontentloaded',timeout:45000});
    await expect(page.locator('#auth-login-button')).toBeEnabled({timeout:15000});
    await submitPassword(page);
    await page.waitForFunction(()=>window.FinoraStartupStatus?.appAssetsReady===true&&
      window.FinoraStartupStatus?.extensionsReady===true,null,{timeout:45000});
    const assetReadyMs=await page.evaluate(()=>performance.now()-window.finoraLoginFixture.authResolvedAt);
    expect(assetReadyMs,'required Pages assets must finish within the product asset deadline').toBeLessThan(35000);
    await expect(page.locator('#auth-screen')).toBeHidden({timeout:15000});
    await expect.poll(()=>responseOrder.length,{timeout:10000}).toBe(2);
    await page.waitForTimeout(100);
    const result=await page.evaluate(()=>({
      appAssetsReady:window.FinoraStartupStatus.appAssetsReady,
      extensionsReady:window.FinoraStartupStatus.extensionsReady,
      failedExtensionCount:window.FinoraStartupStatus.failedExtensionCount,
      assetRetryCount:window.FinoraStartupStatus.assetRetryCount,
      executions:window.__finoraAssetExecutionCounts,
      executionOrder:window.__finoraAssetExecutionOrder,
      loginFixture:window.finoraLoginFixture
    }));
    expect(businessAttempts).toBe(2);
    expect(businessRequests.map(url=>new URL(url).searchParams.get('finora_retry'))).toEqual([null,'2']);
    expect(businessResponses).toHaveLength(2);
    expect(responseOrder).toEqual(['retry','late-first']);
    expect(result.appAssetsReady).toBe(true);
    expect(result.extensionsReady).toBe(true);
    expect(result.failedExtensionCount).toBe(0);
    expect(result.assetRetryCount).toBeGreaterThanOrEqual(1);
    expect(result.executions).toEqual({
      'finora-pages-foundation.js':1,
      'finora-pages-business.js':1,
      'finora-pages-accounting.js':1,
      'generated-dynamic-handlers.js':1,
      'finora-extension-bundle.js':1
    });
    expect(result.executionOrder).toEqual([
      'finora-pages-foundation.js','finora-pages-business.js','finora-pages-accounting.js',
      'generated-dynamic-handlers.js','finora-extension-bundle.js'
    ]);
    expect(result.loginFixture).toMatchObject({passwordCalls:1,profileReads:['fixture-password'],recordReads:1,writes:0});
    expect(pageErrors).toEqual([]);
  }finally{
    await cdp.detach().catch(()=>{});
  }
});

test('early successful credentials cannot open the workspace when a required Pages bundle fails',async({page})=>{
  await syntheticLogin(page);
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  await page.route('**/js/finora-pages-accounting.js*',async route=>{await held;await route.abort('failed');});
  await page.goto(BASE,{waitUntil:'commit'});
  await expect(page.locator('#auth-login-button')).toBeEnabled();
  await submitPassword(page);
  release();
  await expect(page.locator('#auth-login-status')).toContainText('BOOT_APP_ASSETS_FAILED',{timeout:15000});
  await expect(page.locator('#auth-screen')).toBeVisible();
  expect(await page.evaluate(()=>({user:currentUser,writes:window.finoraLoginFixture.writes}))).toEqual({user:null,writes:0});
});

test('Pages login survives an unavailable standalone SDK asset',async({page})=>{
 await syntheticLogin(page);
 await page.route('**/vendor/supabase.js*',r=>r.abort('failed'));
 await page.goto(BASE,{waitUntil:'domcontentloaded'});
 await expect(page.locator('#auth-login-button')).toBeEnabled({timeout:2500});
 await expect(page.locator('#auth-reload-page')).toBeHidden();
 await submitPassword(page);
 await expect(page.locator('#auth-screen')).toBeHidden({timeout:15000});
 expect(await page.evaluate(()=>window.finoraLoginFixture.passwordCalls)).toBe(1);
});
for(const asset of ['core','generated-event-handlers'])test('Pages '+asset+' failure leaves independent diagnostics and a truthful recovery action',async({page})=>{
 await syntheticLogin(page);
 await page.route('**/js/'+asset+'.js*',r=>r.abort('failed'));
 await page.goto(BASE,{waitUntil:'domcontentloaded'});
 await expect(page.locator('#auth-login-status')).toHaveAttribute('data-state','error',{timeout:8000});
 await expect(page.locator('#auth-login-status')).toContainText(/LOGIN_.*(?:FAILED|TIMEOUT)/);
 await expect(page.locator('#auth-login-button')).toBeDisabled();
 await expect(page.locator('#auth-connectivity-check')).toBeEnabled();
 await expect(page.locator('#auth-reload-page')).toBeVisible();
 await page.locator('#auth-connectivity-check').click();
 await expect(page.locator('#auth-connectivity-result')).toHaveAttribute('data-status',asset==='core'?'site-error':'auth-unreachable',{timeout:15000});
 expect(await page.evaluate(()=>window.finoraLoginFixture.passwordCalls)).toBe(0);
 await page.unroute('**/js/'+asset+'.js*');
 await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.locator('#auth-reload-page').click()]);
 await expect(page.locator('#auth-login-button')).toBeEnabled();
 await expect(page.locator('#auth-reload-page')).toBeHidden();
 await expect(page.locator('#auth-login-status')).toHaveAttribute('data-state','ready');
});

test('delayed Auth bundle gives bounded feedback and recovers without losing typed input',async({page})=>{
 await syntheticLogin(page);
 let release;const held=new Promise(resolve=>{release=resolve});
 await page.route('**/js/core.js*',async route=>{await held;await route.continue().catch(()=>{})});
 try{
  await page.goto(BASE,{waitUntil:'commit'});
  await page.locator('#auth-email').fill('fixture@example.test');
  await page.locator('#auth-password').fill('synthetic-password-only');
  await expect(page.locator('#auth-login-status')).toContainText('LOGIN_BOOTSTRAP_TIMEOUT',{timeout:9000});
  await expect(page.locator('#auth-connectivity-check')).toBeEnabled();
  await expect(page.locator('#auth-login-button')).toBeDisabled();
  release();
  await expect(page.locator('#auth-login-button')).toBeEnabled();
  await expect(page.locator('#auth-reload-page')).toBeHidden();
  await expect(page.locator('#auth-email')).toHaveValue('fixture@example.test');
  await expect(page.locator('#auth-password')).toHaveValue('synthetic-password-only');
  await page.locator('#auth-login-button').click();
  await expect(page.locator('#auth-screen')).toBeHidden({timeout:15000});
  expect(await page.evaluate(()=>window.finoraLoginFixture.passwordCalls)).toBe(1);
 }finally{release()}
});

for(const viewport of [{width:390,height:844},{width:1440,height:900},{width:1280,height:720}]){
 test('healthy login hides recovery action at '+viewport.width+'x'+viewport.height,async({page})=>{
  await page.setViewportSize(viewport);
  await syntheticLogin(page);
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await expect(page.locator('#auth-login-button')).toBeEnabled();
  await expect(page.locator('#auth-reload-page')).toBeHidden();
 });
}

test('bootstrap reload preserves recovery callback until recovery code can consume it',async({page})=>{
 await syntheticLogin(page);
 await page.addInitScript(()=>{window.finoraInitialCallback={hash:location.hash,search:location.search};});
 await page.route('**/js/core.js*',r=>r.abort('failed'));
 const url=new URL(BASE);
 url.search='?finora_recovery=1';
 url.hash='type=recovery&access_token=SYNTHETIC_ONLY&refresh_token=SYNTHETIC_ONLY';
 await page.goto(url.href,{waitUntil:'domcontentloaded'});
 await expect(page.locator('#auth-reload-page')).toBeVisible();
 await page.unroute('**/js/core.js*');
 await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.locator('#auth-reload-page').click()]);
 expect(await page.evaluate(()=>window.finoraInitialCallback)).toEqual({hash:url.hash,search:url.search});
 // The independently loaded recovery sanitizer still removes credentials.
 expect(new URL(page.url()).hash).toBe('');
 expect(await page.evaluate(()=>window.finoraLoginFixture.passwordCalls)).toBe(0);
});

test('diagnostics use the versioned core preload while button handlers are pending',async({page})=>{
 await syntheticLogin(page);
 let release;const held=new Promise(resolve=>{release=resolve;});
 await page.route('**/js/generated-event-handlers.js*',async route=>{await held;await route.continue().catch(()=>{});});
 const probes=[];
 page.on('request',req=>{const u=new URL(req.url());if(u.pathname.endsWith('/core.js')&&u.searchParams.has('finora_diag'))probes.push(u);});
 try{
  await page.goto(BASE,{waitUntil:'commit'});
  await expect(page.locator('#auth-connectivity-check')).toBeEnabled();
  expect(await page.locator('script[src*="js/core.js"]').count()).toBe(0);
  const preload=new URL(await page.locator('link[rel="preload"][href*="js/core.js"]').getAttribute('href'),BASE);
  await page.locator('#auth-connectivity-check').click();
  await expect(page.locator('#auth-connectivity-result')).toHaveAttribute('data-status','auth-unreachable');
  expect(probes).toHaveLength(1);
  expect(probes[0].searchParams.get('v')).toBe(preload.searchParams.get('v'));
  expect(preload.searchParams.get('v')).toMatch(/^[a-f0-9]{16}$/);
 }finally{release();}
});

test('retry stays off the login form until a failure, and works while the parser still waits',async({page})=>{
  await syntheticLogin(page);
  const asset=await holdBundle(page,'business');
  try{
    await page.goto(BASE,{waitUntil:'commit'});
    await asset.requested;
    const retry=page.locator('#auth-retry-login');
    await expect(retry).toBeHidden({timeout:1500});
    await page.waitForFunction(()=>window.FinoraStartupStatus?.authSessionChecked);
    await page.evaluate(()=>{
      const signIn=sb.auth.signInWithPassword.bind(sb.auth);
      sb.auth.signInWithPassword=(...args)=>{
        sb.auth.signInWithPassword=signIn;
        return Promise.resolve({error:{status:400,code:'invalid_credentials'}});
      };
    });
    await submitPassword(page);
    await expect(retry).toBeVisible();
    await retry.click();
    await expect.poll(()=>page.evaluate(()=>window.finoraLoginFixture.passwordCalls)).toBe(1);
    asset.release();
    await expect(page.locator('#auth-screen')).toBeHidden();
  }finally{asset.release();}
});

test('a stalled optional CDN cannot hold the public page load event',async({page})=>{
  await syntheticLogin(page);
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  const requests=[];
  await page.route(/https:\/\/(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)\//,async route=>{
    requests.push(route.request().url());
    await held;
    await route.abort().catch(()=>{});
  });
  try{
    await page.goto(BASE,{waitUntil:'load',timeout:5000});
    expect(requests).toEqual([]);
    await submitPassword(page);
    await expect(page.locator('#auth-screen')).toBeHidden();
    await expect.poll(()=>requests.some(url=>url.includes('xlsx.full.min.js'))).toBe(true);
    await expect.poll(()=>requests.some(url=>url.includes('Vazirmatn-FD-font-face.css'))).toBe(true);
  }finally{release();}
});
