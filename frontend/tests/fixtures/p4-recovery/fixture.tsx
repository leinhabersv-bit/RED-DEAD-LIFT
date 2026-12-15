import { SessionBoundary } from '../../../src/SessionBoundary.tsx';
import { ResearchPreview } from './ResearchPreview.tsx';
import { useCallback,useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CoachingPanel } from '../../../src/features/coaching/CoachingPanel.tsx';
import { ProgressPanel } from '../../../src/features/dashboard/ProgressPanel.tsx';
import '../../../src/features/assessment/frontier-assessment.css';

// Test-only: the build is emitted to a temporary directory, never the application dist.
// All /api requests are intercepted in this page. No external account, provider or camera.
const ids=['c125e8bd-dcf5-4b9e-82f0-a287f7e7d1db','882ba403-b711-4c25-8f21-235da4c673ab'];
const reference={session_id:'b51cd283-af92-4c9c-8bdc-11409c60d0d4',safety_decision_id:'caae9726-4a37-4e4c-9a42-2ce9bfa3b22b',analysis_id:'acc2d719-a736-4bc5-8fd4-048f89b93c20',data_mode:'real' as const};
const getToken=()=> 'fixture-only';
const safetyIntake={pain_level:0};
const safety={status:'eligible',allowed_movements:['squat'],restricted_movements:[]};
const envelope={safety,decision:{status:'available',movement:'squat'},visual_safety_message:'Fixture visual safety notice. Stop for discomfort.'};
const calls:{path:string;body:Record<string,unknown>}[]=[];
let fresh=0,urgent=false,playbacks=0,release:(()=>void)|null=null;
if (location.search === '?playback') {
  // Isolate playback controls from the browser codec and audio hardware.
  window.Audio = class extends Audio { constructor() { super(); } };
}
const audioPlay=HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play=function(){playbacks++;return Promise.resolve();};
const originalFetch=window.fetch.bind(window);
function json(body:unknown,status=200){return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});}
window.fetch=async(input,init)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
  if(!url.pathname.startsWith('/api/'))return originalFetch(input,init);
  const path=url.pathname,body=JSON.parse(typeof init?.body==='string'?init.body:'{}') as Record<string,unknown>;
  calls.push({path,body});
  if(path==='/api/coach/recommend')return json({...envelope,source:'safe_gate',summary:'Fixture-only guidance',recommendations:[],explanations:[]});
  if(path==='/api/coach/explain')return json({...envelope,source:'safe_gate',summary:'Explanation from the fixture',explanations:[]});
  if(path==='/api/recommendations')return json({...envelope,recommendations:[{
    practice_name:'Test practice option',observation:'Observed change',focus:'Control',reason:'Fixture evidence',
  }]});
  if(path==='/api/voice/chat'){
    if(body.conversation_id)return json({detail:'Conversation unavailable. Start a new conversation with a fresh safety intake.'},404);
    const index=Math.min(fresh++,ids.length-1);
    return json({...envelope,conversation_id:ids[index],status:'answered',text:index===0?'First fixture answer':'New fixture answer'});
  }
  if(path==='/api/voice/speak'){
    if(location.search==='?playback')return json({...envelope,status:'audio',text:'Test playback',audio_base64:'AAAA',media_type:'audio/mpeg'});
    if(body.conversation_id===ids[0]){
      // Intentionally deliver the result even after cancellation to exercise the stale response guard.
      await new Promise<void>(resolve=>{release=()=>{release=null;resolve();};});
      return json({...envelope,status:'audio',text:'Stale fixture audio',audio_base64:'AAAA',media_type:'audio/mpeg'});
    }
    return json({detail:'Conversation unavailable.'},404);
  }
  if(path==='/api/progress' && init?.method !== 'POST'){
    const alert={id:'caae9726-4a37-4e4c-9a42-2ce9bfa3b22b',severity:'urgent',message:'Progress fixture urgent restriction. Seek urgent medical review.',action:'Pause assessment.'};
    return json({assessments:[],movement_trends:[],alerts:{alerts:[alert],current_alert_ids:urgent?[alert.id]:[],highest_current_severity:urgent?'urgent':null},pain_trends:{trends:[]},dual_verification:{movement_improved_with_symptom_alert:false}});
  }
  if(path==='/api/alerts'){
    const alert={id:'caae9726-4a37-4e4c-9a42-2ce9bfa3b22b',severity:'urgent',message:'Progress fixture urgent restriction. Seek urgent medical review.',action:'Pause assessment.'};
    return json({alerts:[alert],current_alert_ids:urgent?[alert.id]:[],highest_current_severity:urgent?'urgent':null});
  }
  if(path==='/api/pain/trends')return json({trends:[]});
  if(path==='/api/safety/check'){
    return json(urgent?{...safety,status:'urgent',allowed_movements:[],restricted_movements:['squat'],escalation_message:'Fixture urgent visual restriction. Seek urgent medical review.'}:safety);
  }
  return json({detail:'Unimplemented fixture endpoint'},404);
};
Object.assign(window,{__p4fixture:{calls,hasPendingSpeech:()=>Boolean(release),releaseSpeech:()=>release?.(),playbacks:()=>playbacks,setUrgent:()=>{urgent=true;}}});
window.addEventListener('pagehide',()=>{HTMLMediaElement.prototype.play=audioPlay;});
export function Fixture(){
  const [hold,setHold]=useState('');
  const onHold=useCallback((message?:string)=>setHold(message||'Safety paused'),[]);
  const withProgress=new URLSearchParams(location.search).has('progress-hold');
  return <main className="p3-root"><h1>Test-only recovery</h1>{hold?<p role="alert">{hold}</p>:<><CoachingPanel assessmentId="fixture" sessionId="fixture" movement="squat" getToken={getToken} safetyIntake={safetyIntake} trustedReference={reference} onTrustedHold={onHold} localEvidence={{en:'Fixture measurement summary.',es:'Resumen de prueba.'}}/>{withProgress&&<ProgressPanel assessmentId="fixture" sessionId="fixture" movement="squat" getToken={getToken} onSafetyHold={onHold}/>}</>}</main>;
}
createRoot(document.getElementById('root')!).render(location.search==='?research' ? <ResearchPreview/> : <SessionBoundary><Fixture/></SessionBoundary>);
