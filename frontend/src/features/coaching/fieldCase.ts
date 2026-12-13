import type { ReplayMeasureResult } from '../../types/contracts.ts';
import { squatObservations, describeRepChange } from '../assessment/repetitionEvidence.ts';

/** Synthetic examples are an isolated teaching input, never accepted as account or camera evidence. */
export const FIELD_CASES = [
  { name:'Baseline', minima:[88,91,94], pain:0, caption:'Three illustrative repetitions with a small change in projected knee angle.' },
  { name:'Movement change', minima:[88,98,104], pain:0, caption:'The example shows a larger change across repetitions. A change is not a diagnosis or a validated injury threshold.' },
  { name:'Follow-up', minima:[89,90,91], pain:3, caption:'The example movement is more consistent, but reported discomfort has increased. The safety signal takes precedence.' },
] as const;

export function fieldCaseReplay(index:number, poorTracking:boolean) : ReplayMeasureResult | null {
  const scenario=FIELD_CASES[index];
  if(!scenario)return null;
  const angles=[170,...scenario.minima.flatMap(min=>[160,140,115,min,min+6,125,145,160])];
  return {samples:angles.map((angle,i)=>{
    const measured=poorTracking?null:angle;
    return {timestamp_ms:i*100,values:{knee_angle:measured,left_knee_degrees:measured,right_knee_degrees:null,hip_height_pct:null,knee_spacing_pct:null}};
  }),repetition_timestamps_ms:scenario.minima.map((_,i)=>(i+1)*800)};
}

export function evaluateFieldCase(index:number,poorTracking:boolean) {
  const replay=fieldCaseReplay(index,poorTracking);
  if(!replay)return null;
  const scenario=FIELD_CASES[index];
  const observations=squatObservations(replay,'left');
  const change=describeRepChange(observations);
  const status=scenario.pain>0?'symptom_hold':change===null?'insufficient_evidence':'observation_only';
  return {scenario,observations,change,status};
}
