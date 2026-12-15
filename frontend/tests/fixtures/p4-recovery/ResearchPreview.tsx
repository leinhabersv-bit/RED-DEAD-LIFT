import { useState } from 'react';
import type { Movement } from '../../../src/types/contracts.ts';

type Protocol = { title: string; phases: string[]; limitation: string };
const protocols: Record<Movement, Protocol> = {
  squat: { title:'Side squat', phases:['Descent','Bottom','Ascent'], limitation:'Selected left knee only' },
  lunge: { title:'Forward lunge', phases:['Step','Lowering','Recovery'], limitation:'Verified left lead in this example only' },
  running: { title:'Treadmill', phases:['Estimated stance','Estimated swing'], limitation:'No overground inference' },
  jump: { title:'Two-foot jump', phases:['Takeoff','Flight','Landing','Stabilization'], limitation:'No paired loading evidence' },
  deadlift: { title:'Unloaded hinge', phases:['Setup','Lift','Lockout','Lowering'], limitation:'One side only' },
};
type Prediction = { ms: 200|300|500 } & ({ angle: number } | { reason: string });
const predictions: Prediction[] = [{ms:200,angle:96},{ms:300,angle:99},{ms:500,reason:'Tracking gap'}];
const samples = [
  { ms:0, left:94, right:90, hip:48 },
  { ms:100, left:92, right:89, hip:46 },
] as const;

export function ResearchPreview({ embedded = false }: { embedded?: boolean } = {}) {
  const [movement,setMovement] = useState<Movement>('squat');
  const [adjust,setAdjust] = useState(0);
  const protocol = protocols[movement];
  const current = samples[1];
  const Container = embedded ? 'section' : 'main';
  const Heading = embedded ? 'h2' : 'h1';
  return <Container style={{background:'#17120f',color:'#fff2df',padding:20,maxWidth:680,margin:'auto'}}>
    <Heading>Synthetic research preview</Heading>
    <p>Test data only · No account, prescription, live sensor or assessment.</p>
    <label>Protocol <select value={movement} onChange={e=>{setMovement(e.target.value as Movement);setAdjust(0);}}>
      {Object.entries(protocols).map(([key,item])=><option key={key} value={key}>{item.title}</option>)}
    </select></label>
    <ol>{protocol.phases.map(name=><li key={name}>{name}</li>)}</ol>
    <p>{protocol.limitation}</p>
    {movement === 'squat' ? <>
      <h2>Left knee · observed geometry</h2>
      <p>Reference v2 · Session 1 at 93° → session 2 at {current.left}° ({current.left - 93}° deviation).</p>
      <p>Bottom angles by repetition · 94°, 93°, 92°. A change in geometry cannot establish fatigue.</p>
      <h3>Forecast · uncertainty unavailable</h3>
      {predictions.map(p=><p key={p.ms}>+{p.ms} ms · {'angle' in p ? p.angle+'°' : 'Withheld · '+p.reason}</p>)}
      <label>Hypothetical change in degrees <input type="range" min="-5" max="5" value={adjust} onChange={e=>setAdjust(Number(e.target.value))}/></label>
      <p>Original {current.left}° · Hypothetical {current.left+adjust}° · No verified correction or intervention.</p>
    </> : movement === 'lunge' ? <>
      <h2>Verified pairs · front projection</h2>
      {samples.map(row=><p key={row.ms}>{row.ms} ms · Left {row.left}° / right {row.right}° · Difference {row.left-row.right}° · Hip {row.hip}% of image height</p>)}
      <p>Derived left minus right from simultaneous samples. Squat and lunge depth use different protocols and remain separate.</p>
    </> : <p>Regional comparison and forecast withheld · no compatible reference.</p>}
    <h2>Device consent off</h2>
    <p>Camera only. Heart rate, HRV, sleep, steps, workload and sync time unavailable.</p>
  </Container>;
}
