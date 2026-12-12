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
      if (record && event) {
        const form = new FormData(event.currentTarget);
        const patch = {
          recovery_status: form.get('recovery'),
          professional_clearance_status: form.get('clearance'),
        };
        if (patch.recovery_status === record.recovery_status && patch.professional_clearance_status === record.professional_clearance_status) {
          setMessage('No changes to save.');
          return;
        }
        invalidate();
        onSaving(true);
        const saved = await request<Injury>(controller.signal, '/api/injury-history/' + encodeURIComponent(record.id), 'PATCH', patch);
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
        setMessage(record ? 'Update unconfirmed. Reload your history before retrying.' : 'Unable to load history. Try again.');
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) {
        setPending(false);
        if (record) onSaving(false);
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
    {records?.length === 0 && <p>No injuries saved. You can add a record during onboarding.</p>}
    {records?.map(row => <form key={row.id} className="p3-account-form" onSubmit={event => void run(row, event)}>
      <h3 style={{ overflowWrap: 'anywhere' }}>{row.injury_type}</h3>
      <p>{row.injury_date} · {row.side} · {row.region.replaceAll('_', ' ')}</p>
      <div className="p3-row2">
        <label className="p3-field">Recovery status<select name="recovery" disabled={pending || disabled} defaultValue={row.recovery_status}>
          {recovery.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label className="p3-field">Recorded clearance<select name="clearance" disabled={pending || disabled} defaultValue={row.professional_clearance_status}>
          {clearance.map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}
        </select></label>
      </div>
      <button className="p3-btn" disabled={pending || disabled}>Update injury record</button>
    </form>)}
  </details>;
}
