import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, resolve, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

// Tests the real build against a local fixture-only HTTP server. No external account or production writes.
const dist=resolve('dist'), logs=[], writes=[];
let recoveryDist;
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
    const recovery=url.pathname.startsWith('/p4-recovery/');
    const demo=url.pathname.startsWith('/synthetic-demo/');
    const root=recovery?recoveryDist:demo?resolve('demo/dist'):dist;
    if(!root){res.writeHead(404).end();return;}
    const pathname=recovery?url.pathname.slice('/p4-recovery'.length):demo?url.pathname.slice('/synthetic-demo'.length):url.pathname;
    let path=resolve(root,'.'+decodeURIComponent(pathname));
    if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}
    if(pathname==='/'||(!recovery&&pathname==='/assessment'))path=join(root,'index.html');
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
  recoveryDist=join(dir,'recovery-dist');
  await build({configFile:false,root:resolve('tests/fixtures/p4-recovery'),base:'/p4-recovery/',envPrefix:[],plugins:[react()],build:{outDir:recoveryDist,emptyOutDir:true}});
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
  for(const width of [320,360,390,430,768,1366]){
    await call('Emulation.setDeviceMetricsOverride',{width,height:width<600?844:900,deviceScaleFactor:1,mobile:width<600});
    await call('Page.navigate',{url:url+'/'});
    await wait('location.pathname==="/" && !!document.querySelector("a[href=\\"/assessment\\"]")','assessment link');
    await ready();
    await evaluate('document.fonts.ready.then(()=>true)');
    const homeOverflow=await evaluate('Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-innerWidth');
    assert.ok(homeOverflow<=2,'Homepage overflows viewport by '+homeOverflow+'px at '+width);
    if (width <= 780) {
      const hero = await evaluate(`(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect()
        const art = rect('.hero-visual img')
        return {
          centered: Math.abs(art.left + art.width / 2 - document.documentElement.clientWidth / 2) <= 2,
          titleClear: rect('.hero h1').bottom < art.top,
          captionClear: rect('.hero .intro').top >= art.bottom,
          actionVisible: rect('.hero-actions a').bottom <= innerHeight
        }
      })()`)
      for (const [check, passed] of Object.entries(hero)) assert.ok(passed, 'Hero '+check+' at '+width)
    }
    if (width === 320 || width === 1366) {
      if (await evaluate('!!document.querySelector(".mobile-menu-toggle")?.getClientRects().length')) {
        await evaluate('document.querySelector(".mobile-menu-toggle").click()');
      }
      await click('Account','a');
      await wait(contains('Continue as a guest'),'account unavailable fallback');
      assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 2'),'Account overflow at '+width);
      assert.equal(await evaluate('!!document.querySelector("input[type=password]")'),false);
      await click('Begin camera assessment');
      await wait('!!document.querySelector(".p3-pick-first select")','guest enters fresh intake');
      assert.equal(await evaluate('!!document.querySelector("video")'),false);
      await call('Page.navigate',{url:url+'/'});
      await wait('location.pathname==="/" && !!document.querySelector(".hero-actions")','home after account');
    }
    await click('Start assessment','a');
    await wait('!!document.querySelector(".p3-pick-first select")','direct exercise picker');
    assert.ok(await evaluate('document.querySelector(".p3-pick-first select").getBoundingClientRect().bottom < innerHeight'));
    assert.ok(await evaluate(`(() => {
      const picker = document.querySelector('.p3-pick-first select').getBoundingClientRect()
      return picker.left >= 0 && picker.right <= innerWidth && picker.height >= 44
    })()`), 'Exercise picker needs a full touch target at '+width);
    await evaluate(`(() => {
      const select = document.querySelector('select[aria-label="Coaching language"]');
      select.value = 'es'; select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait(contains('Idioma de Mandy'),'Spanish coaching selected');
    await call('Page.navigate',{url:url+'/assessment'});
    await wait(contains('How assessment works'),'assessment overview');
    await wait(`document.querySelector('select[aria-label="Coaching language"]')?.value === 'es'`,'saved coaching language');
    await evaluate(`(() => {
      const select = document.querySelector('select[aria-label="Coaching language"]');
      select.value = 'en'; select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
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
    assert.ok(await evaluate(`(() => {
      const label = document.querySelector('.p3-auto-end')
      function luminance(color) {
        const rgb = color.match(/\\d+/g).slice(0,3).map(channel => Number(channel)/255)
        return rgb.reduce((sum,c,i) => sum+[.2126,.7152,.0722][i]*(c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4),0)
      }
      const bg = luminance(getComputedStyle(label).backgroundColor)
      return [label,label.querySelector('strong')].every(el => {
        const fg = luminance(getComputedStyle(el).color)
        return (Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05) >= 4.5
      })
    })()`), 'Auto-stop text contrast at '+width);
    if (width === 1366) {
      // Reject locally before any camera request can leave the fixture.
      await evaluate(`Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true, value: async () => { throw new DOMException('Fixture denial', 'NotAllowedError') }
      }); true`);
      await click('Manual camera preview');
      await wait(contains('Camera permission denied'),'permission denial');
      await wait(contains('Retry camera'),'recoverable camera denial');
      await call('Page.navigate',{url:url+'/assessment?start=1'});
      await wait(contains('Competitive sport'),'athlete intake');
      await click('Competitive sport');
      await wait('[...document.querySelectorAll("button[aria-pressed=true]")].some(b=>b.textContent.includes("Competitive sport"))','athlete selected');
      await click('Next: Injuries');
      await click('Chest pain or pressure','label');
      await click('View Safety Stop');
      await wait(contains('Stop the assessment'),'urgent screening decision');
      assert.equal(await evaluate(contains('Continue to camera')),false);
      assert.equal(await evaluate('!!document.querySelector("video")'),false);
      console.log('Camera denial and athlete urgent stop passed.');
    }
    console.log('Assessment entry passed at '+width+'px');
  }
  // A fresh route must not restore the previous screening or camera.
  await click('End session in this tab');
  await wait(contains('Session ended'),'explicit session stop');
  await click('Return to assessment overview','a');
  await wait(contains('How assessment works'),'restart at overview');
  assert.equal(await evaluate('!!document.querySelector("video")'),false);

  // Hold the response body even if the component cancels its network request.
  for (const reason of ['stop','consent','symptoms','revision','expiry']) {
    await call('Page.navigate',{url:url+'/p4-recovery/?delayed-'+reason});
    await wait(contains('Fixture-only guidance'),'session boundary fixture');
    await click('Check practice options');
    await wait(contains('Test practice option'),'practice loaded before revocation');
    await evaluate(`(() => {
      const request=window.fetch;
      window.fetch=async (input,init)=>{
        const response=await request(input,init);
        if(input==='/api/voice/chat'){
          const parse=response.json.bind(response);
          response.json=async()=>{
            const body=await parse();
            await new Promise(resolve=>{window.releaseText=resolve});
            window.textDelivered=true;
            return body;
          };
          window.chatSignal=init.signal;
        }
        return response;
      };
    })()`);
    await click('Why was my knee flagged?');
    await wait('!!window.releaseText','pending answer');
    if (reason==='stop') await click('End session in this tab');
    else await evaluate(`window.dispatchEvent(new CustomEvent('safemove:session-invalidated',{detail:'${reason}'}))`);
    await wait(contains('Session ended'),'safety invalidation '+reason);
    assert.ok(await evaluate('window.chatSignal.aborted'),'chat still active after '+reason);
    await evaluate('window.releaseText();true');
    await wait('window.textDelivered','late text released');
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    for(const text of ['First fixture answer','Test practice option','Fixture-only guidance']){
      assert.equal(await evaluate(contains(text)),false,'Stale content after '+reason);
    }
    assert.equal(await evaluate('!!document.querySelector(".p4-chat,.p4-voice")'),false);
  }
  await call('Page.navigate',{url:url+'/p4-recovery/?withdraw'});
  await wait(contains('Fixture-only guidance'),'pending audio fixture');
  await click('Why was my knee flagged?');
  await wait(contains('First fixture answer'),'pending speech context');
  await click('Enable spoken guidance','label');
  await click('Listen to account guidance');
  await wait('window.__p4fixture.hasPendingSpeech()','audio pending before withdrawal');
  await evaluate("window.dispatchEvent(new CustomEvent('safemove:session-invalidated',{detail:'consent'}));window.__p4fixture.releaseSpeech();true");
  await wait(contains('Session ended'),'consent withdrawal');
  await sleep(150);
  assert.equal(await evaluate('window.__p4fixture.playbacks()'),0,'Late speech after consent withdrawal');
  await call('Page.navigate',{url:url+'/p4-recovery/?playback'});
  await wait(contains('Fixture-only guidance'),'active audio fixture');
  await evaluate('window.pauses=0;HTMLMediaElement.prototype.pause=()=>{window.pauses++};true');
  await click('Enable spoken guidance','label');
  await click('Listen to account guidance');
  await wait(contains('Pause audio'),'playing before page suspension');
  await evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))");
  await wait(contains('Session ended'),'cached page invalidated');
  assert.ok(await evaluate('window.pauses>0'),'Playing audio was not paused');
  console.log('Session stop, late text, practice removal, pending speech and cached page checks passed.');

  // Exercise P4's real rendered component against in-page, credential-free fixtures.
  await call('Page.navigate',{url:url+'/p4-recovery/'});
  await wait(contains('Fixture-only guidance'),'coaching fixture ready');
  await click('Explain my results');
  await wait(contains('Explanation from the fixture'),'explanation response');
  await click('Check practice options');
  await wait(contains('Test practice option'),'practice response');
  await click('Refresh coaching');
  await wait(contains('Fixture-only guidance'),'combined response');
  await click('Why was my knee flagged?');
  await wait(contains('First fixture answer'),'first conversation');
  await click('Enable spoken guidance','label');
  await click('Listen to account guidance');
  await wait('window.__p4fixture.hasPendingSpeech()','held speech response');
  await click('What should I improve?');
  await wait(contains('Reconnect coaching'),'chat 404 recovery');
  assert.equal(await evaluate(contains('First fixture answer')),false,'Expired answer remains visible');
  assert.equal(await evaluate(contains('Fixture visual safety notice')),true,'Visual safety notice lost');
  assert.equal(await evaluate('document.querySelector(".p4-chat-prompts button").disabled'),true);
  assert.equal(await evaluate('document.querySelector("button[aria-label=\\"Toggle coaching language\\"]").disabled'),true);
  await evaluate('window.__p4fixture.releaseSpeech();true');
  await sleep(150);
  assert.equal(await evaluate('window.__p4fixture.playbacks()'),0,'Stale audio played');
  assert.equal(await evaluate(contains('Stale fixture audio')),false);
  const before=await evaluate('window.__p4fixture.calls.filter(c=>c.path==="/api/voice/chat").length');
  await click('Refresh current safety');
  await wait(contains('Safety refreshed. Ask a new question'),'explicit safety refresh');
  assert.equal(await evaluate('window.__p4fixture.calls.filter(c=>c.path==="/api/voice/chat").length'),before,'Automatic replay on recovery');
  assert.equal(await evaluate('document.querySelector(".p4-voice input").disabled'),true,'Movement speech unlocked before new turn');
  await click('Why was my knee flagged?');
  await wait(contains('New fixture answer'),'new conversation');
  const sent=await evaluate('window.__p4fixture.calls.filter(c=>c.path==="/api/voice/chat").map(c=>c.body)');
  assert.equal(sent.length,3);assert.ok(sent[0].context);assert.ok(sent[1].conversation_id);assert.ok(sent[2].context);assert.equal(sent[2].conversation_id,undefined);
  await click('Enable spoken guidance','label');
  await click('Listen to account guidance');
  await wait(contains('Reconnect coaching'),'speech 404 recovery');
  assert.equal(await evaluate(contains('New fixture answer')),false);
  const spoken=await evaluate('window.__p4fixture.calls.filter(c=>c.path==="/api/voice/speak").map(c=>c.body)');
  assert.equal(spoken.length,2);assert.notEqual(spoken[0].conversation_id,spoken[1].conversation_id);assert.equal(spoken[0].safety_intake,undefined);assert.equal(spoken[1].safety_intake,undefined);
  await evaluate('window.__p4fixture.setUrgent();true');
  await click('Refresh current safety');
  await wait(contains('Fixture urgent visual restriction'),'urgent recovery hold');
  assert.equal(await evaluate('document.querySelector(".p4-chat")===null'),true,'Chat remained available after urgent hold');
  assert.equal(await evaluate('window.__p4fixture.playbacks()'),0);
  await call('Page.navigate',{url:url+'/p4-recovery/?urgent-cue'});
  await wait(contains('Fixture-only guidance'),'fresh recovery fixture');
  await evaluate('window.dispatchEvent(new CustomEvent("safemove:voice-cue",{detail:{priority:"urgent"}}))');
  await wait(contains('An urgent safety cue interrupted guidance'),'urgent cue stops the whole session');
  assert.equal(await evaluate('document.querySelector(".p4-chat")===null'),true);
  console.log('P4 rendered conversation expiry, speech expiry, stale audio and urgent recovery checks passed.');
  await call('Page.navigate',{url:url+'/p4-recovery/?progress-hold'});
  await wait(contains('Fixture-only guidance'),'coaching beside progress');
  await wait(contains('Account data loaded'),'current progress fixture');
  await evaluate('window.__p4fixture.setUrgent();true');
  await click('Refresh progress');
  await wait(contains('Progress fixture urgent restriction'),'progress alert propagates to shared hold');
  assert.equal(await evaluate('document.querySelector(".p4-chat")===null'),true,'Chat remains visible after verified progress hold');
  assert.equal(await evaluate('document.querySelector(".p4-voice")===null'),true,'Voice remains visible after verified progress hold');
  console.log('P4 cross-panel current progress safety hold passed.');
  await call('Page.navigate',{url:url+'/p4-recovery/?playback'});
  await wait(contains('Fixture-only guidance'),'playback fixture');
  await click('Enable spoken guidance','label');
  await click('Listen to account guidance');
  await wait(contains('Pause audio'),'audio ready');
  await click('Pause audio');
  await wait(contains('Resume audio'),'audio paused');
  await click('Resume audio');
  await wait('window.__p4fixture.playbacks()===2','audio resumed');
  await click('Stop audio');
  await wait('!'+contains('Pause audio'),'audio stopped');
  // Voice-only withdrawal must leave current visual guidance available.
  await call('Page.navigate',{url:url+'/p4-recovery/?voice-opt-out'});
  await wait(contains('Fixture-only guidance'),'voice opt-out fixture');
  await click('Why was my knee flagged?');
  await wait(contains('First fixture answer'),'voice opt-out context');
  await click('Enable spoken guidance','label');
  await click('Listen to account guidance');
  await wait('window.__p4fixture.hasPendingSpeech()','pending voice opt-out');
  await click('Enable spoken guidance','label');
  await evaluate('window.__p4fixture.releaseSpeech();true');
  await sleep(150);
  assert.equal(await evaluate('window.__p4fixture.playbacks()'),0,'Opt-out permitted late playback');
  assert.equal(await evaluate(contains('Stale fixture audio')),false);
  assert.equal(await evaluate(contains('First fixture answer')),true);
  assert.equal(await evaluate('document.querySelector("#p4-voice-opt-in").checked'),false);
  await call('Page.navigate',{url:url+'/p4-recovery/?playback'});
  await wait(contains('Fixture-only guidance'),'voice opt-out during playback');
  await evaluate('window.pauses=0;HTMLMediaElement.prototype.pause=()=>{window.pauses++};true');
  await click('Enable spoken guidance','label');
  await click('Listen to account guidance');
  await wait(contains('Pause audio'),'active voice opt-out');
  await click('Enable spoken guidance','label');
  await wait('window.pauses>0','playing clip stopped after opt-out');
  assert.equal(await evaluate(contains('Fixture-only guidance')),true);
  assert.equal(await evaluate('window.__p4fixture.playbacks()'),1);
  console.log('Voice opt-out cleared pending and active audio while preserving text.');
  await call('Page.navigate',{url:url+'/p4-recovery/?research'});
  await wait(contains('Synthetic research preview'),'research label');
  for (const [movement,phase] of Object.entries({lunge:'Lowering',jump:'Stabilization',running:'Estimated swing',deadlift:'Lockout',squat:'Bottom'})) {
    await evaluate(`(()=>{const s=document.querySelector('select');s.value='${movement}';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
    await wait(contains(phase),movement+' protocol');
  }
  await wait(contains('Withheld · Tracking gap'),'forecast abstention');
  if (existsSync(resolve('demo/dist/index.html'))) {
    await call('Page.navigate',{url:url+'/synthetic-demo/'});
    await wait(contains('Synthetic Demonstration — Not a Clinical Assessment.'),'demo banner');
    for (const [value,label] of Object.entries({
      low:'below the acceptance threshold',
      missing:'contains no supported findings',
      hold:'Safety restriction active',
      offline:'Provider unavailable. The demo can show reviewed fixture text.',
    })) {
      await evaluate(`(()=>{const s=document.querySelector('section[aria-label="Assessment outcomes"] select');s.value='${value}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await wait(contains(label),'demo '+value);
    }
    await click('Stop session');
    await wait(contains('Results and guidance cleared'),'demo stop');
    assert.equal(await evaluate(contains('Synthetic research preview')),false);
    await click('Start fresh synthetic session');
    await wait(contains('Fixture score 82.5'),'fresh fixture');
    console.log('Standalone synthetic demo checks passed.');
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
