import { useState } from 'react';
import { ArrowRight, Activity, ShieldAlert, ScanLine } from 'lucide-react';

const examples = [
  { name: 'Baseline', angles: [88, 91, 94], pain: 0, caption: 'Three example squat repetitions with a small change in projected knee angle.' },
  { name: 'Movement change', angles: [88, 98, 104], pain: 0, caption: 'The example shows a larger change across repetitions. A change is not a diagnosis or a validated injury threshold.' },
  { name: 'Follow-up', angles: [89, 90, 91], pain: 3, caption: 'The example movement looks more consistent, but reported discomfort has increased. The safety signal takes precedence.' },
] as const;

function Pose({ angle, color, dashed = false }: { angle: number; color: string; dashed?: boolean }) {
  // Deliberately schematic geometry for the labelled example, not captured landmarks.
  const rad = angle*Math.PI/180;
  const knee = [155,155], ankle = [155,215];
  const hip = [knee[0]-60*Math.sin(rad),knee[1]+60*Math.cos(rad)];
  const shoulder = [hip[0]+25,hip[1]-60];
  return <g stroke={color} strokeWidth={5} fill="none" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dashed?'7 6':undefined}>
    <path d={`M ${ankle[0]+24} ${ankle[1]} L ${ankle.join(' ')} L ${knee.join(' ')} L ${hip.join(' ')} L ${shoulder.join(' ')} L ${shoulder[0]+35} ${shoulder[1]+20}`}/>
    <circle cx={shoulder[0]+7} cy={shoulder[1]-16} r={11}/>
    {[knee,hip,ankle].map((point,i)=><circle key={i} cx={point[0]} cy={point[1]} r={5} fill={color}/>)}
  </g>;
}

export function JudgeWalkthrough({ onStart,onBack }: { onStart: () => void; onBack: () => void }) {
  const [step,setStep] = useState(0);
  const [rep,setRep] = useState(2);
  const [poorTracking,setPoorTracking] = useState(false);
  const current = examples[step];
  const blocked = current.pain > 0 || poorTracking;
  return <section className="p3-screen p3-judge" aria-labelledby="judge-heading">
    <header className="p3-screen-head"><div><span className="p3-cap p3-gold">Interactive field case · synthetic</span><h1 id="judge-heading">Beyond the skeleton.</h1><p>See why movement changes and reported symptoms must be considered together.</p></div></header>
    <button type="button" className="p3-btn p3-case-back" onClick={onBack}>← Assessment overview</button>
    <p className="p3-judge-disclosure"><strong>Illustrative demonstration.</strong> All angles, poses and symptom values below are invented for explanation. No camera, account, external AI or medical prediction is used. Nothing is saved.</p>
    <div className="p3-judge-grid">
      <section className="p3-panel p3-paper p4-dossier-body">
        <div className="p4-section-head"><h2>Case replay</h2><span className="p4-chat-kicker">Schematic · not a capture</span></div>
        <div className="p3-judge-tabs" aria-label="Example case stages">{examples.map((item,i)=><button className="p3-btn" type="button" key={item.name} aria-pressed={step===i} onClick={()=>{setStep(i);setRep(2);}}>{item.name}</button>)}</div>
        <svg className="p3-judge-pose" viewBox="0 0 280 250" role="img" aria-label={poorTracking?'Example pose withheld for insufficient evidence':'Illustrative overlay of baseline and selected repetition'}>
          <g stroke="#594b3d" opacity=".45">{[30,70,110,150,190,230].map(y=><path key={y} d={`M0 ${y} H280`}/>)}{[20,60,100,140,180,220,260].map(x=><path key={x} d={`M${x} 0 V250`}/>)}</g>
          {!poorTracking && <><Pose angle={examples[0].angles[rep]} color="#d5ba90" dashed/><Pose angle={current.angles[rep]} color="#ff7160"/></>}
          {poorTracking && <text x="140" y="125" fill="#f4e8d0" textAnchor="middle" fontSize="13">Evidence unavailable</text>}
        </svg>
        <p className="p4-note">Dashed: example baseline · Red: selected example. Knee angle is an illustrative 2D measurement.</p>
        <div className="p3-judge-tabs">{current.angles.map((angle,i)=><button key={i} type="button" className="p3-btn" aria-pressed={rep===i} onClick={()=>setRep(i)}>Rep {i+1} · {poorTracking?'—':angle+'°'}</button>)}</div>
        <label className="p3-check"><input type="checkbox" checked={poorTracking} onChange={event=>setPoorTracking(event.target.checked)}/> Simulate insufficient tracking</label>
      </section>
      <section className="p3-panel p3-paper p4-dossier-body">
        <span className="p4-chat-kicker">Explainable observations</span><h2>{current.name}</h2>
        <p>{poorTracking ? 'The movement measurements are withheld in this scenario because the example tracking is insufficient.' : current.caption}</p>
        <dl className="p4-metrics"><div><dt>Angle range</dt><dd>{poorTracking?'—':Math.max(...current.angles)-Math.min(...current.angles)+'°'}</dd></div><div><dt>Discomfort</dt><dd>{current.pain}/10</dd></div><div><dt>Evidence</dt><dd>{poorTracking?'Missing':'Example'}</dd></div></dl>
        <div className={blocked?'p3-callout danger':'p3-callout'} role="status">
          <h3>{current.pain>0?'Symptoms override movement scores':poorTracking?'Abstain: evidence insufficient':'Observation, not a clearance'}</h3>
          <p>{current.pain>0?'In this example, physical assessment and actionable practice guidance are withheld pending a fresh safety review.':poorTracking?'No movement interpretation is supplied when the necessary evidence is unavailable.':'A measured change can prompt a review of the recording. The example does not establish injury risk or recommend exercise.'}</p>
        </div>
        <p className="p4-note">Live personalized recommendations, forecasting and saved progress require trusted analysis and a working account service. This walkthrough does not simulate a successful provider call.</p>
        <button className="p3-btn primary" type="button" onClick={()=>{setStep((step+1)%examples.length);setRep(2);}}>{step===examples.length-1?'Restart example':'Next case stage'} <ArrowRight size={16}/></button>
      </section>
    </div>
    <section className="p3-panel p3-paper p4-dossier-body">
      <h2>From observation to action</h2><div className="p3-judge-flow">
        <div><ScanLine size={22}/><strong>Capture</strong><p>Live, on-device landmark tracking with server 2D measurements.</p></div>
        <div><Activity size={22}/><strong>Compare</strong><p>Inspect real repetitions and differences. Missing measurements stay missing.</p></div>
        <div><ShieldAlert size={22}/><strong>Screen</strong><p>Safety and symptoms take priority over apparent improvement.</p></div>
      </div><button className="p3-btn primary" type="button" onClick={onStart}>Start real safety screening <ArrowRight size={16}/></button>
    </section>
  </section>;
}
