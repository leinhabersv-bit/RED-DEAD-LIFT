import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BodyPainMap } from './BodyPainMap.tsx';
import { mapBodyRegion, type TokenProvider } from '../../assessment/p3Api.ts';
import '../../dashboard/dashboard.css';

import { regions, sides } from '../../assessment/bodyRegions.ts';
const flags = [
  ['chest_pain','Chest pain'],
  ['difficulty_breathing','Difficulty breathing'],
  ['fainting_or_loss_of_consciousness','Fainting or loss of consciousness'],
  ['new_numbness_or_weakness','New numbness or weakness'],
  ['unable_to_bear_weight','Unable to bear weight'],
] as const;
type SavedPain = {
  location_details?: string;
  pain_type?: string;
  onset?: string;
  progression?: string;
  duration_minutes?: number;
  activity_related_symptoms?: { timing?: string; activity?: string; symptoms?: string };
  id: string; region: string; side: string; intensity: number; recorded_at: string };
const label = (value: string) => value.replace(/_/g, ' ');

export function AccountSymptomCheckIn({ getToken, onStart, onRefresh }: {
  getToken?: TokenProvider;
  onStart: () => void;
  onRefresh: () => Promise<void>;
}) {
  const [region, setRegion] = useState('');
  const [side, setSide] = useState('');
  const [mapRegion, setMapRegion] = useState('');
  const [answers, setAnswers] = useState<Record<string,string>>({});
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [note, setNote] = useState('');
  const [history, setHistory] = useState<SavedPain[] | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const historyRequest = useRef<AbortController | null>(null);
  const active = useRef(false);
  const token = getToken?.() || null;
  const urgent = Object.values(answers).some(answer => answer === 'yes');

  const [previousToken, setPreviousToken] = useState(token);
  if (previousToken !== token) {
    setPreviousToken(token);
    setHistory(null); setNote(''); setUncertain(false); setBusy(false); setHistoryBusy(false);
    setRegion(''); setSide(''); setMapRegion(''); setAnswers({});
  }
  useEffect(() => {
    return () => { request.current?.abort(); historyRequest.current?.abort(); active.current = false; };
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const currentToken = getToken?.();
    if (!currentToken || active.current || uncertain) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const intensity = Number(data.get('intensity')), duration = Number(data.get('duration'));
    const progression = String(data.get('progression') ?? '');
    if (!region || !side || !data.get('intensity') || !data.get('duration') || !['improving','unchanged','worsening','fluctuating','unknown'].includes(progression) ||
        !Number.isInteger(intensity) || intensity < 0 || intensity > 10 || !Number.isSafeInteger(duration) || duration < 0 ||
        flags.some(([key]) => !['yes','no','unknown'].includes(answers[key] ?? ''))) {
      setNote('Complete the region, side, intensity, duration and every symptom question.'); return;
    }
    const redFlags = Object.fromEntries(flags.map(([key]) => [key, answers[key] === 'unknown' ? null : answers[key] === 'yes']));
    const controller = new AbortController();
    request.current = controller; active.current = true; setBusy(true); setNote(''); setHistory(null);
    onStart();
    try {
      const response = await fetch('/api/pain', {
        method: 'POST', headers: { Authorization: `Bearer ${currentToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          region, side, intensity, duration_minutes: duration, pain_type: data.get('pain_type'),
          location_details: String(data.get('location') ?? '').trim() || null,
          onset: data.get('onset'), progression,
          activity_related_symptoms: {
            timing: data.get('timing'),
            activity: String(data.get('activity') ?? '').trim() || null,
            symptoms: String(data.get('symptoms') ?? '').trim() || null,
          }, red_flags: redFlags,
        }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (controller.signal.aborted || getToken?.() !== currentToken) return;
      if (response.ok) {
        setNote('Symptom report saved. Check the updated safety alerts; this does not grant exercise clearance.');
        setRegion(''); setSide(''); setMapRegion(''); setAnswers({}); form.reset();
      } else if (response.status === 401 || response.status === 422) {
        setNote(response.status === 401 ? 'Sign in again to submit this report.' : 'The server rejected the answers. Review the form.');
      } else {
        setUncertain(true); setNote('The save was not confirmed. Check your saved history before trying again.');
      }
    } catch {
      if (!controller.signal.aborted && getToken?.() === currentToken) {
        setUncertain(true); setNote('The save was not confirmed. Check your saved history before trying again.');
      }
    } finally {
      if (request.current === controller && !controller.signal.aborted && getToken?.() === currentToken) {
        active.current = false; setBusy(false);
        await onRefresh();
      }
    }
  }

  async function loadHistory() {
    const currentToken = getToken?.();
    if (!currentToken || historyBusy) return;
    historyRequest.current?.abort();
    const controller = new AbortController(); historyRequest.current = controller;
    setHistoryBusy(true); setHistory(null);
    try {
      const response = await fetch('/api/pain', { headers: { Authorization: `Bearer ${currentToken}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
      if (!response.ok) throw new Error('History unavailable');
      const data = await response.json() as { records?: SavedPain[] };
      if (controller.signal.aborted || getToken?.() !== currentToken) return;
      if (!Array.isArray(data.records)) throw new Error('Unexpected history');
      setHistory(data.records.filter(item => typeof item.id === 'string' && typeof item.recorded_at === 'string' &&
        typeof item.region === 'string' && typeof item.side === 'string' && typeof item.intensity === 'number')
        .sort((a,b) => b.recorded_at.localeCompare(a.recorded_at)));
    } catch {
      if (!controller.signal.aborted && getToken?.() === currentToken) setNote('Saved symptom history could not be loaded.');
    } finally {
      if (!controller.signal.aborted && getToken?.() === currentToken) setHistoryBusy(false);
    }
  }

  return <section className="p4-section" aria-label="Account symptom check-in">
    <h3>Daily symptom check-in</h3>
    <p className="p4-note">Record actual symptoms in your account. No wearable is connected. Symptom records are not a diagnosis or clearance.</p>
    <details className="p4-practice-card">
      <summary>Report discomfort</summary>
      <form onSubmit={submit} className="p4-section">
        <fieldset disabled={busy || uncertain} className="p4-section" style={{ border: 0, padding: 0, minWidth: 0, margin: 0 }}>
        <div className="sm-dash sm-dash--embedded p4-live-surface">
          <BodyPainMap selectedRegion={mapRegion} onSelectRegion={(value, selectedSide) => {
            setMapRegion(value); setRegion(mapBodyRegion(value)); setSide(selectedSide);
          }} />
        </div>
        <label className="p3-field">Body region
          <select required value={region} onChange={event => { setRegion(event.target.value); setMapRegion(''); }}>
            <option value="">Select a region</option>{regions.map(value => <option key={value} value={value}>{label(value)}</option>)}
          </select>
        </label>
        <label className="p3-field">Side
          <select required value={side} onChange={event => setSide(event.target.value)}>
            <option value="">Select a side</option>{sides.map(value => <option key={value} value={value}>{label(value)}</option>)}
          </select>
        </label>
        <label className="p3-field">Intensity (0–10)<input name="intensity" type="number" min={0} max={10} step={1} inputMode="numeric" required /></label>
        <label className="p3-field">Duration (minutes)<input name="duration" type="number" min={0} step={1} inputMode="numeric" required /></label>
        <label className="p3-field">Symptom change<select name="progression" defaultValue="" required><option value="">Select an answer</option>{['improving','unchanged','worsening','fluctuating','unknown'].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <details className="p4-readings">
          <summary>Add symptom details (optional)</summary>
          <label className="p3-field">Exact location<input name="location" maxLength={120} /></label>
          <label className="p3-field">Pain type<select name="pain_type" defaultValue="unknown">
            {['unknown','aching','sharp','burning','throbbing','tingling','cramping','other'].map(v => <option key={v} value={v}>{v}</option>)}
          </select></label>
          <label className="p3-field">How it started<select name="onset" defaultValue="unknown">
            {['unknown','sudden','gradual'].map(v => <option key={v} value={v}>{v}</option>)}
          </select></label>
          <label className="p3-field">When you felt it<select name="timing" defaultValue="unknown">
            {['unknown','during_activity','after_activity','during_and_after_activity','unrelated'].map(v => <option key={v} value={v}>{label(v)}</option>)}
          </select></label>
          <label className="p3-field">Activity<input name="activity" maxLength={120} /></label>
          <label className="p3-field">Related symptoms<textarea name="symptoms" maxLength={500} /></label>
        </details>
        <h4>Urgent symptom questions</h4>
        {flags.map(([key, title]) => <label className="p3-field" key={key}>{title}
          <select required value={answers[key] ?? ''} onChange={event => setAnswers(previous => ({ ...previous, [key]: event.target.value }))}>
            <option value="">Select an answer</option><option value="no">No</option><option value="yes">Yes</option><option value="unknown">Unsure</option>
          </select>
        </label>)}
        {urgent && <p className="p3-callout danger" role="alert">Stop physical activity and seek urgent medical assessment. Do not wait for this report to save.</p>}
        <label className="p3-check"><input type="checkbox" required /> I confirm these answers and consent to saving this symptom report to my account.</label>
        <button type="submit" className="p3-btn primary" disabled={busy || uncertain || !token}>{busy ? 'Saving…' : 'Save symptom report'}</button>
        </fieldset>
      </form>
    </details>
    {note && <p role="status" className="p4-note">{note}</p>}
    <button type="button" className="p3-btn" disabled={busy || historyBusy} onClick={() => { void loadHistory(); }}>{historyBusy ? 'Loading…' : 'Check saved symptom history'}</button>
    {history !== null && <div>
      {history.length === 0 ? <p className="p4-note">No saved symptom reports.</p> : <ul className="p4-record-list">{history.map(item => <li key={item.id}><div><strong>{label(item.region)} · {label(item.side)}</strong><p className="p4-note">{item.intensity}/10 · {new Date(item.recorded_at).toLocaleString()}</p>
        <p className="p4-note">{[item.pain_type, item.onset, item.progression, item.activity_related_symptoms?.timing]
          .filter((v): v is string => typeof v === 'string' && v !== 'unknown').map(label).join(' · ')}
          {item.duration_minutes != null && ` · ${item.duration_minutes} min`}</p>
        <p>{[item.location_details, item.activity_related_symptoms?.activity, item.activity_related_symptoms?.symptoms].filter(Boolean).join(' · ')}</p>
      </div></li>)}</ul>}
      {uncertain && <button type="button" className="p3-btn" onClick={() => { setUncertain(false); setNote('Retry only if the report is not in saved history.'); }}>I checked; the report is absent</button>}
    </div>}
  </section>;
}
