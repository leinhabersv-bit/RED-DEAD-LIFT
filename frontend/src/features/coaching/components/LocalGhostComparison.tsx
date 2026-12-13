import { useMemo, useState } from 'react';
import { bottomPoses, compareBottomPoses, type LocalBaseline, type BottomPose } from '../../assessment/localComparison.ts';
import type { CompletedAssessment } from '../../assessment/p3Types.ts';
import type { KneeSide } from '../../assessment/repetitionEvidence.ts';

function Trace({ pose, color, dashed }: { pose: BottomPose; color: string; dashed?: boolean }) {
  const coords = pose.points.map(p=>[150+p.x*40,190+p.y*40]);
  return <g stroke={color} strokeWidth="4" fill="none" strokeLinejoin="round" strokeLinecap="round">
    <polyline points={coords.map(p=>p.join(',')).join(' ')} strokeDasharray={dashed?'7 5':undefined}/>
    {coords.map(([x,y],i)=><circle key={i} cx={x} cy={y} r={5} fill={color}/>)}
  </g>;
}

export function LocalGhostComparison({ result, baseline, onBaseline, onClear, onJump }: {
  result: CompletedAssessment; baseline: LocalBaseline | null;
  onBaseline: (value: LocalBaseline)=>void; onClear: ()=>void; onJump: (timestamp:number)=>void;
}) {
  const poses = useMemo(()=>bottomPoses(result),[result]);
  const [side,setSide]=useState<KneeSide>(() => poses.some(p=>p.side==='left') && (!baseline || baseline.poses.some(p=>p.side==='left')) ? 'left' : 'right');
  const [consent,setConsent]=useState(false);
  const [sameSetup,setSameSetup]=useState(false);
  if (result.movement!=='squat'||result.view!=='side') return null;
  const active = poses.find(p=>p.side===side);
  const earlier = baseline?.poses.find(p=>p.side===side);
  const comparison = active&&earlier ? compareBottomPoses(earlier,active):null;
  return <section className="p3-panel p3-paper p4-dossier-body p3-ghost-local" aria-label="Local Ghost-Fit comparison">
    <div><span className="p4-chat-kicker">Ghost-Fit · two captured poses</span><h2>Compare your own movement</h2><p>Compare the bottom of the first continuously measured repetition in each capture. No ideal pose or corrective instruction is generated.</p></div>
    {!baseline ? <>
      {!poses.length ? <p className="p4-empty">Comparison unavailable: no adequately observed side-view squat repetition.</p> : <>
        <label className="p3-check"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> Keep only a small landmark snapshot and angle measurement in this tab for a follow-up comparison. Nothing is uploaded or stored in account history.</label>
        <button type="button" className="p3-btn primary" disabled={!consent} onClick={()=>onBaseline({poses})}>Keep this capture as baseline &amp; start fresh screening</button>
      </>}
    </> : <>
      <div className="p4-section-head"><label>Same knee <select value={side} onChange={e=>setSide(e.target.value as KneeSide)}><option value="left">Left</option><option value="right">Right</option></select></label><button type="button" className="p3-btn" onClick={onClear}>Delete baseline</button></div>
      <label className="p3-check"><input type="checkbox" checked={sameSetup} onChange={e=>setSameSetup(e.target.checked)}/> I used the same unloaded movement, person, camera orientation, framing and setup in both captures.</label>
      {!comparison ? <p className="p4-empty">No comparable bottom poses for this knee and setup. The comparison is withheld.</p> : !sameSetup ? <p className="p4-note">Confirm the setup before showing an overlay.</p> : <>
        <svg viewBox="0 0 300 250" className="p3-judge-pose" role="img" aria-label="Actual baseline and follow-up hip, knee and ankle landmarks aligned at the ankle and scaled by lower-leg length">
          <g stroke="#594b3d" opacity=".45">{[30,70,110,150,190,230].map(y=><path key={y} d={`M0 ${y} H300`}/>)}{[30,70,110,150,190,230,270].map(x=><path key={x} d={`M${x} 0 V250`}/>)}</g>
          <Trace pose={comparison.baseline} color="#d5ba90" dashed/><Trace pose={comparison.followup} color="#ff7160"/>
        </svg>
        <p className="p4-note">Dashed: baseline · Red: follow-up. Actual three-joint landmarks, normalized to ankle position and lower-leg length. No rotation or artificial correction.</p>
        <dl className="p4-metrics"><div><dt>Baseline · rep {comparison.baseline.rep.number}</dt><dd>{comparison.baseline.rep.minimum}°</dd></div><div><dt>Follow-up · rep {comparison.followup.rep.number}</dt><dd>{comparison.followup.rep.minimum}°</dd></div><div><dt>Difference</dt><dd>{comparison.angleChange>0?'+':''}{comparison.angleChange}°</dd></div></dl>
        <button type="button" className="p3-btn" onClick={()=>onJump(comparison.followup.rep.bottomMs)}>Inspect follow-up frame</button>
      </>}
    </>}
    <p className="p4-note">A difference is not proof of improvement, recovery or injury risk. Stop if discomfort occurs. This is a temporary local comparison, not a trusted account assessment.</p>
  </section>;
}
