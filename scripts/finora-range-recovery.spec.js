const {test,expect}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const vm=require('node:vm');
const {execFileSync}=require('node:child_process');

const CHUNK=32768;
let server;
let origin;
let site;
const requests=[];
let activeRanges=0;
let maxActiveRanges=0;
let omitEtagFromRangesAtOrAfter=null;
let stallSmallLoginScript=false;
let chunksEnabled=false;
let denyStartupRanges=false;
let corruptChunkPath=null;
let shortChunkOncePath=null;
let shortChunkServed=0;

function mime(file){
  const ext=path.extname(file).toLowerCase();
  return ({
    '.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8',
    '.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml',
    '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
    '.ico':'image/x-icon','.woff2':'font/woff2','.ttf':'font/ttf','.webmanifest':'application/manifest+json'
  })[ext]||'application/octet-stream';
}

test.beforeAll(async()=>{
  execFileSync(process.execPath,['scripts/build-pages.mjs'],{stdio:'inherit'});
  site=path.resolve(process.cwd(),'_site');
  server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const pathname=decodeURIComponent(url.pathname);
    if(pathname.startsWith('/finora-chunks/')&&!chunksEnabled){res.writeHead(404);res.end();return;}
    const relative=pathname==='/'?'index.html':pathname.slice(1);
    const file=path.resolve(site,relative);
    if(file!==site&&!file.startsWith(site+path.sep)){res.writeHead(403);res.end();return;}
    if(!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
    const stat=fs.statSync(file);
    const etag='"'+stat.size.toString(16)+'-'+Math.trunc(stat.mtimeMs).toString(16)+'"';
    const common={'Content-Type':mime(file),'Accept-Ranges':'bytes','ETag':etag,'Cache-Control':'no-store'};
    const range=req.headers.range;
    const record={path:pathname,range:range||null,size:stat.size,truncated:false};
    requests.push(record);
    if(range && denyStartupRanges && (pathname==='/' || pathname==='/index.html' || /^\/js\/.*\.js$/.test(pathname))){
      res.writeHead(503,{'Cache-Control':'no-store'});res.end();return;
    }
    if(pathname===shortChunkOncePath&&shortChunkServed===0){
      shortChunkServed++;
      const bytes=fs.readFileSync(file).subarray(0,stat.size-1);
      res.writeHead(200,{...common,'Content-Length':bytes.length});
      res.end(bytes);return;
    }
    if(pathname===corruptChunkPath){
      const bytes=fs.readFileSync(file);
      bytes[0]^=255;
      res.writeHead(200,{...common,'Content-Length':bytes.length});
      res.end(bytes);return;
    }
    if(range){
      const values=range.replace('bytes=','').split('-').map(Number);
      const start=values[0];
      const end=Math.min(values[1],stat.size-1);
      if(!Number.isFinite(start)||!Number.isFinite(end)||start>=stat.size||end<start){res.writeHead(416,{'Content-Range':'bytes */'+stat.size});res.end();return;}
      const length=end-start+1;
      const rangeHeaders={...common};
      if(omitEtagFromRangesAtOrAfter!==null&&start>=omitEtagFromRangesAtOrAfter)delete rangeHeaders.ETag;
      activeRanges++;
      maxActiveRanges=Math.max(maxActiveRanges,activeRanges);
      let released=false;
      const release=()=>{if(!released){released=true;activeRanges=Math.max(0,activeRanges-1);}};
      res.once('finish',release);
      res.once('close',release);
      res.writeHead(206,{...rangeHeaders,'Content-Range':'bytes '+start+'-'+end+'/'+stat.size,'Content-Length':length});
      fs.createReadStream(file,{start,end}).pipe(res);
      return;
    }
    res.writeHead(200,{...common,'Content-Length':stat.size});
    if(stat.size>CHUNK||(stallSmallLoginScript&&pathname==='/js/login-connectivity.js')){
      record.truncated=true;
      fs.createReadStream(file,{start:0,end:Math.min(CHUNK-1,stat.size-2,stallSmallLoginScript&&pathname==='/js/login-connectivity.js'?511:CHUNK-1)}).pipe(res,{end:false});
      return;
    }
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
});

test.afterAll(async()=>{
  if(server){
    if(server.closeAllConnections)server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});

test.use({serviceWorkers:'allow'});

test('production hostname gate registers recovery without the test force flag',async()=>{
  const source=fs.readFileSync(path.join(site,'js','finora-range-bootstrap.js'),'utf8');
  async function run(host){
    const calls=[];
    const location={hostname:host,origin:'https://'+host,reload(){calls.push('reload');}};
    const scriptUrl=new URL('/finora-range-sw.js?v=0123456789ab&sw=abcdef012345',location.origin).href;
    const serviceWorker={
      controller:null,
      register:async url=>{
        calls.push(url);
        serviceWorker.controller={scriptURL:url};
        return {};
      },
      ready:Promise.resolve({}),
      addEventListener(){},
      removeEventListener(){}
    };
    const window={};
    const document={
      querySelector:()=>({content:'0123456789ab'}),
      currentScript:{src:new URL('/js/finora-range-bootstrap.js?v=0123456789ab&sw=abcdef012345',location.origin).href}
    };
    vm.runInNewContext(source,{
      window,location,navigator:{serviceWorker},document,URL,
      setTimeout,clearTimeout,console:{error(){}}
    });
    await new Promise(resolve=>setImmediate(resolve));
    return {calls,scriptUrl};
  }

  for(const host of ['factoreasy.ir','www.factoreasy.ir']){
    const result=await run(host);
    expect(result.calls).toEqual([result.scriptUrl,'reload']);
  }
  for(const host of ['factoryeasy.ir','evilfactoreasy.ir','factoreasy.ir.evil.test']){
    const result=await run(host);
    expect(result.calls).toEqual([]);
  }
});

test('root bootstrap falls back to isolated recovery when worker registration or readiness hangs',async()=>{
  const source=fs.readFileSync(path.join(site,'js','finora-range-bootstrap.js'),'utf8');
  async function run(registrationHangs){
    const calls=[];
    const location={
      hostname:'factoreasy.ir',origin:'https://factoreasy.ir',pathname:'/',search:'',hash:'',
      reload(){calls.push('reload');},
      replace(url){calls.push('replace:'+url);}
    };
    const workerUrl=new URL('/finora-range-sw.js?v=0123456789ab&sw=abcdef012345',location.origin).href;
    const serviceWorker={
      controller:null,
      register:url=>{
        calls.push('register:'+url);
        return registrationHangs?new Promise(()=>{}):Promise.resolve({});
      },
      ready:registrationHangs?Promise.resolve({}):new Promise(()=>{}),
      addEventListener(){},
      removeEventListener(){}
    };
    const document={
      querySelector:()=>({content:'0123456789ab'}),
      currentScript:{src:new URL('/js/finora-range-bootstrap.js?v=0123456789ab&sw=abcdef012345',location.origin).href}
    };
    vm.runInNewContext(source,{
      window:{},location,navigator:{serviceWorker},document,URL,Date,
      setTimeout:callback=>setTimeout(callback,1),clearTimeout,
      console:{error(){}}
    });
    await new Promise(resolve=>setTimeout(resolve,15));
    return {calls,workerUrl};
  }

  for(const registrationHangs of [true,false]){
    const result=await run(registrationHangs);
    expect(result.calls).toContain('register:'+result.workerUrl);
    expect(result.calls).toContain('replace:https://factoreasy.ir/recovery.html');
    expect(result.calls).not.toContain('reload');
  }
});

test('root bootstrap asks the exact active worker to claim an uncontrolled client',async()=>{
  const source=fs.readFileSync(path.join(site,'js','finora-range-bootstrap.js'),'utf8');
  const calls=[];
  const listeners=new Map();
  const location={
    hostname:'factoreasy.ir',origin:'https://factoreasy.ir',pathname:'/',search:'',hash:'',
    reload(){calls.push('reload');},replace(url){calls.push('replace:'+url);}
  };
  const workerUrl=new URL('/finora-range-sw.js?v=0123456789ab&sw=abcdef012345',location.origin).href;
  const workerVersion='abcdef012345';
  class FakeMessageChannel{
    constructor(){
      this.port1={onmessage:null,onmessageerror:null,close(){}};
      this.port2={postMessage:data=>queueMicrotask(()=>this.port1.onmessage?.({data})),close(){}};
    }
  }
  const serviceWorker={
    controller:null,
    addEventListener(type,listener){listeners.set(type,listener);},
    removeEventListener(type){listeners.delete(type);}
  };
  const active={
    scriptURL:workerUrl,
    postMessage(message,ports){
      calls.push('claim:'+message.type);
      expect(message.workerVersion).toBe(workerVersion);
      serviceWorker.controller={scriptURL:workerUrl};
      listeners.get('controllerchange')?.();
      ports[0].postMessage({type:'FINORA_CLAIM_CLIENTS',claimed:true,workerVersion});
    }
  };
  const registration={active};
  serviceWorker.register=async url=>{calls.push('register:'+url);return registration;};
  serviceWorker.ready=Promise.resolve(registration);
  const document={
    querySelector:()=>({content:'0123456789ab'}),
    currentScript:{src:new URL('/js/finora-range-bootstrap.js?v=0123456789ab&sw='+workerVersion,location.origin).href}
  };
  vm.runInNewContext(source,{
    window:{},location,navigator:{serviceWorker},document,URL,MessageChannel:FakeMessageChannel,
    setTimeout:callback=>setTimeout(callback,1),clearTimeout,
    console:{error(){}}
  });
  await new Promise(resolve=>setTimeout(resolve,15));
  expect(calls).toContain('register:'+workerUrl);
  expect(calls).toContain('claim:FINORA_CLAIM_CLIENTS');
  expect(calls).toContain('reload');
  expect(calls).not.toContain('replace:https://factoreasy.ir/recovery.html');
});

test('root bootstrap waits for an older active worker to update instead of rejecting it',async()=>{
  const source=fs.readFileSync(path.join(site,'js','finora-range-bootstrap.js'),'utf8');
  const calls=[];
  const listeners=new Map();
  const location={
    hostname:'factoreasy.ir',origin:'https://factoreasy.ir',pathname:'/',search:'',hash:'',
    reload(){calls.push('reload');},replace(url){calls.push('replace:'+url);}
  };
  const workerVersion='abcdef012345';
  const workerUrl=new URL('/finora-range-sw.js?v=0123456789ab&sw='+workerVersion,location.origin).href;
  const serviceWorker={
    controller:null,
    register:async url=>{
      calls.push('register:'+url);
      const registration={active:{scriptURL:'https://factoreasy.ir/finora-range-sw.js?v=old&sw=old'}};
      setTimeout(()=>{
        serviceWorker.controller={scriptURL:workerUrl};
        listeners.get('controllerchange')?.();
      },3);
      return registration;
    },
    ready:Promise.resolve({active:{scriptURL:'https://factoreasy.ir/finora-range-sw.js?v=old&sw=old'}}),
    addEventListener(type,listener){listeners.set(type,listener);},
    removeEventListener(type){listeners.delete(type);}
  };
  const document={
    querySelector:()=>({content:'0123456789ab'}),
    currentScript:{src:new URL('/js/finora-range-bootstrap.js?v=0123456789ab&sw='+workerVersion,location.origin).href}
  };
  vm.runInNewContext(source,{
    window:{},location,navigator:{serviceWorker},document,URL,
    setTimeout,clearTimeout,console:{error(){}}
  });
  await new Promise(resolve=>setTimeout(resolve,15));
  expect(calls).toContain('register:'+workerUrl);
  expect(calls).toContain('reload');
  expect(calls).not.toContain('replace:https://factoreasy.ir/recovery.html');
});

test('root bootstrap preserves auth callback URLs and exposes a manual recovery link',async()=>{
  const source=fs.readFileSync(path.join(site,'js','finora-range-bootstrap.js'),'utf8');
  const nodes=[];
  const location={
    hostname:'factoreasy.ir',origin:'https://factoreasy.ir',pathname:'/',
    search:'?code=auth-callback',hash:'#state=preserve',
    reload(){},replace(url){nodes.push({redirect:url});}
  };
  const serviceWorker={
    controller:null,
    register:async()=>({}),
    ready:new Promise(()=>{}),
    addEventListener(){},
    removeEventListener(){}
  };
  const makeElement=tag=>({
    tag,children:[],style:{},setAttribute(){},
    appendChild(child){this.children.push(child);}
  });
  const document={
    querySelector:()=>({content:'0123456789ab'}),
    currentScript:{src:new URL('/js/finora-range-bootstrap.js?v=0123456789ab&sw=abcdef012345',location.origin).href},
    getElementById:()=>null,
    createElement:makeElement,
    createTextNode:text=>({textContent:text}),
    documentElement:{appendChild(node){nodes.push(node);}}
  };
  vm.runInNewContext(source,{
    window:{},location,navigator:{serviceWorker},document,URL,URLSearchParams,Date,
    setTimeout:callback=>setTimeout(callback,1),clearTimeout,
    console:{error(){}}
  });
  await new Promise(resolve=>setTimeout(resolve,15));
  expect(nodes.some(node=>node.redirect)).toBe(false);
  const notice=nodes.find(node=>node.tag==='div');
  expect(notice).toBeTruthy();
  const link=notice.children.find(node=>node.href);
  expect(link).toBeTruthy();
  const recoveryUrl=new URL(link.href);
  expect(recoveryUrl.origin).toBe('https://factoreasy.ir');
  expect(recoveryUrl.pathname).toBe('/recovery.html');
  expect(recoveryUrl.search).toBe('');
  const callback=new URLSearchParams(recoveryUrl.hash.slice(1));
  expect(callback.get('finora_return_search')).toBe('?code=auth-callback');
  expect(callback.get('finora_return_hash')).toBe('#state=preserve');
});

test('generated recovery entry restores callback query and fragment without sending them in the request URL',async()=>{
  const html=fs.readFileSync(path.join(site,'recovery.html'),'utf8');
  const match=html.match(/<script>([\s\S]*?)<\/script>/i);
  expect(match).toBeTruthy();
  const calls=[];
  const status={textContent:''};
  const retry={disabled:true,addEventListener(){}};
  const callback=new URLSearchParams();
  callback.set('finora_return_search','?code=auth-callback');
  callback.set('finora_return_hash','#state=preserve');
  const location={
    origin:'https://factoreasy.ir',search:'',hash:'#'+callback.toString(),
    replace(url){calls.push(url);}
  };
  const listeners=new Map();
  const bootstrapTag=fs.readFileSync(path.join(site,'index.html'),'utf8')
    .match(/<script src="js\/finora-range-bootstrap\.js\?v=([^&"]+)&sw=([^"]+)"><\/script>/);
  expect(bootstrapTag).toBeTruthy();
  const workerVersion=bootstrapTag[2];
  const workerUrl=new URL('/finora-range-sw.js?v='+bootstrapTag[1]+'&sw='+workerVersion,location.origin).href;
  class FakeMessageChannel{
    constructor(){
      this.port1={onmessage:null,onmessageerror:null,close(){}};
      this.port2={postMessage:data=>queueMicrotask(()=>this.port1.onmessage?.({data})),close(){}};
    }
  }
  const sw={controller:null,addEventListener(type,listener){listeners.set(type,listener);},removeEventListener(type){listeners.delete(type);}};
  const active={
    scriptURL:workerUrl,
    postMessage(message,ports){
      expect(message).toEqual({type:'FINORA_CLAIM_CLIENTS',workerVersion});
      sw.controller={scriptURL:workerUrl};
      listeners.get('controllerchange')?.();
      ports[0].postMessage({type:'FINORA_CLAIM_CLIENTS',claimed:true,workerVersion});
    }
  };
  const registration={active};
  sw.register=async()=>registration;
  sw.ready=Promise.resolve(registration);
  vm.runInNewContext(match[1],{
    location,navigator:{serviceWorker:sw},
    document:{getElementById:id=>id==='status'?status:retry},
    URL,URLSearchParams,MessageChannel:FakeMessageChannel,setTimeout,clearTimeout
  });
  await new Promise(resolve=>setImmediate(resolve));
  expect(calls).toEqual(['https://factoreasy.ir/?code=auth-callback#state=preserve']);
});

test('generated recovery entry immediately proceeds when the exact worker already controls the page',async()=>{
  const html=fs.readFileSync(path.join(site,'recovery.html'),'utf8');
  const match=html.match(/<script>([\\s\\S]*?)<\\/script>/i);
  expect(match).toBeTruthy();
  const calls=[];
  const status={textContent:''};
  const retry={disabled:true,addEventListener(){}};
  const listeners=new Map();
  const timers=new Map();
  let nextTimer=0,cleared=false;
  const location={origin:'https://factoreasy.ir',search:'',hash:'',replace(url){calls.push(url);}};
  const bootstrapTag=fs.readFileSync(path.join(site,'index.html'),'utf8')
    .match(/<script src="js\\/finora-range-bootstrap\\.js\\?v=([^&"]+)&sw=([^"]+)"><\\/script>/);
  expect(bootstrapTag).toBeTruthy();
  const workerVersion=bootstrapTag[2];
  const workerUrl=new URL('/finora-range-sw.js?v='+bootstrapTag[1]+'&sw='+workerVersion,location.origin).href;
  const active={scriptURL:workerUrl,postMessage(){throw new Error('already-controlled page must not request another claim');}};
  const registration={active};
  const sw={
    controller:{scriptURL:workerUrl},
    register:async()=>registration,
    ready:Promise.resolve(registration),
    addEventListener(type,listener){listeners.set(type,listener);},
    removeEventListener(type){listeners.delete(type);}
  };
  const setTimer=(callback,delay)=>{const id=++nextTimer;timers.set(id,{callback,delay});return id;};
  const clearTimer=id=>{cleared=timers.delete(id)||cleared;};
  vm.runInNewContext(match[1],{
    location,navigator:{serviceWorker:sw},
    document:{getElementById:id=>id==='status'?status:retry},
    URL,URLSearchParams,MessageChannel,setTimeout:setTimer,clearTimeout:clearTimer
  });
  await new Promise(resolve=>setImmediate(resolve));
  expect(calls).toEqual(['https://factoreasy.ir/']);
  expect(status.textContent).toContain('اتصال آماده است');
  expect(listeners.size).toBe(0);
  expect(cleared).toBe(true);
  expect(timers.size).toBe(0);
});

test('range recovery reloads a stalled Pages document and completes login assets',async({browser})=>{
  test.setTimeout(90000);
  requests.length=0;
  activeRanges=0;
  maxActiveRanges=0;
  const builtHtml=fs.readFileSync(path.join(site,'index.html'),'utf8');
  expect(builtHtml).toContain('finora-range-bootstrap.js');
  expect(builtHtml.indexOf('finora-range-bootstrap.js')).toBeLessThan(builtHtml.indexOf('js/core.js'));
  const workerSource=fs.readFileSync(path.join(site,'finora-range-sw.js'),'utf8');
  expect(workerSource).not.toContain('__FINORA_RANGE_');
  expect(workerSource).toContain('/js/core.js');
  expect(workerSource).toContain('/js/finora-extension-bundle.js');
  expect(workerSource).toContain('if (etag && responseEtag !== etag)');
  const started=Date.now();
  const context=await browser.newContext({serviceWorkers:'allow'});
  const page=await context.newPage();
  await page.addInitScript(()=>{window.__FINORA_RANGE_FORCE__=true;});
  await page.goto(origin+'/',{waitUntil:'commit',timeout:20000});

  await page.waitForFunction(()=>!!navigator.serviceWorker.controller &&
    navigator.serviceWorker.controller.scriptURL.includes('finora-range-sw.js'),null,{timeout:20000});
  await page.waitForFunction(()=>window.FinoraStartupStatus?.authFormReady===true &&
    window.FinoraStartupStatus?.extensionsReady===true,null,{timeout:60000});
  await expect(page.locator('#auth-login-button')).toBeEnabled({timeout:5000});

  const state=await page.evaluate(()=>({
    build:document.querySelector('meta[name="finora-build"]')?.content,
    workerVersion:new URL(document.querySelector('script[src*="finora-range-bootstrap.js"]').src).searchParams.get('sw'),
    controller:navigator.serviceWorker.controller?.scriptURL||'',
    ready:document.readyState,
    auth:window.FinoraStartupStatus?.authFormReady,
    extensions:window.FinoraStartupStatus?.extensionsReady,
    failed:window.FinoraStartupStatus?.failedExtensionCount,
    loginActions:window.FinoraLoginActionsBound===true
  }));
  const cacheState=await page.evaluate(async version=>{
    const cache=await caches.open('finora-range-'+version.build+'-'+version.workerVersion);
    const keys=await cache.keys();
    const paths=keys.map(request=>new URL(request.url).pathname);
    return {rootCached:paths.includes('/'),bundleCached:paths.includes('/js/finora-extension-bundle.js')};
  },{build:state.build,workerVersion:state.workerVersion});
  expect(state.build).toMatch(/^[a-f0-9]{12}$/);
  expect(state.workerVersion).toMatch(/^[a-f0-9]{12}$/);
  expect(state.controller).toContain('finora-range-sw.js?v='+state.build+'&sw='+state.workerVersion);
  expect(state.auth).toBe(true);
  expect(state.extensions).toBe(true);
  expect(state.failed).toBe(0);
  expect(state.loginActions).toBe(true);
  expect(cacheState.rootCached).toBe(false);
  expect(cacheState.bundleCached).toBe(true);

  expect(requests.some(r=>r.path==='/'&&!r.range&&r.truncated),
    'The fixture must reproduce the incomplete first HTML response').toBe(true);
  expect(requests.some(r=>r.path==='/'&&r.range),
    'The service worker must recover the HTML through byte ranges').toBe(true);
  expect(requests.some(r=>r.path==='/js/core.js'&&r.range),
    'The auth bundle must also be recovered through byte ranges').toBe(true);
  expect(requests.some(r=>r.path==='/js/finora-extension-bundle.js'&&r.range),
    'The ERP extension bundle must be recovered through byte ranges').toBe(true);
  expect(maxActiveRanges).toBeLessThanOrEqual(2);
  const elapsedMs=Date.now()-started;
  console.log('RANGE_RECOVERY_READY_MS='+elapsedMs);
  expect(elapsedMs).toBeLessThan(15000);

  await context.close();
});

test('range recovery fails closed when a later segment loses its ETag',async({browser})=>{
  test.setTimeout(60000);
  requests.length=0;
  omitEtagFromRangesAtOrAfter=CHUNK;
  const context=await browser.newContext({serviceWorkers:'allow'});
  const page=await context.newPage();
  await page.addInitScript(()=>{window.__FINORA_RANGE_FORCE__=true;});
  try{
    await page.goto(origin+'/',{waitUntil:'commit',timeout:20000});
    await expect(page.locator('h2')).toContainText('دریافت فایل‌های فینورا کامل نشد',{timeout:35000});
    await expect(page.locator('body')).toContainText('از ارسال دوباره خودداری کنید');
    expect(requests.some(r=>r.path==='/'&&r.range==='bytes=32768-65535')).toBe(true);
  }finally{
    omitEtagFromRangesAtOrAfter=null;
    await context.close();
  }
});

test('small recovery entry installs exact worker before main navigation and recovers stalled small login script',async({browser})=>{
  test.setTimeout(90000);
  requests.length=0;
  activeRanges=0;
  maxActiveRanges=0;
  stallSmallLoginScript=true;
  const context=await browser.newContext({serviceWorkers:'allow'});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
    const recovery=fs.readFileSync(path.join(site,'recovery.html'),'utf8');
    expect(Buffer.byteLength(recovery)).toBeLessThan(8192);
    expect(recovery).toContain("script-src 'sha256-");
    expect(recovery).not.toContain("'unsafe-inline'");
    expect(recovery).not.toMatch(/<input|<form|<script\s+src=/i);
    await page.goto(origin+'/recovery.html',{waitUntil:'commit',timeout:20000});
    await page.waitForURL(origin+'/',{timeout:30000,waitUntil:'commit'});
    await page.waitForFunction(()=>window.FinoraStartupStatus?.authFormReady===true &&
      window.FinoraStartupStatus?.extensionsReady===true,null,{timeout:60000});
    await expect(page.locator('#auth-login-button')).toBeEnabled();
    expect(await page.evaluate(()=>window.FinoraStartupStatus.failedExtensionCount)).toBe(0);
    expect(await page.evaluate(()=>navigator.serviceWorker.controller?.scriptURL)).toContain('/finora-range-sw.js?v=');
    expect(requests.some(r=>r.path==='/'&&!r.range)).toBe(false);
    expect(requests.some(r=>r.path==='/'&&r.range)).toBe(true);
    expect(requests.some(r=>r.path==='/js/login-connectivity.js'&&r.range)).toBe(true);
    expect(requests.some(r=>r.path==='/js/login-connectivity.js'&&!r.range)).toBe(false);
    expect(errors).toEqual([]);
  }finally{
    stallSmallLoginScript=false;
    await context.close();
  }
});

test('recovery entry stays credential-free and offers retry if worker is unavailable',async({browser})=>{
  test.setTimeout(35000);
  const context=await browser.newContext({serviceWorkers:'block'});
  const page=await context.newPage();
  try{
    await page.goto(origin+'/recovery.html',{waitUntil:'domcontentloaded'});
    await expect(page.locator('#retry')).toBeEnabled({timeout:25000});
    await expect(page.locator('#status')).toContainText('مسیر بازیابی آماده نشد');
    expect(page.url()).toBe(origin+'/recovery.html');
    await expect(page.locator('input,form')).toHaveCount(0);
  }finally{await context.close();}
});


test('active range worker can explicitly claim an uncontrolled same-origin client',async()=>{
  const source=fs.readFileSync(path.join(site,'finora-range-sw.js'),'utf8');
  const listeners=new Map();
  let claims=0,reply=null,waited=null;
  const workerVersion=source.match(/const FINORA_RANGE_WORKER_VERSION = "([^"]+)"/)?.[1];
  expect(workerVersion).toMatch(/^[a-f0-9]{12}$/);
  const sandbox={
    self:{
      location:{origin:'https://factoreasy.ir'},
      clients:{claim:async()=>{claims++;}},
      addEventListener:(type,listener)=>listeners.set(type,listener)
    },
    Set,URL,URLSearchParams,Response,Headers,AbortController,Uint8Array,
    console:{error(){},warn(){}},setTimeout,clearTimeout
  };
  vm.createContext(sandbox);
  vm.runInContext(source,sandbox);
  listeners.get('message')({
    data:{type:'FINORA_CLAIM_CLIENTS',workerVersion},
    ports:[{postMessage:value=>{reply=value;}}],
    waitUntil:promise=>{waited=promise;}
  });
  await waited;
  expect(claims).toBe(1);
  expect(reply).toEqual({type:'FINORA_CLAIM_CLIENTS',claimed:true,workerVersion});
  listeners.get('message')({
    data:{type:'FINORA_CLAIM_CLIENTS',workerVersion:'wrong-version'},
    ports:[],
    waitUntil:()=>{throw new Error('unexpected claim');}
  });
  expect(claims).toBe(1);
});

test('short or structurally incomplete chunk manifests are retried before fallback',async()=>{
  const source=fs.readFileSync(path.join(site,'finora-range-sw.js'),'utf8');
  const bodies=[];
  const requests=[];
  const sandbox={
    self:{location:{origin:'https://factoreasy.ir'},addEventListener(){}},
    URL,URLSearchParams,Response,Headers,AbortController,Uint8Array,TextDecoder,
    setTimeout,clearTimeout,console,
    fetch:async url=>{requests.push(url.href);return new Response(bodies.shift());}
  };
  vm.createContext(sandbox);
  vm.runInContext(source,sandbox);
  const version=vm.runInContext('FINORA_CHUNK_VERSION',sandbox);
  expect(version).toBeTruthy();
  const valid=JSON.stringify({
    version,chunkSize:16384,
    assets:Object.fromEntries([
      '/', '/js/core.js', '/js/bootstrap.js', '/js/finora-extension-bundle.js',
      '/js/generated-event-handlers.js', '/js/finora-pages-accounting.js'
    ].map(key=>[key,{sha256:'a'.repeat(64),size:1,packedSize:1,v:null}]))
  });
  bodies.push(
    JSON.stringify({version,chunkSize:16384,assets:{}}),
    '{"version":',
    valid
  );
  const manifest=await vm.runInContext('finoraChunkManifest()',sandbox);
  expect(manifest.version).toBe(version);
  expect(Object.keys(manifest.assets)).toHaveLength(6);
  expect(requests).toHaveLength(3);
  expect(requests.every(url=>url.endsWith('/manifest.json'))).toBe(true);
});

test('short static chunk and transient reset are retried with bounded deadlines',async()=>{
  const source=fs.readFileSync(path.join(site,'finora-range-sw.js'),'utf8');
  const attempts=[],deadlines=[];
  let calls=0;
  const sandbox={
    self:{location:{origin:'https://factoreasy.ir'},addEventListener(){}},
    URL,Response,AbortController,Uint8Array,
    setTimeout:(fn,ms)=>{deadlines.push(ms);return setTimeout(fn,ms);},
    clearTimeout,console,
    fetch:async(url,options)=>{
      attempts.push({url:url.href,credentials:options.credentials,method:options.method});
      calls++;
      if(calls===1)return new Response(new Uint8Array([1,2]));
      if(calls===2)throw new TypeError('connection reset');
      return new Response(new Uint8Array([1,2,3]));
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source,sandbox);
  const bytes=await vm.runInContext('finoraFetchSmall("/piece.bin",3,true)',sandbox);
  expect(Array.from(bytes)).toEqual([1,2,3]);
  expect(deadlines).toEqual([6000,10000,12000]);
  expect(attempts).toHaveLength(3);
  expect(attempts.every(a=>a.credentials==='omit'&&a.method==='GET')).toBe(true);
  expect(vm.runInContext('finoraRangeActive',sandbox)).toBe(0);
  sandbox.fetch=async()=>new Response(new Uint8Array([1]));
  await expect(vm.runInContext('finoraFetchSmall("/piece.bin",3,true)',sandbox)).rejects.toThrow('Incomplete static chunk');
  expect(deadlines).toEqual([6000,10000,12000,6000,10000,12000]);
  expect(vm.runInContext('finoraRangeActive',sandbox)).toBe(0);
});

test('independent verified small files restore startup even when all JS and HTML Range requests fail',async({browser})=>{
  test.setTimeout(90000);
  chunksEnabled=true;
  denyStartupRanges=true;
  requests.length=0;
  const dir=fs.readdirSync(path.join(site,'finora-chunks'))[0];
  const initialManifest=JSON.parse(fs.readFileSync(path.join(site,'finora-chunks',dir,'manifest.json'),'utf8'));
  shortChunkOncePath='/finora-chunks/'+dir+'/'+initialManifest.assets['/'].sha256+'/0.bin';
  shortChunkServed=0;
  const context=await browser.newContext({serviceWorkers:'allow'});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.goto(origin+'/recovery.html',{waitUntil:'commit',timeout:20000});
    await page.waitForURL(origin+'/',{timeout:30000,waitUntil:'commit'});
    await page.waitForFunction(()=>window.FinoraStartupStatus?.authFormReady===true &&
      window.FinoraStartupStatus?.extensionsReady===true,null,{timeout:60000});
    await expect(page.locator('#auth-login-button')).toBeEnabled();
    expect(await page.evaluate(()=>window.FinoraStartupStatus.failedExtensionCount)).toBe(0);
    expect(await page.evaluate(()=>navigator.serviceWorker.controller?.scriptURL)).toContain('/finora-range-sw.js?v=');
    const manifestDir=fs.readdirSync(path.join(site,'finora-chunks'))[0];
    const manifest=JSON.parse(fs.readFileSync(path.join(site,'finora-chunks',manifestDir,'manifest.json'),'utf8'));
    for(const key of ['/','/js/core.js','/js/finora-pages-accounting.js','/js/finora-extension-bundle.js']){
      const asset=manifest.assets[key];
      expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(requests.some(r=>r.path.includes('/'+asset.sha256+'/')&&!r.range)).toBe(true);
      expect(requests.some(r=>r.path===key&&r.range)).toBe(false);
    }
    expect(requests.filter(r=>r.path.endsWith('.bin')).every(r=>r.size<=16384&&!r.range)).toBe(true);
    expect(shortChunkServed).toBe(1);
    expect(requests.filter(r=>r.path===shortChunkOncePath&&!r.range)).toHaveLength(2);
    expect(errors).toEqual([]);
  }finally{shortChunkOncePath=null;shortChunkServed=0;chunksEnabled=false;denyStartupRanges=false;await context.close();}
});

test('corrupted startup chunk is not executed and fails closed if Range is unavailable',async({browser})=>{
  test.setTimeout(60000);
  chunksEnabled=true;
  denyStartupRanges=true;
  const manifestDir=fs.readdirSync(path.join(site,'finora-chunks'))[0];
  const manifest=JSON.parse(fs.readFileSync(path.join(site,'finora-chunks',manifestDir,'manifest.json'),'utf8'));
  corruptChunkPath='/finora-chunks/'+manifestDir+'/'+manifest.assets['/'].sha256+'/0.bin';
  const context=await browser.newContext({serviceWorkers:'allow'});
  const page=await context.newPage();
  try{
    await page.goto(origin+'/recovery.html',{waitUntil:'commit',timeout:20000});
    await expect(page.locator('h2')).toContainText('دریافت فایل‌های فینورا کامل نشد',{timeout:35000});
    await expect(page.locator('#auth-login-button')).toHaveCount(0);
  }finally{corruptChunkPath=null;chunksEnabled=false;denyStartupRanges=false;await context.close();}
});
