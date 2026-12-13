import type { CompletedAssessment, LocalFrame } from './p3Types.ts';
import { squatObservations, type KneeSide, type RepObservation } from './repetitionEvidence.ts';

export type SnapshotPoint = { x: number; y: number };
export const PHASES = ['Standing start','Mid-descent','Bottom','Mid-ascent','Standing end'] as const;
export type ComparisonPhase = typeof PHASES[number];
export type PhaseSnapshot = { phase:ComparisonPhase; timestampMs:number; angle:number; points:SnapshotPoint[] };
export type BottomPose = { side: KneeSide; rep: RepObservation; points: SnapshotPoint[]; aspect: number; quality: number; snapshots: PhaseSnapshot[] };
export type LocalBaseline = { poses: BottomPose[] };
const indices: Record<KneeSide,number[]> = { left:[23,25,27],right:[24,26,28] };

function extract(frame: LocalFrame, side: KneeSide): SnapshotPoint[] | null {
  if (!Number.isFinite(frame.aspect) || frame.aspect <= 0) return null;
  const pts = indices[side].map(i=>frame.landmarks[i]);
  if (pts.some(p=>!p || ![p.x,p.y,p.visibility].every(Number.isFinite) || p.visibility<.65 || p.x<=0 || p.x>=1 || p.y<=0 || p.y>=1)) return null;
  const [hip,knee,ankle] = pts.map(p=>({x:p.x*frame.aspect,y:p.y}));
  const scale = Math.hypot(knee.x-ankle.x,knee.y-ankle.y);
  if (scale<.025) return null;
  // Normalize translation and scale only; no rotation, reflection or inferred joints.
  const normalized = [hip,knee,ankle].map(p=>({x:(p.x-ankle.x)/scale,y:(p.y-ankle.y)/scale}));
  // Extreme foreshortening can make a three-joint overlay misleading.
  if (Math.hypot(normalized[0].x-normalized[1].x,normalized[0].y-normalized[1].y)>2.5) return null;
  return normalized;
}

function geometryAngle(points: SnapshotPoint[]) {
  const [hip,knee,ankle]=points;
  const a={x:hip.x-knee.x,y:hip.y-knee.y},b={x:ankle.x-knee.x,y:ankle.y-knee.y};
  const denominator=Math.hypot(a.x,a.y)*Math.hypot(b.x,b.y);
  if(denominator<1e-6)return null;
  return Math.acos(Math.max(-1,Math.min(1,(a.x*b.x+a.y*b.y)/denominator)))*180/Math.PI;
}

/** Five bounded, observed snapshots: no pose interpolation, no full replay retention. */
export function phaseSnapshots(result:CompletedAssessment,side:KneeSide,rep:RepObservation,aspect:number):PhaseSnapshot[] {
  const times=[rep.startMs,(rep.startMs+rep.bottomMs)/2,rep.bottomMs,(rep.bottomMs+rep.endMs)/2,rep.endMs];
  const angleKey=side==='left'?'left_knee_degrees':'right_knee_degrees';
  const samples=result.measurements.samples.filter(s=>s.timestamp_ms>=rep.startMs && s.timestamp_ms<=rep.endMs);
  const frames=new Map(result.frames.map(f=>[f.timestamp_ms,f]));
  return PHASES.flatMap((phase,i)=>{
    const target=times[i];
    // Endpoints and measured minimum must match exactly. Midpoints may use a close recorded frame.
    const candidates=samples.filter(s=>i%2===0?s.timestamp_ms===target:
      Math.abs(s.timestamp_ms-target)<=150 && (i===1?s.timestamp_ms>rep.startMs&&s.timestamp_ms<rep.bottomMs:s.timestamp_ms>rep.bottomMs&&s.timestamp_ms<rep.endMs));
    const sample=candidates.reduce<typeof samples[number]|null>((best,s)=>!best||Math.abs(s.timestamp_ms-target)<Math.abs(best.timestamp_ms-target)?s:best,null);
    if(!sample)return [];
    const frame=frames.get(sample.timestamp_ms),angle=sample.values[angleKey];
    if(!frame||typeof angle!=='number'||!Number.isFinite(angle)||Math.abs(frame.aspect/aspect-1)>.03)return [];
    const points=extract(frame,side);
    if(!points)return [];
    const geometric=geometryAngle(points);
    // Validate that the displayed pose agrees with the corresponding rounded server measurement.
    if(geometric===null || Math.abs(geometric-angle)>2)return [];
    return [{phase,timestampMs:sample.timestamp_ms,angle,points}];
  });
}
export function bottomPoses(result: CompletedAssessment): BottomPose[] {
  if (result.movement!=='squat' || result.view!=='side' || result.captureQuality.observed<=0) return [];
  const quality = result.captureQuality.accepted/result.captureQuality.observed;
  if (!Number.isFinite(quality) || quality<.65 || quality>1) return [];
  return (['left','right'] as const).flatMap(side=>{
    const rep = squatObservations(result.measurements,side).find((r):r is RepObservation=>r!==null);
    if (!rep) return [];
    const frame = result.frames.find(f=>f.timestamp_ms===rep.bottomMs);
    if (!frame) return [];
    const snapshots=phaseSnapshots(result,side,rep,frame.aspect);
    const bottom=snapshots.find(s=>s.phase==='Bottom');
    return bottom ? [{side,rep,points:bottom.points,aspect:frame.aspect,quality,snapshots}] : [];
  });
}

export function compareBottomPoses(baseline: BottomPose, followup: BottomPose) {
  if (baseline.side!==followup.side || !Number.isFinite(baseline.aspect) || !Number.isFinite(followup.aspect) || baseline.aspect<=0 || followup.aspect<=0 || Math.abs(baseline.aspect/followup.aspect-1)>.03) return null;
  // Reject an obvious opposite facing direction. User confirmation is still needed for camera/protocol matching.
  const direction = (p: BottomPose) => p.points[0].x-p.points[1].x;
  if (Math.abs(direction(baseline))<.1 || Math.abs(direction(followup))<.1 || Math.sign(direction(baseline))!==Math.sign(direction(followup))) return null;
  const phases=PHASES.flatMap(phase=>{
    const before=baseline.snapshots.find(s=>s.phase===phase),after=followup.snapshots.find(s=>s.phase===phase);
    return before&&after?[{phase,before,after,angleChange:after.angle-before.angle}]:[];
  });
  if(!phases.some(p=>p.phase==='Bottom'))return null;
  return { angleChange:followup.rep.minimum-baseline.rep.minimum, baseline,followup,phases };
}
