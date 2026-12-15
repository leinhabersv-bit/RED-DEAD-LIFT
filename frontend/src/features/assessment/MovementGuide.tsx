import { useEffect, useRef, useState } from 'react';
import type { CompletedAssessment } from './p3Types.ts';

type Point = [number, number];
type Pose = [Point, Point, Point, Point, Point, Point, Point, Point, Point, Point];
type Step = { name: string; cue: string; pose: Pose };
type Exercise = Exclude<CompletedAssessment['movement'], 'squat'>;

// Side illustration. Shoulder, hip, near and far knees/ankles, near and far elbows/hands.
const upright: Pose = [[150,74],[150,143],[150,203],[150,263],[142,203],[142,263],[153,113],[158,150],[140,113],[142,150]];
const standing: Step = { name:'Stand', cue:'Start upright with both feet planted.', pose:upright };
const stride: Pose = [[165,70],[150,136],[207,153],[178,206],[117,181],[62,160],[131,99],[153,127],[196,95],[221,71]];
const contact: Pose = [[165,83],[150,151],[175,205],[158,263],[139,210],[85,202],[151,121],[182,138],[183,119],[217,112]];
function swap([shoulder,hip,knee,ankle,farKnee,farAnkle,elbow,hand,farElbow,farHand]: Pose): Pose {
  return [shoulder,hip,farKnee,farAnkle,knee,ankle,farElbow,farHand,elbow,hand];
}
const dip: Pose = [[174,106],[131,160],[174,203],[150,259],[164,203],[140,259],[137,118],[99,121],[130,113],[93,113]];
const guides: Record<Exercise, Step[]> = {
  lunge: [standing,
    {name:'Step', cue:'Watch the front foot step forward.', pose:[[161,82],[158,151],[203,190],[214,249],[146,209],[133,263],[168,121],[158,155],[152,121],[149,155]]},
    {name:'Lower', cue:'Notice how both knees bend as the body lowers.', pose:[[161,119],[155,187],[216,197],[216,259],[135,246],[77,256],[172,157],[151,190],[141,156],[149,188]]},
    {name:'Return', cue:'Watch the front foot come back to the starting position.', pose:upright}],
  running: [
    {name:'Swing', cue:'Follow the bright leg as the knee comes forward.', pose:stride},
    {name:'Contact', cue:'Watch the foot meet the belt under the body.', pose:contact},
    {name:'Lift', cue:'The foot lifts as the other knee comes forward.', pose:swap(stride)},
    {name:'Next step', cue:'Compare the rhythm on the other side.', pose:swap(contact)}],
  jump: [standing,
    {name:'Dip', cue:'Watch the hips and knees bend together.', pose:dip},
    {name:'Lift', cue:'Both feet leave the ground together.', pose:[[150,43],[150,112],[155,171],[146,227],[145,171],[136,227],[187,34],[217,12],[179,30],[209,8]]},
    {name:'Land', cue:'Look for both knees bending on landing.', pose:dip},
    {name:'Settle', cue:'Watch for a steady finish.', pose:upright}],
  deadlift: [standing,
    {name:'Hinge', cue:'Notice the hips moving back as the upper body tips forward.', pose:[[173,97],[124,146],[155,201],[150,261],[144,201],[140,261],[172,136],[171,174],[162,136],[161,174]]},
    {name:'Pause', cue:'Follow the hips. The knees stay slightly bent.', pose:[[180,140],[112,156],[152,201],[150,261],[142,201],[140,261],[180,179],[180,216],[170,179],[170,216]]},
    {name:'Return', cue:'Watch the hips and shoulders return together.', pose:upright}],
};
export function MovementGuide({movement}: {movement:Exercise}) {
  const steps = guides[movement];
  const [playing,setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [position,setPosition] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!playing) return;
    let request = 0;
    let last = 0;
    function tick(now:number) {
      const delta = Math.min(65, now-last);
      last = now;
      setPosition(value => (value + delta / (movement === 'running' ? 850 : 1500)) % steps.length);
      request = requestAnimationFrame(tick);
    }
    const observer = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(request);
      if (entry.isIntersecting) request = requestAnimationFrame(tick);
    });
    observer.observe(stage.current!);
    return () => { observer.disconnect(); cancelAnimationFrame(request); };
  }, [playing, movement, steps]);
  const index = Math.floor(position);
  const from = steps[index].pose;
  const to = steps[(index+1)%steps.length].pose;
  const t = (1-Math.cos(Math.PI*(position-index)))/2;
  const points = from.map(([x,y],i) => [x+(to[i][0]-x)*t,y+(to[i][1]-y)*t]);
  const current = Math.round(position)%steps.length;
  const [shoulder,hip] = points;
  const head = shoulder.map((value,i)=>value+(value-hip[i])*0.35);
  return <div className="p3-panel p3-paper movement-guide" ref={stage}>
    <h2>Follow the movement</h2>
    <p>Side view example · Select any stage to pause there.</p>
    <svg viewBox="0 0 300 286" role="img" aria-label={movement+' skeleton example, '+steps[current].name}>
      <path d="M36 271H264" stroke="#a47450"/>
      {[[0,8,9],[1,4,5],[0,1],[0,6,7],[1,2,3]].map((ids,i)=>
        <g key={i} opacity={i<2?0.52:1} strokeLinejoin="round" strokeLinecap="round">
          <polyline points={ids.map(id=>points[id].join(',')).join(' ')} fill="none" stroke={i===2?'#fff0cc':'#ffb352'} strokeWidth={i===2?13:9}/>
          {i <= 2 ? null : ids.map(id=><circle key={id} cx={points[id][0]} cy={points[id][1]} r="6" fill="#332117" stroke="#ffdf9f" strokeWidth="3"/>)}
        </g>)}
      {[5,3].map(id => {
        const [x,y] = points[id];
        return <path key={id} d={`M ${x} ${y} l 22 5`} stroke="#ffb352" strokeWidth="8" strokeLinecap="round" opacity={id===5?0.5:1}/>;
      })}
      <circle cx={head[0]} cy={head[1]} r="16" fill="#fff0cc"/>
    </svg>
    <p><strong>{steps[current].name}</strong> · {steps[current].cue}</p>
    <div className="p3-moment-pills">
      <button type="button" className="p3-btn" onClick={()=>setPlaying(!playing)}>{playing?'Pause example':'Play example'}</button>
      {steps.map((step,i)=><button type="button" className="p3-moment-pill" key={i} aria-pressed={current===i}
        onClick={()=>{setPlaying(false);setPosition(i);}}>{step.name}</button>)}
    </div>
  </div>;
}
