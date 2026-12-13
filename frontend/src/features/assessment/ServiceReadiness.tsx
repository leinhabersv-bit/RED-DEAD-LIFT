import { useEffect,useRef,useState } from 'react';
import { RefreshCw } from 'lucide-react';

type Status = { measurement:string; account:string; providers:string; detail:string };
const pending:Status={measurement:'Checking',account:'Checking',providers:'Not verified',detail:'Checking service availability. This is not a camera or end-to-end test.'};

export function ServiceReadiness() {
  const [status,setStatus]=useState<Status>(pending);
  const [revision,setRevision]=useState(0);
  const request=useRef<AbortController|null>(null);
  useEffect(()=>{
    const controller=new AbortController(); request.current=controller;
    async function read(path:string):Promise<Record<string,unknown>|null>{
      try {
        const response=await fetch(path,{cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])});
        if(!response.ok)return null;
        const value:unknown=await response.json();
        return value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : null;
      }catch{return null;}
    }
    void Promise.all([read('/health'),read('/api/account/status')]).then(([health,account])=>{
      if(controller.signal.aborted)return;
      setStatus({
        measurement:health?.status==='healthy'?'API reachable':'Not confirmed',
        account:account?.configured===true?'Configured':account?.configured===false?'Not configured':'Not confirmed',
        providers:'Not independently verified',
        detail:account?.configured===false?'The public measurement flow is separate from account services. Saved reports, history and personalized coaching require a configured account backend.':'Configuration and reachability do not verify database writes, camera measurement or external AI execution.',
      });
    });
    return ()=>controller.abort();
  },[revision]);
  return <section className="p3-service-readiness" aria-label="Service readiness">
    <div className="p4-section-head"><h2>Field readiness</h2><button type="button" className="p3-btn" onClick={()=>{request.current?.abort();setStatus(pending);setRevision(v=>v+1);}}><RefreshCw size={15} aria-hidden="true"/> Check again</button></div>
    <dl aria-live="polite"><div><dt>Measurement API</dt><dd>{status.measurement}</dd></div><div><dt>Account service</dt><dd>{status.account}</dd></div><div><dt>External AI providers</dt><dd>{status.providers}</dd></div></dl>
    <p className="p4-note">{status.detail}</p>
  </section>;
}
