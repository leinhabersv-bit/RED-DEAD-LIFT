import { useEffect, useRef, useState } from 'react';
import { downloadAssessmentPdf, fetchAssessmentPdf, type TokenProvider } from '../assessment/p3Api.ts';

export function ReportControls({ id, date, getToken }: { id:string; date:string; getToken?:TokenProvider }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!preview) return;
    dialog.current?.showModal();
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  async function openReport(download: boolean) {
    const token = getToken?.();
    if (!token || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('Loading private report…');
    const result = download ? await downloadAssessmentPdf(id, getToken, controller.signal)
      : await fetchAssessmentPdf(id, getToken, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    setMessage('');
    if (getToken?.() !== token) return;
    if ('message' in result) setMessage(result.message);
    else setPreview(URL.createObjectURL(result.blob));
  }

  return <div className="p3-actions">
    <button type="button" className="p3-btn" disabled={busy} onClick={() => openReport(false)}>Preview PDF</button>
    <button type="button" className="p3-btn" disabled={busy} onClick={() => openReport(true)}>Download PDF</button>
    <span role="status">{message}</span>
    {preview && <dialog ref={dialog} aria-label="Private report" onClose={() => setPreview('')}
      style={{ width:'min(90vw, 850px)', background:'#17120f', color:'#fff2df', padding:12 }}>
      <button type="button" className="p3-btn" onClick={() => dialog.current?.close()}>Close preview</button>
      <p>Account assessment · {Number.isFinite(Date.parse(date)) ? new Date(date).toLocaleString() : 'Date unavailable'}</p>
      <iframe title="Assessment PDF" src={preview} style={{width:'100%',height:'60dvh',border:0}} />
      <p>If your browser cannot display PDFs, close the preview and choose Download PDF.</p>
    </dialog>}
  </div>;
}
