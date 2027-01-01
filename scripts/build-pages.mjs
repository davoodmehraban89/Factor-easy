import fs from 'node:fs';
import path from 'node:path';
import {bundleFinoraPagesBlockingScripts} from './pages-blocking-bundles.mjs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {gzipSync} from 'node:zlib';

const root=process.cwd();
const out=path.join(root,'_site');
fs.rmSync(out,{recursive:true,force:true});
fs.mkdirSync(out,{recursive:true});

for(const name of ['manifest.json','CNAME','finora-range-sw.js']){
  const src=path.join(root,name);
  if(fs.existsSync(src))fs.copyFileSync(src,path.join(out,name));
}
for(const dir of ['js','vendor','assets']){const src=path.join(root,dir);if(fs.existsSync(src))fs.cpSync(src,path.join(out,dir),{recursive:true});}

const simpleCall=/^\s*(?:return\s+)?(?:window\.)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\([^;]*\)\s*;?\s*$/;
const builderExpression=/^'\+[A-Za-z_$][\w$]*\+'$/;
const assignmentBuilder=/^[A-Za-z_$][\w$]*\['\+[A-Za-z_$][\w$]*\+'\]\.[A-Za-z_$][\w$]*=this\.(?:value|checked)$/;
const simpleSequence=text=>text.split(';').map(x=>x.trim()).filter(Boolean).every(x=>simpleCall.test(x)||/^return\s+(?:false|true)$/.test(x));
let dynamicHandlers=0;
for(const name of fs.readdirSync(path.join(out,'js'))){
  if(!name.endsWith('.js'))continue;
  const file=path.join(out,'js',name);
  let source=fs.readFileSync(file,'utf8');
  source=source.replace(/\s(on[a-z]+)="([^"]*)"/gi,(_,attr,body)=>{
    const event=attr.slice(2).toLowerCase();
    const decoded=body.replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
    if(!simpleSequence(decoded)&&!builderExpression.test(decoded)&&!assignmentBuilder.test(decoded))throw new Error(`Unsupported dynamic inline handler in ${name}: ${decoded}`);
    dynamicHandlers++;
    return ` data-finora-dynamic-${event}="${body}"`;
  });
  source=source
    .replace(/getAttribute\((['"])onclick\1\)/g,"getAttribute('data-finora-dynamic-click')")
    .replace(/\[onclick\^=/g,'[data-finora-dynamic-click^=')
    .replace(/\[onclick\*=/g,'[data-finora-dynamic-click*=');
  fs.writeFileSync(file,source);
}

let html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const handlers=[];
html=html.replace(/\s(on[a-z]+)="([^"]*)"/gi,(_,attr,body)=>{
  const event=attr.slice(2).toLowerCase();
  const id=handlers.length;
  const decoded=body.replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
  handlers.push({id,event,body:decoded});
  return ` data-finora-handler-${id}="${event}"`;
});

html=html.replace(
  /<script(?:\s+async)?\s+src="https:\/\/cdn\.jsdelivr\.net\/npm\/xlsx@0\.18\.5\/dist\/xlsx\.full\.min\.js"><\/script>/i,
  '<script async src="https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js" integrity="sha512-r22gChDnGvBylk90+2e/ycr3RVrDi8DIOkIGNhJlKfuyQM4tIRAI062MaV8sfjQKYVGjOBaZBOA87z+IhZE9DA==" crossorigin="anonymous" referrerpolicy="no-referrer"></script>'
);
html=html.replace(/script-src[^;]*/i,"script-src 'self' https://cdnjs.cloudflare.com");
// frame-ancestors is ignored in meta-delivered CSP and generates a browser error;
// clickjacking protection must be supplied as an HTTP response header by the edge/host.
html=html.replace(/;\s*frame-ancestors 'none'/i,'');
// Recovery must sanitize its callback before the SDK starts, without adding
// another blocking download ahead of the preloaded login entrypoint.
const recoveryEntrypoint=/<script src="js\/password-recovery\.js\?v=[^"]+"><\/script>\s*/i;
const recoveryThenCore=/<script src="js\/password-recovery\.js\?v=[^"]+"><\/script>\s*<script src="js\/core\.js\?v=[^"]+"><\/script>/i;
if(!recoveryThenCore.test(html))throw new Error('Missing ordered recovery/login entrypoints');
// Ship the vendored SDK and its consumers atomically: a failed separate SDK
// request must not leave core.js throwing before login readiness is initialized.
// The build stamp is already in the HTML; do not make its separate request
// a parser barrier. Bundle incident handling with the already-preloaded Auth
// entrypoint, preserving the original order and independent diagnostics.
const stampFromMeta="window.FinoraBuildStamp=document.querySelector('meta[name=finora-build]')?.content||'';";
const authSource=[stampFromMeta,fs.readFileSync(path.join(out,'js','login-incident.js'),'utf8'),fs.readFileSync(path.join(out,'vendor','supabase.js'),'utf8'),...['password-recovery','core'].map(name=>fs.readFileSync(path.join(out,'js',name+'.js'),'utf8'))].join('\n;\n');
html=html.replace(/<script src="js\/build-stamp\.js"><\/script>\s*/i,'')
  .replace(/<script src="js\/login-incident\.js\?v=[^"]+"><\/script>\s*/i,'');
if(!html.includes('<script src="vendor/supabase.js"></script>'))throw new Error('Missing canonical self-hosted Auth SDK');
html=html.replace('<script src="vendor/supabase.js"></script>','');
new vm.Script(authSource,{filename:'core.js'});
const authHash=createHash('sha256').update(authSource).digest('hex').slice(0,16);
fs.writeFileSync(path.join(out,'js','core.js'),authSource);
html=html.replace(recoveryEntrypoint,'');
html=html.replace(/((?:href|src)="js\/core\.js\?v=)[^"]+/gi,(_,prefix)=>prefix+authHash);
// Login buttons are enabled by core.js *during HTML parsing*. Bind their
// CSP-safe static handlers first, not after dozens of blocking ERP modules.
const authEntrypoint=/<script src="js\/core\.js\?v=[^"]+"><\/script>/i;
if(!authEntrypoint.test(html))throw new Error('Missing auth entrypoint for early event binding');
html=html.replace(authEntrypoint,tag=>'<script src="js/generated-event-handlers.js"></script>\n'+tag);
html=html.replace('</body>','<script src="js/generated-dynamic-handlers.js"></script>\n</body>');

const generated=`// Generated at build time from legacy static inline event attributes.\n(function(){\nwindow.FinoraLoginActionsBound=false;\n${handlers.map(({id,event,body})=>`  {\n    const el=document.querySelector('[data-finora-handler-${id}]');\n    if(el)el.addEventListener(${JSON.stringify(event)},function(event){\n      const result=(function(event){${body}}).call(this,event);\n      if(result===false){event.preventDefault();event.stopPropagation();}\n    });\n  }`).join('\n')}\nwindow.FinoraLoginActionsBound=true;\n})();\n`;

// Static handler IDs follow DOM order, so a new page must not reuse old bindings.
const handlersHash=createHash('sha256').update(generated).digest('hex').slice(0,16);
html=html.replace('src="js/generated-event-handlers.js"','src="js/generated-event-handlers.js?v='+handlersHash+'"');
// The CSP-safe handlers are required before core runs. Fetch them in parallel
// with the core rather than discovering them behind unrelated requests.
html=html.replace('</head>','<link rel="preload" as="script" fetchpriority="high" href="js/generated-event-handlers.js?v='+handlersHash+'" />\n</head>');

const dynamic=`// CSP-safe dispatcher for simple handlers emitted by runtime renderers.\n(function(){\n  const events=['click','change','input','submit','blur','focus','keydown','keyup'];\n  function split(text,separator){\n    const out=[];let cur='',quote='',escape=false;\n    for(const ch of text){\n      if(escape){cur+=ch;escape=false;continue;}\n      if(ch==='\\\\'){cur+=ch;escape=true;continue;}\n      if(quote){cur+=ch;if(ch===quote)quote='';continue;}\n      if(ch==='\\"'||ch==="'"){quote=ch;cur+=ch;continue;}\n      if(ch===separator){if(cur.trim())out.push(cur.trim());cur='';continue;}\n      cur+=ch;\n    }\n    if(cur.trim())out.push(cur.trim());\n    return out;\n  }\n  function arg(token,el,event){\n    if(token==='')return undefined;\n    if((token[0]==="'"&&token.at(-1)==="'")||(token[0]==='\\"'&&token.at(-1)==='\\"'))return token.slice(1,-1).replace(/\\\\(['\\"\\\\])/g,'$1');\n    if(token==='this')return el;if(token==='event')return event;if(token==='this.value')return el.value;if(token==='this.checked')return el.checked;if(token==='event.target.value')return event.target?.value;\n    if(token==='true')return true;if(token==='false')return false;if(token==='null')return null;if(token==='undefined')return undefined;\n    if(/^-?\\d+(?:\\.\\d+)?$/.test(token))return Number(token);\n    throw new Error('Unsupported CSP-safe handler argument: '+token);\n  }\n  function invokeOne(statement,el,event){\n    const raw=String(statement||'').trim();if(raw==='return false')return false;if(raw==='return true')return true;\n    const text=raw.replace(/^return\\s+/,'');\n    const assign=text.match(/^([A-Za-z_$][\\w$]*)\\[(\\d+)\\]\\.([A-Za-z_$][\\w$]*)=(this\\.(?:value|checked))$/);\n    if(assign){const target=window[assign[1]]?.[Number(assign[2])];if(!target)throw new Error('Missing CSP-safe assignment target: '+assign[1]+'['+assign[2]+']');target[assign[3]]=assign[4]==='this.checked'?el.checked:el.value;return target[assign[3]];}\n    const m=text.match(/^((?:window\\.)?[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*)\\s*\\((.*)\\)$/);\n    if(!m)throw new Error('Unsupported CSP-safe handler: '+text);\n    const parts=m[1].replace(/^window\\./,'').split('.');let owner=window;\n    for(let i=0;i<parts.length-1;i++)owner=owner?.[parts[i]];\n    const fn=owner?.[parts.at(-1)];if(typeof fn!=='function')throw new Error('Missing CSP-safe handler function: '+m[1]);\n    return fn.apply(el,split(m[2],',').map(x=>arg(x,el,event)));\n  }\n  function invoke(expression,el,event){let result;for(const statement of split(String(expression||''),';')){result=invokeOne(statement,el,event);if(result===false)break;}return result;}\n  for(const type of events){\n    document.addEventListener(type,function(event){\n      const el=event.target?.closest?.('[data-finora-dynamic-'+type+']');if(!el)return;\n      const result=invoke(el.getAttribute('data-finora-dynamic-'+type),el,event);\n      if(result===false){event.preventDefault();event.stopPropagation();}\n    },type==='blur'||type==='focus');\n  }\n})();\n`;

if(/<script(?![^>]*\ssrc=)[^>]*>/i.test(html))throw new Error('Built page still contains inline script blocks');
if(/\son[a-z]+=/i.test(html))throw new Error('Built page still contains inline event handlers');
if(/script-src[^;]*'unsafe-inline'/i.test(html))throw new Error('Built page still permits unsafe-inline scripts');
const externalScripts=[...html.matchAll(/<script[^>]+src="https:\/\/[^\"]+"[^>]*>/gi)].map(m=>m[0]);
for(const tag of externalScripts)if(!/integrity=/i.test(tag))throw new Error('Built page contains external script without SRI: '+tag);

// Build one self-hosted production request from the 14 dependency-ordered IIFEs.
// Both the list and all individual sources remain canonical in git.
const bootstrapPath=path.join(out,'js','bootstrap.js');
const originalBootstrap=fs.readFileSync(bootstrapPath,'utf8');
const manifestMatch=originalBootstrap.match(/const FINORA_EXTENSION_SCRIPTS=\[([\s\S]*?)\];/);
if(!manifestMatch)throw new Error('Missing canonical module list for bundle build');
const extensionFiles=JSON.parse('['+manifestMatch[1]+']');
if(extensionFiles.length!==14||new Set(extensionFiles.map(s=>s.split('?')[0])).size!==14)
  throw new Error('Unexpected module list or duplicate extension');
const bundleParts=extensionFiles.map(src=>{
  if(!/^js\/[a-z0-9-]+\.js\?v=[a-z0-9-]+$/i.test(src))throw new Error('Invalid extension source');
  const sourcePath=path.join(out,src.split('?')[0]);
  if(!fs.existsSync(sourcePath))throw new Error('Missing extension: '+src);
  return '\n;\n'+fs.readFileSync(sourcePath,'utf8')+'\n;\n';
});
const bundle='// Bundled local Finora extensions, original dependency order.\n'+bundleParts.join('');
// Fail the production build if the organization adapter's readiness contract
// is absent or duplicated; otherwise login waits 45 seconds on a promise that
// can never resolve even though the bundle request itself loaded successfully.
const organizationReadyMarker='window.finoraMarkOrganizationContextReady();';
if(bundle.split(organizationReadyMarker).length!==2)
  throw new Error('Invalid organization readiness contract in extension bundle');
new vm.Script(bundle,{filename:'finora-extension-bundle.js'});
const bundleHash=createHash('sha256').update(bundle).digest('hex').slice(0,16);
fs.writeFileSync(path.join(out,'js','finora-extension-bundle.js'),bundle);
// Fetch while the parser loads core groups; bootstrap still executes the
// extensions in dependency order after the workspace sources are available.
html=html.replace(authEntrypoint,tag=>tag+'\n<link rel="preload" as="script" fetchpriority="low" href="js/finora-extension-bundle.js?v='+bundleHash+'" />');
const marker='const FINORA_EXTENSION_BUNDLE_URL=null;';
if(!originalBootstrap.includes(marker))throw new Error('Missing bundle loader feature flag');
fs.writeFileSync(bootstrapPath,originalBootstrap.replace(marker,
  'const FINORA_EXTENSION_BUNDLE_URL="js/finora-extension-bundle.js?v='+bundleHash+'";'));

const bootstrapHash=createHash('sha256').update(fs.readFileSync(bootstrapPath)).digest('hex').slice(0,16);
html=html.replace(/src="js\/bootstrap\.js\?v=[^"]+"/,'src="js/bootstrap.js?v='+bootstrapHash+'"');

html=bundleFinoraPagesBlockingScripts(html,out);
// این دو فایل باید **پیش از** محاسبهٔ شناسه نوشته شوند؛ وگرنه شناسه از محتوایی
// ساخته می‌شود که هنوز کامل نیست و بازتولیدپذیر نخواهد بود.
fs.writeFileSync(path.join(out,'js','generated-event-handlers.js'),generated);
fs.writeFileSync(path.join(out,'js','generated-dynamic-handlers.js'),dynamic);

// شناسهٔ ساخت: «گزارش ورود» باید بتواند بگوید کاربر کدام نسخه را دیده است.
// از خود هش بایل‌های ساخته‌شده ساخته می‌شود و در دو جا می‌نشیند:
//   • متاتگ finora-build در <head> (قابل خواندن از صفحهٔ منتشرشده)
//   • فایل js/build-stamp.js برای سازگاری با ابزار بررسی؛ ورود از متاتگ می‌خواند.
// مقدار پیش‌فرض صریح «نامشخص» است؛ اگر این جای‌گذاری انجام نشود، آزمون
// گزارش ورود شکست می‌خورد (نه اینکه بی‌صدا «نامشخص» سبز شود).
// متاتگ در سورس با مقدار «dev» هست؛ همین‌جا با هش واقعی جای‌گذاری می‌شود.
html=html.replace(/name="finora-build"\s+content="[^"]*"/i,'name="finora-build" content="__FINORA_BUILD__"');
// فایل‌های ورودی هش: فقط JSهای ساخته‌شده. index.html و build-stamp.js خودشان
// شناسه را در خود دارند، پس در هش نمی‌آیند (وگرنه دوری می‌شد و شناسه
// بازتولیدپذیر نبود). با همین فهرست می‌توان شناسه را از خروجی منتشرشده
// دوباره ساخت و بررسی کرد که واقعاً همین کد است.
const stampFiles=['js/core.js','js/invoices.js','js/posting-engine-client.js',
  'js/organization-rbac.js','js/login-incident.js','js/finora-extension-bundle.js','js/generated-event-handlers.js',
  'js/generated-dynamic-handlers.js','js/finora-range-bootstrap.js'];
const stampHash=createHash('sha256');
for(const f of stampFiles){
  const fpath=path.join(out,f);
  if(fs.existsSync(fpath))stampHash.update(fs.readFileSync(fpath));
}
const buildStamp=stampHash.digest('hex').slice(0,12);
html=html.replace('content="__FINORA_BUILD__"','content="'+buildStamp+'"');
if(!fs.existsSync(path.join(out,'js','finora-range-bootstrap.js'))||!fs.existsSync(path.join(out,'finora-range-sw.js')))
  throw new Error('Missing Finora range-recovery bootstrap/service worker');
const rangePaths=['/','/index.html'];
function collectStaticFiles(dir,relative=''){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    const absolute=path.join(dir,entry.name);
    const rel=path.join(relative,entry.name);
    if(entry.isDirectory())collectStaticFiles(absolute,rel);
    else if(entry.isFile()&&(fs.statSync(absolute).size>24576||/^(?:js|vendor)[\\/].+\.js$/i.test(rel))){
      const urlPath='/'+rel.split(path.sep).join('/');
      if(urlPath!=='/finora-range-sw.js'&&urlPath!=='/js/finora-range-bootstrap.js')rangePaths.push(urlPath);
    }
  }
}
collectStaticFiles(out);
const rangeWorkerPath=path.join(out,'finora-range-sw.js');
const rangeWorkerSource=fs.readFileSync(rangeWorkerPath,'utf8');
if(!rangeWorkerSource.includes('__FINORA_RANGE_BUILD__')||
   !rangeWorkerSource.includes('__FINORA_RANGE_WORKER_VERSION__')||
   !rangeWorkerSource.includes('__FINORA_RANGE_PATHS__'))
  throw new Error('Invalid range-recovery worker template');
const rangePathsJson=JSON.stringify([...new Set(rangePaths)]);
// Bind the independent small-file transport to this exact public build.
// HTML and all startup JS participate in the namespace; no API/auth data.
const chunkScripts=new Map();
for(const match of html.matchAll(/(?:src|href)="(js\/[a-z0-9-]+\.js)(?:\?([^"]*))?"/gi)){
  const rel=match[1];
  const query=new URLSearchParams(match[2]||'');
  if([...query.keys()].some(k=>k!=='v'))continue;
  const full=path.join(out,rel);
  if(!fs.existsSync(full))throw new Error('Missing chunk startup asset: '+rel);
  const bytes=fs.readFileSync(full);
  const entry={bytes,v:query.get('v'),sha256:createHash('sha256').update(bytes).digest('hex')};
  if(chunkScripts.has('/'+rel)&&chunkScripts.get('/'+rel).v!==entry.v)throw new Error('Conflicting startup versions: '+rel);
  chunkScripts.set('/'+rel,entry);
}
for(const rel of ['core.js','bootstrap.js','finora-extension-bundle.js','generated-event-handlers.js','finora-pages-accounting.js']){
  if(!chunkScripts.has('/js/'+rel))throw new Error('Missing required chunk startup asset: '+rel);
}
const rangeWorkerVersion=createHash('sha256')
  .update(rangeWorkerSource).update(rangePathsJson).update(html)
  .update(JSON.stringify([...chunkScripts].map(([p,e])=>[p,e.v,e.sha256])))
  .digest('hex').slice(0,12);
const rangeBootstrapTag='<script src="js/finora-range-bootstrap.js?v='+buildStamp+'&sw='+rangeWorkerVersion+'"></script>';
html=html.replace(/(<meta http-equiv="Content-Security-Policy"[^>]*>)/i,'$1\n'+rangeBootstrapTag);
fs.writeFileSync(path.join(out,'js','build-stamp.js'),
  '// ساخته‌شده در build-pages.mjs — نسخهٔ همین خروجی Pages.\n'+
  'window.FinoraBuildStamp="'+buildStamp+'";\n');
fs.writeFileSync(path.join(out,'index.html'),html);
const rangeWorker=rangeWorkerSource
  .replace('__FINORA_RANGE_BUILD__',buildStamp)
  .replace('__FINORA_RANGE_WORKER_VERSION__',rangeWorkerVersion)
  .replace('__FINORA_RANGE_PATHS__',rangePathsJson);
if(Buffer.byteLength(rangeWorker)>24576)throw new Error('Range-recovery worker exceeds the small-file delivery limit');
fs.writeFileSync(rangeWorkerPath,rangeWorker);
// Use independently retrievable small binary files instead of encoded HTTP
// byte ranges. Gzip is an application payload, not HTTP Content-Encoding.
const chunkSize=16384;
const chunkVersion=buildStamp+'-'+rangeWorkerVersion;
const chunkDir=path.join(out,'finora-chunks',chunkVersion);
fs.mkdirSync(chunkDir,{recursive:true});
const chunkAssets={};
const rootBytes=Buffer.from(html);
chunkScripts.set('/',{bytes:rootBytes,v:null,sha256:createHash('sha256').update(rootBytes).digest('hex')});
for(const [url,entry] of chunkScripts){
  const packed=gzipSync(entry.bytes,{level:9});
  const dir=path.join(chunkDir,entry.sha256);
  fs.mkdirSync(dir,{recursive:true});
  for(let i=0;i<Math.ceil(packed.length/chunkSize);i++){
    fs.writeFileSync(path.join(dir,i+'.bin'),packed.subarray(i*chunkSize,(i+1)*chunkSize));
  }
  chunkAssets[url]={v:entry.v,sha256:entry.sha256,size:entry.bytes.length,packedSize:packed.length};
}
const chunkManifest=JSON.stringify({version:chunkVersion,chunkSize,assets:chunkAssets});
if(Buffer.byteLength(chunkManifest)>8192)throw new Error('Startup chunk manifest exceeds budget');
fs.writeFileSync(path.join(chunkDir,'manifest.json'),chunkManifest);
console.log('Independent startup delivery: '+Object.keys(chunkAssets).length+' public assets');
// An isolated, credential-free recovery entry point. Install the exact static
// worker before starting any large HTML/JS transfers or optional assets.
const recoveryScript = [
  '(function(){',
  'const workerUrl = new URL("/finora-range-sw.js?v='+buildStamp+'&sw='+rangeWorkerVersion+'", location.origin).href;',
  'const workerVersion = new URL(workerUrl).searchParams.get("sw");',
  'const status = document.getElementById("status");',
  'const retry = document.getElementById("retry");',
  'const sw = navigator.serviceWorker;',
  'let busy = false;',
  'async function recover(){',
  '  if(busy)return; busy=true; retry.disabled=true;',
  '  status.textContent="در حال آماده‌سازی مسیر بازیابی اتصال…";',
  '  let timer, onChange;',
  '  try{',
  '    if(!sw)throw new Error("SW_UNAVAILABLE");',
  '    const current=()=>sw.controller && sw.controller.scriptURL===workerUrl;',
  '    const controlled=new Promise(resolve=>{',
  '      onChange=()=>{if(current())resolve();};',
  '      sw.addEventListener("controllerchange",onChange);',
  '    });',
  '    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("SW_TIMEOUT")),20000);});',
  '    const registration=await Promise.race([sw.register(workerUrl,{scope:"/",updateViaCache:"none"}),timeout]);',
  '    const ready=await Promise.race([sw.ready,timeout]);',
  '    const active=ready.active||registration.active;',
  '    if(!current()){',
  '      if(!active||active.scriptURL!==workerUrl)throw new Error("SW_ACTIVE_VERSION_MISMATCH");',
  '      if(typeof MessageChannel!=="function")throw new Error("SW_MESSAGE_CHANNEL_UNAVAILABLE");',
  '      const channel=new MessageChannel();',
  '      try{',
  '        const acknowledged=new Promise((resolve,reject)=>{',
  '          channel.port1.onmessage=event=>{const data=event.data||{};if(data.type==="FINORA_CLAIM_CLIENTS"&&data.claimed===true&&data.workerVersion===workerVersion)resolve();else reject(new Error("SW_CLAIM_ACK_INVALID"));};',
  '          channel.port1.onmessageerror=()=>reject(new Error("SW_CLAIM_ACK_INVALID"));',
  '        });',
  '        active.postMessage({type:"FINORA_CLAIM_CLIENTS",workerVersion},[channel.port2]);',
  '        await Promise.race([acknowledged,timeout]);',
  '      }finally{channel.port1.close();channel.port2.close();}',
  '    }',
  '    await Promise.race([controlled,timeout]);',
  '    if(!current())throw new Error("SW_NOT_CONTROLLED");',
  '    status.textContent="اتصال آماده است؛ در حال دریافت برنامه…";',
  '    const callback=new URLSearchParams(location.hash.slice(1));',
  '    const returnSearch=callback.get("finora_return_search")||"";',
  '    const returnHash=callback.get("finora_return_hash")||"";',
  '    const returnUrl=new URL("/",location.origin);',
  '    if(returnSearch.startsWith("?"))returnUrl.search=returnSearch;',
  '    if(returnHash.startsWith("#"))returnUrl.hash=returnHash;',
  '    location.replace(returnUrl.href);',
  '  }catch(_){',
  '    status.textContent="مسیر بازیابی آماده نشد. اتصال را بررسی کنید و دوباره تلاش کنید. هیچ رمز یا اطلاعات مالی در این صفحه دریافت نمی‌شود.";',
  '    busy=false; retry.disabled=false;',
  '  }finally{clearTimeout(timer);if(sw&&onChange)sw.removeEventListener("controllerchange",onChange);}',
  '}',
  'retry.addEventListener("click",recover);',
  'recover();',
  '})();'
].join('\n');
new vm.Script(recoveryScript,{filename:'finora-recovery-inline.js'});
const recoveryHash=createHash('sha256').update(recoveryScript).digest('base64');
const recoveryStyle='body{direction:rtl;font-family:Tahoma,sans-serif;max-width:40rem;margin:10vh auto;padding:24px;line-height:2;color:#14213d;background:#f4f7fb}button{font:inherit;padding:8px 18px}';
const styleHash=createHash('sha256').update(recoveryStyle).digest('base64');
const recoveryCsp="default-src 'none'; script-src 'sha256-"+recoveryHash+"'; style-src 'sha256-"+styleHash+"'; worker-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'";
const recoveryHtml='<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="'+recoveryCsp+'"><title>بازیابی اتصال فینورا</title><style>'+recoveryStyle+'</style><main><h1>بازیابی اتصال فینورا</h1><p id="status" role="status">در حال بررسی اتصال…</p><p>این صفحه فقط فایل‌های عمومی برنامه را آماده می‌کند و اطلاعات حساب نمی‌خواهد.</p><button id="retry" type="button" disabled>تلاش دوباره</button><noscript>برای بازیابی اتصال باید JavaScript فعال باشد.</noscript></main><script>'+recoveryScript+'</script></html>';
if(Buffer.byteLength(recoveryHtml)>8192)throw new Error('Recovery entry exceeds small-document budget');
fs.writeFileSync(path.join(out,'recovery.html'),recoveryHtml);
console.log('Pages build stamp: '+buildStamp);
console.log('Range recovery manifest: '+rangePaths.length+' static paths');
console.log(`Pages artifact built: ${handlers.length} static + ${dynamicHandlers} runtime inline handlers externalized; diag.html intentionally excluded.`);
