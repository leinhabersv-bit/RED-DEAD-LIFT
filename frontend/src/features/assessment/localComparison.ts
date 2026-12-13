import type { CompletedAssessment, LocalFrame } from './p3Types.ts';
import { squatObservations, type KneeSide, type RepObservation } from './repetitionEvidence.ts';

export type SnapshotPoint = { x: number; y: number };
export type BottomPose = { side: KneeSide; rep: RepObservation; points: SnapshotPoint[]; aspect: number; quality: number };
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

export function bottomPoses(result: CompletedAssessment): BottomPose[] {
  if (result.movement!=='squat' || result.view!=='side' || result.captureQuality.observed<=0) return [];
  const quality = result.captureQuality.accepted/result.captureQuality.observed;
  if (!Number.isFinite(quality) || quality<.65 || quality>1) return [];
  return (['left','right'] as const).flatMap(side=>{
    const rep = squatObservations(result.measurements,side).find((r):r is RepObservation=>r!==null);
    if (!rep) return [];
    const frame = result.frames.find(f=>f.timestamp_ms===rep.bottomMs);
    if (!frame) return [];
    const points = extract(frame,side);
    return points ? [{side,rep,points,aspect:frame.aspect,quality}] : [];
  });
}

export function compareBottomPoses(baseline: BottomPose, followup: BottomPose) {
  if (baseline.side!==followup.side || !Number.isFinite(baseline.aspect) || !Number.isFinite(followup.aspect) || baseline.aspect<=0 || followup.aspect<=0 || Math.abs(baseline.aspect/followup.aspect-1)>.03) return null;
  // Reject an obvious opposite facing direction. User confirmation is still needed for camera/protocol matching.
  const direction = (p: BottomPose) => p.points[0].x-p.points[1].x;
  if (Math.abs(direction(baseline))<.1 || Math.abs(direction(followup))<.1 || Math.sign(direction(baseline))!==Math.sign(direction(followup))) return null;
  return { angleChange:followup.rep.minimum-baseline.rep.minimum, baseline,followup };
}
