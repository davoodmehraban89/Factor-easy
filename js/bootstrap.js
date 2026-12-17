// Phase 0 startup: download extension modules concurrently, execute in original order.
// Dynamically inserted classic scripts need async=false BEFORE they are connected:
// browsers may download in parallel but preserve script execution/dependencies.
// Auth starts only once all extensions have finished loading or failed.
const FINORA_EXTENSION_SCRIPTS=[
  "js/organization-rbac.js?v=20261110-organization-read-v2",
  "js/organization-invitations.js?v=20261110-organization-read-v2",
  "js/organization-enterprise-ux.js?v=20261110-organization-read-v2",
  "js/platform-modules.js?v=20261031-workspace-recovery-v1",
  "js/office-automation.js?v=20260930-c4-v1",
  "js/request-workflow-d2.js?v=20261001-d2-v1",
  "js/request-workflow-d3b.js?v=20261001-d3b-v1",
  "js/request-workflow-d3c.js?v=20261001-d3c-v1",
  "js/request-workflow-d4a.js?v=20261002-d4a-v1",
  "js/office-rbac.js?v=20260930-slice-b-v1",
  "js/office-mature.js?v=20261001-c7-v2",
  "js/office-workflow.js?v=20261001-c8-task3-v3",
  "js/organization-shell.js?v=20261031-workspace-recovery-v1",
  "js/taxpayer-print.js?v=20261003-reference-v2"
];
const FINORA_EXTENSION_BUNDLE_URL=null;
const FINORA_ASSET_FIRST_WAIT_MS=7000;
const FINORA_ASSET_RETRY_WAIT_MS=40000;
const FINORA_ASSET_MAX_ATTEMPTS=2;
function finoraAssetName(src){return String(src||'').split('/').pop().split('?')[0];}
function finoraRetryUrl(src,attempt){
  if(attempt===1)return src;
  return src+(String(src).includes('?')?'&':'?')+'finora_retry='+attempt;
}
function finoraSetAssetProgress(src,attempt,index,total){
  const state=window.FinoraStartupStatus=window.FinoraStartupStatus||{};
  const name=finoraAssetName(src);
  state.pendingStage='APP_ASSETS';
  state.pendingAsset=name;
  state.pendingAssetAttempt=attempt;
  state.assetIndex=index;
  state.assetCount=total;
  const current=window.finoraLoginAttempts?.current?.();
  const status=document.getElementById('auth-login-status');
  if((current&&current.stage==='ENTER_APP')||(!current&&status?.dataset.state!=='error')){
    if(status){
      status.textContent='در حال دریافت اجزای نرم‌افزار ('+index+'/'+total+'): '+name+' · تلاش '+attempt+'/'+FINORA_ASSET_MAX_ATTEMPTS;
      status.dataset.state='loading';
    }
  }
}
function finoraLoadScriptOnce(src,timeoutMs){
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.async=false;
    script.dataset.finoraAsset=finoraAssetName(src);
    script.src=src;
    let complete=false;
    const finish=(error)=>{
      if(complete)return;
      complete=true;clearTimeout(timeout);
      script.onload=null;script.onerror=null;
      if(error){script.remove();reject(new Error('FINORA_ASSET_LOAD_FAILED'));}
      else resolve(src);
    };
    const timeout=setTimeout(()=>finish(true),timeoutMs);
    script.onload=()=>finish(false);
    script.onerror=()=>finish(true);
    document.head.appendChild(script);
  });
}
async function finoraLoadScript(src,index,total){
  const name=finoraAssetName(src);
  for(let attempt=1;attempt<=FINORA_ASSET_MAX_ATTEMPTS;attempt++){
    finoraSetAssetProgress(src,attempt,index,total);
    try{
      const loaded=await finoraLoadScriptOnce(finoraRetryUrl(src,attempt),attempt===1?FINORA_ASSET_FIRST_WAIT_MS:FINORA_ASSET_RETRY_WAIT_MS);
      const state=window.FinoraStartupStatus;
      state.lastLoadedAsset=name;
      if(state.lastFailedAsset===name)state.lastFailedAsset=null;
      state.pendingAsset=null;
      state.pendingAssetAttempt=0;
      return loaded;
    }catch(error){
      const state=window.FinoraStartupStatus;
      state.lastFailedAsset=name;
      state.assetRetryCount=(state.assetRetryCount||0)+1;
      if(attempt===FINORA_ASSET_MAX_ATTEMPTS)throw new Error('FINORA_ASSET_LOAD_FAILED:'+name);
    }
  }
}
// Keep third-party downloads outside the public login document's load event.
function finoraLoadWorkspaceExtras(){
  const template=document.getElementById('workspace-optional-assets');
  if(!template)return;
  const assets=document.importNode(template.content,true);
  template.remove();
  const font=assets.querySelector('#finora-optional-font');
  if(font)font.media='all';
  document.head.appendChild(assets);
}
// سنجش تفکیکی مسیر ورود: مستقل از بستهٔ افزونه‌ها بارگذاری می‌شود تا خرابی یک
// افزونه، سنجش را از کار نیندازد و قرارداد «۱۴ ماژول» بسته دست‌نخورده بماند.
function finoraLoadLoginPerf(){
  return new Promise(resolve=>{
    if(typeof window.finoraRecordLoginStage==='function')return resolve(true);
    const el=document.createElement('script');
    el.src='js/login-perf.js?v=20261210-login-perf-v1';
    el.async=false;
    el.onload=()=>resolve(true);
    el.onerror=()=>resolve(false);
    document.head.appendChild(el);
  });
}
window.addEventListener('DOMContentLoaded',async()=>{
  const started=performance.now();
  // The parser must reach DOMContentLoaded before any optional workspace bundle
  // is requested. Sequential insertion preserves the original dependency order;
  // every asset has its own bounded timeout and one retry.
  finoraLoadLoginPerf();
  const pageAssets=Array.from(document.querySelectorAll('template[data-finora-pages-asset]'))
    .map(template=>template.dataset.finoraPagesAsset).filter(Boolean);
  const extensionSources=FINORA_EXTENSION_BUNDLE_URL?[FINORA_EXTENSION_BUNDLE_URL]:FINORA_EXTENSION_SCRIPTS;
  const sources=[...pageAssets,...extensionSources];
  const failed=[];
  const state=window.FinoraStartupStatus=window.FinoraStartupStatus||{};
  state.pendingStage='APP_ASSETS';
  state.assetCount=sources.length;
  if(FINORA_EXTENSION_BUNDLE_URL||pageAssets.length){
    // Production: page chunks and the pinned extension bundle are sequential
    // because later bundles depend on declarations from earlier ones.
    for(let i=0;i<sources.length;i++){
      try{await finoraLoadScript(sources[i],i+1,sources.length);}
      catch(error){failed.push({src:sources[i],name:finoraAssetName(sources[i])});}
    }
  }else{
    // Development fallback: preserve the original ordered execution while
    // downloading the 14 independent extension files concurrently.
    const results=await Promise.allSettled(sources.map((src,i)=>finoraLoadScript(src,i+1,sources.length)));
    results.forEach((result,i)=>{if(result.status==='rejected')failed.push({src:sources[i],name:finoraAssetName(sources[i])});});
  }
  const extensionFailed=FINORA_EXTENSION_BUNDLE_URL
    ?failed.some(item=>item.src===FINORA_EXTENSION_BUNDLE_URL)
    :failed.filter(item=>FINORA_EXTENSION_SCRIPTS.includes(item.src)).length;
  const failedExtensionCount=FINORA_EXTENSION_BUNDLE_URL
    ?(extensionFailed?FINORA_EXTENSION_SCRIPTS.length:0)
    :Number(extensionFailed);
  state.blockingPagesAssetFailed=failed.some(item=>/^finora-pages-(?:foundation|business|accounting)\.js$/.test(item.name));
  Object.assign(state,{
    extensionCount:FINORA_EXTENSION_SCRIPTS.length,
    failedExtensionCount,
    failedAppAssetCount:failed.length,
    failedAssets:failed.map(item=>item.name),
    extensionBundle:!!FINORA_EXTENSION_BUNDLE_URL,
    extensionLoadMs:Math.round(performance.now()-started),
    extensionRetryEnabled:true,
    assetRetryEnabled:true,
    extensionsReady:true,
    pendingAsset:null,
    pendingAssetAttempt:0,
    pendingStage:failed.length?'APP_ASSETS':state.organizationContextReady?null:'APP_ASSETS'
  });
  // سنجش تفکیکی: پایان بارگذاری اجزا، یک مرحلهٔ مسیر ورود است.
  if(typeof window.finoraRecordLoginStage==='function')
    window.finoraRecordLoginStage('APP_ASSETS',state.extensionLoadMs||0);
  if(failed.length){
    state.lastFailedAsset=failed[failed.length-1].name;
    console.warn('Finora workspace assets unavailable; partial ERP is blocked.');
    window.finoraMarkAppAssetsFailed();
  }else{
    state.appAssetsReady=true;
    window.finoraMarkAppAssetsReady();
  }
  // Login controls remain usable even when workspace modules fail.
  if(state.authSessionChecked)state.authChecked=true;
  const current=window.finoraLoginAttempts?.current?.();
  const status=document.getElementById('auth-login-status');
  if(!current&&failed.length===0&&status?.dataset.state!=='error'){
    if(status){status.textContent='فرم ورود و اجزای محیط آماده هستند.';status.dataset.state='ready';}
  }
});
