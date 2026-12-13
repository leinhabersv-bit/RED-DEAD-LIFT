import { regions, sides } from './bodyRegions.ts';
import { useEffect, useRef, useState, type FormEvent } from 'react';

const recovery = ['recovering', 'recovered', 'ongoing', 'unknown'];
const clearance = ['cleared', 'cleared_with_restrictions', 'not_cleared', 'not_assessed', 'unknown'];
type Injury = {
  id: string; injury_type: string; injury_date: string; side: string; region: string;
  recovery_status: string; professional_clearance_status: string;
};
type Props = {
  request: <T>(signal: AbortSignal, path: string, method: string, payload?: unknown) => Promise<T>;
  invalidate: () => void;
  disabled: boolean;
  onSaving: (saving: boolean) => void;
};

function InjuryStatus({ row, disabled }: { row?: Injury; disabled: boolean }) {
  return (
      <div className="p3-row2">
        <label className="p3-field">Recovery status<select name="recovery" disabled={disabled} defaultValue={row?.recovery_status ?? 'unknown'}>
          {recovery.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label className="p3-field">Recorded clearance<select name="clearance" disabled={disabled} defaultValue={row?.professional_clearance_status ?? 'unknown'}>
          {clearance.map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}
        </select></label>
      </div>
  );
}

function InjuryFields({ row }: { row?: Injury }) {
  return <>
    <label className="p3-field">Injury description<input name="injury_type" defaultValue={row?.injury_type} maxLength={120} required pattern=".*\S.*" /></label>
    <label className="p3-field">Injury date<input type="date" name="injury_date" defaultValue={row?.injury_date} required /></label>
    <label className="p3-field">Body region<select name="region" defaultValue={row?.region ?? ''} required>
      <option value="">Choose region</option>
      {regions.map(v => <option key={v} value={v}>{v.replaceAll('_', ' ')}</option>)}
    </select></label>
    <label className="p3-field">Side<select name="side" defaultValue={row?.side ?? ''} required>
      <option value="">Choose side</option>
      {sides.map(v => <option key={v} value={v}>{v.replaceAll('_', ' ')}</option>)}
    </select></label>
  </>;
}

export function InjuryHistory({ request, invalidate, disabled, onSaving }: Props) {
  const [records, setRecords] = useState<Injury[] | null>(null);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function run(record?: Injury, event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (active.current || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setMessage('');
    try {
      if (event) {
        const form = new FormData(event.currentTarget);
        const patch = {
          region: form.get('region'), side: form.get('side'),
          injury_date: form.get('injury_date'), injury_type: String(form.get('injury_type')).trim(),
          recovery_status: form.get('recovery'),
          professional_clearance_status: form.get('clearance'),
        };
        const changes = Object.fromEntries(Object.entries(patch).filter(
          ([key, value]) => record?.[key as keyof Injury] !== value,
        ));
        if (!Object.keys(changes).length) {
          setMessage('No changes to save.');
          return;
        }
        invalidate();
        onSaving(true);
        if (!record) {
          const target = event.currentTarget;
          const created = await request<Injury>(controller.signal, '/api/injury-history', 'POST', patch);
          if (!created?.id) throw new Error('Incomplete response');
          setRecords(previous => [created, ...(previous ?? [])]);
          setMessage('Injury saved. Run a fresh safety check before continuing.');
          target.reset();
          return;
        }
        const saved = await request<Injury>(controller.signal, '/api/injury-history/' + encodeURIComponent(record.id), 'PATCH', changes);
        if (saved.id !== record.id) throw new Error('Unexpected injury record.');
        setRecords(previous => previous?.map(item => item.id === saved.id ? saved : item) ?? null);
        setMessage('History updated. Run a fresh safety check before continuing.');
      } else {
        const data = await request<Injury[]>(controller.signal, '/api/injury-history', 'GET');
        if (!Array.isArray(data) || !data.every(row => row?.id && recovery.includes(row.recovery_status) && clearance.includes(row.professional_clearance_status))) throw new Error('Invalid injury history.');
        setRecords(data);
      }
    } catch {
      if (!controller.signal.aborted) {
        setRecords(null);
        setMessage(event ? 'Update unconfirmed. Reload your history before retrying.' : 'Unable to load history. Try again.');
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) {
        setPending(false);
        if (event) onSaving(false);
      }
    }
  }

  return <details className="p3-panel p3-paper" onToggle={event => {
    if (event.currentTarget.open && !records) void run();
  }}>
    <summary>Saved injury history</summary>
    <p>Record changes in recovery and clearance only as confirmed by your clinician.</p>
    {pending && <p role="status">Checking your records…</p>}
    {message && <p role="status">{message}</p>}
    {!pending && !records && <button type="button" className="p3-btn" disabled={disabled} onClick={() => void run()}>Reload history</button>}
    {records && <details className="p4-readings">
      <summary>Add an injury</summary>
      <form className="p3-account-form" onSubmit={event => void run(undefined,event)}>
        <fieldset disabled={pending || disabled}>
          <InjuryFields />
          <InjuryStatus disabled={pending || disabled} />
          <button className="p3-btn">Save injury</button>
        </fieldset>
      </form>
    </details>}
    {records?.length === 0 && <p>No injuries saved.</p>}
    {records?.map(row => <form key={row.id} className="p3-account-form" onSubmit={event => void run(row, event)}>
      <h3 style={{ overflowWrap: 'anywhere' }}>{row.injury_type}</h3>
      <details className="p4-readings">
        <summary>Edit injury details</summary>
        <InjuryFields row={row} />
      </details>
      <p>{row.injury_date} · {row.side} · {row.region.replaceAll('_', ' ')}</p>
      <InjuryStatus row={row} disabled={pending || disabled} />
      <button className="p3-btn" disabled={pending || disabled}>Update injury record</button>
    </form>)}
  </details>;
}
