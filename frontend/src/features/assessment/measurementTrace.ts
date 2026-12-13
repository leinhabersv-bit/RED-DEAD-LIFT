import type { ReplaySample, ReplayValues } from '../../types/contracts.ts';

export const TRACE_METRICS = [
  { key:'left_knee_degrees',label:'Left knee',unit:'°',scale:180 },
  { key:'right_knee_degrees',label:'Right knee',unit:'°',scale:180 },
  { key:'hip_height_pct',label:'Projected hip height',unit:'% frame height',scale:100 },
  { key:'knee_spacing_pct',label:'Projected knee spacing',unit:'% frame width',scale:100 },
] as const;
export type TraceMetric = typeof TRACE_METRICS[number];
export type TracePoint = { timestampMs:number; value:number };
export function measurementTrace(samples:readonly ReplaySample[],key:keyof ReplayValues,max:number,gapMs=400) {
  if(samples.some((s,i)=>!Number.isFinite(s.timestamp_ms)||s.timestamp_ms<0||(i>0&&s.timestamp_ms<=samples[i-1].timestamp_ms))) return null;
  if(!Number.isFinite(max)||max<=0||samples.length<2)return null;
  const runs:TracePoint[][]=[];
  const points:TracePoint[]=[];
  let run:TracePoint[]=[];
  const flush=()=>{if(run.length)runs.push(run);run=[];};
  for(const sample of samples) {
    const value=sample.values[key];
    if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>max){flush();continue;}
    if(run.length && sample.timestamp_ms-run[run.length-1].timestampMs>gapMs)flush();
    const point={timestampMs:sample.timestamp_ms,value};
    points.push(point);run.push(point);
  }
  flush();
  if(!points.length)return null;
  const minimum=points.reduce((a,b)=>a.value<=b.value?a:b);
  const maximum=points.reduce((a,b)=>a.value>=b.value?a:b);
  return {runs,points,minimum,maximum,observed:points.length,total:samples.length,startMs:samples[0].timestamp_ms,endMs:samples[samples.length-1].timestamp_ms};
}
