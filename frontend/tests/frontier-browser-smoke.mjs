import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, resolve, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

// Tests the real build against a local fixture-only HTTP server. No external account or production writes.
const dist=resolve('dist'), logs=[], writes=[];
const mime={'.html':'text/html;charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.woff':'font/woff','.woff2':'font/woff2','.ico':'image/x-icon','.wasm':'application/wasm','.json':'application/json'};
const fixtures={
  '/health':{status:'healthy',service:'safemove-api'},
  '/api/info':{name:'SafeMove',tagline:'Predict. Prevent. Perform.',movements:['Squat','Lunge','Running','Jump','Deadlift'],integrations:{adaption_ai:'available',elevenlabs:'degraded',supabase:'pending'}},
  '/api/account/status':{configured:false},
};
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  if(req.method!=='GET'&&req.method!=='HEAD'){writes.push(req.method+' '+url.pathname);res.writeHead(405).end();return;}
  if(Object.hasOwn(fixtures,url.pathname)){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(fixtures[url.pathname]));return;}
  if(url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
  try {
    let path=resolve(dist,'.'+decodeURIComponent(url.pathname));
    if(path!==dist&&!path.startsWith(dist+sep)){res.writeHead(403).end();return;}
    if(url.pathname==='/'||url.pathname==='/assessment')path=join(dist,'index.html');
    if(!(await stat(path)).isFile()){res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':mime[extname(path)]??'application/octet-stream'}).end(await readFile(path));
  }catch{res.writeHead(404).end();}
});
await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
const url='http://127.0.0.1:'+server.address().port;
const dir=await mkdtemp(join(tmpdir(),'frontier-ci-'));
const executable=process.env.CHROME_BIN||['/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/opt/google/chrome/chrome'].find(p=>existsSync(p));
let chrome, socket;
try {
  assert.ok(executable,'The browser smoke test requires Chrome or Chromium');
  chrome=spawn(executable,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+dir,'--no-first-run','about:blank'],{stdio:['ignore','ignore','pipe']});
  chrome.stderr.on('data',b=>{if(logs.length<100)logs.push(String(b));});
  // A cold hosted runner can take over ten seconds to launch Chrome.
  const deadline = Date.now() + 45000;
  let page;
  while (Date.now() < deadline && chrome.exitCode === null && !chrome.signalCode) {
    try {
      const port = Number((await readFile(join(dir,'DevToolsActivePort'),'utf8')).split('\n')[0]);
      if (port) {
        const targets = await (await fetch('http://127.0.0.1:'+port+'/json/list', {
          signal: AbortSignal.timeout(2000),
        })).json();
        page = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) break;
      }
    } catch {
      // The port file can appear before Chrome accepts connections.
    }
    await sleep(100);
  }
  assert.ok(page, 'Chrome did not expose a page target before the startup deadline');
  socket=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok,fail)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',fail,{once:true});});
  const pending=new Map(), errors=[], posts=[];
  let seq=0;
  socket.addEventListener('message',e=>{
    const data=JSON.parse(String(e.data));
    if(data.id&&pending.has(data.id)){const p=pending.get(data.id);pending.delete(data.id);clearTimeout(p.timer);if(data.error)p.fail(new Error(data.error.message));else p.ok(data.result);}
    if(data.method==='Runtime.exceptionThrown')errors.push(data.params.exceptionDetails.exception?.description||data.params.exceptionDetails.text);
    if(data.method==='Network.requestWillBeSent'&&data.params.request.method==='POST')posts.push(data.params.request.url);
  });
  function call(method,params={}){return new Promise((ok,fail)=>{
    const id=++seq;const timer=setTimeout(()=>{pending.delete(id);fail(new Error('CDP timeout: '+method));},10000);
    pending.set(id,{ok,fail,timer});socket.send(JSON.stringify({id,method,params}));
  });}
  async function evaluate(expression){
    const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  }
  async function wait(expression,label){
    for(let i=0;i<120;i++){try{if(await evaluate(expression))return;}catch{}await sleep(100);}
    let diagnostic='';try{diagnostic=await evaluate('document.body?.innerText.slice(0,1800)');}catch{};
    throw Error('Timed out: '+label+'; rendered content: '+diagnostic);
  }
  async function click(label,selector='button'){
    const clicked=await evaluate('(()=>{const e=[...document.querySelectorAll('+JSON.stringify(selector)+')].find(e=>e.textContent.trim().includes('+JSON.stringify(label)+')&&e.getClientRects().length);if(!e||e.disabled)return false;e.click();return true;})()');
    assert.ok(clicked,'Could not click: '+label);
  }
  const contains=text=>'document.body?.innerText.toLowerCase().includes('+JSON.stringify(text.toLowerCase())+')';
  const ready=()=>wait('document.querySelector("h1") && document.readyState!=="loading"','rendered heading');
  await call('Runtime.enable');await call('Page.enable');await call('Network.enable');
  await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  for(const width of [360,390,430,768,1366]){
    await call('Emulation.setDeviceMetricsOverride',{width,height:width<600?844:900,deviceScaleFactor:1,mobile:width<600});
    await call('Page.navigate',{url:url+'/'});
    await wait('location.pathname==="/" && !!document.querySelector("a[href=\\"/assessment\\"]")','assessment link');
    await ready();
    await evaluate('document.fonts.ready.then(()=>true)');
    const homeOverflow=await evaluate('Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-innerWidth');
    assert.ok(homeOverflow<=2,'Homepage overflows viewport by '+homeOverflow+'px at '+width);
    await click('Open assessment','a');
    await wait(contains('How assessment works'),'assessment overview');
    await click('Service status','summary');
    await wait(contains('Measurement API'),'service details');
    await wait(contains('Limited service'),'degraded voice status');
    await wait(contains('Available'),'available coaching status');
    await evaluate('document.fonts.ready.then(()=>true)');
    const overflow=await evaluate('document.documentElement.scrollWidth-innerWidth');
    assert.ok(overflow<=2,'Overview overflows at '+width);
    await click('Camera setup');
    await wait(contains('Choose your setup'),'camera setup');
    await click('Bodyweight Squat');
    await wait(contains('Continue to safety screening'),'camera guide');
    assert.equal(await evaluate('document.querySelector(".p3-nav button:nth-child(5)").disabled'),true);
    await click('Continue to safety screening');
    await wait(contains('Set up your assessment'),'onboarding');
    assert.equal(await evaluate('document.querySelector(".p3-pick-first select").value'),'squat');
    await click('Next: Injuries');
    await click('I reviewed every urgent','label');
    await click('Next: Consent');
    await click('I confirm I have reviewed','label');
    await click('Run Safety Screening');
    await wait(contains('Continue to camera'),'selected exercise shortcut');
    await click('Continue to camera');
    await wait(contains('Start hands-free'),'hands-free option');
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 2'),'Camera overflow at '+width);
    console.log('Assessment entry passed at '+width+'px');
  }
  assert.deepEqual(writes,[],'Fixture server received an unexpected write');
  assert.deepEqual(posts,[],'Navigation attempted a POST');
  assert.deepEqual(errors,[],'Unexpected browser runtime exceptions');
  console.log('Frontier browser smoke checks passed.');
}catch(error){console.error('Browser diagnostics:',logs.slice(-12).join('\n'));throw error;}
finally{
  socket?.close();
  if(chrome&&!chrome.killed)chrome.kill('SIGTERM');
  await new Promise(ok=>server.close(ok));
  await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100}).catch(()=>{});
}
