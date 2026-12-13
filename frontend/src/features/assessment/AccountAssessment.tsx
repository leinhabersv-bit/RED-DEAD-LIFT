import { InjuryHistory } from './InjuryHistory.tsx';
import type { SignedInProfileSummary } from './p3Api.ts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getConfiguredAuthService, type AuthState } from '../../services/auth.ts';
import { ProgressPanel } from '../dashboard/ProgressPanel.tsx';
import { adaptServerSafety, type TokenProvider } from './p3Api.ts';
import type { SafetyDecision } from '../../types/contracts.ts';
import type { AccountSafetyDecision } from '../coaching/p4Logic.ts';

const auth = getConfiguredAuthService;
const warningSigns = {
  chest_pain: 'Chest pain',
  difficulty_breathing: 'Difficulty breathing',
  fainting_or_loss_of_consciousness: 'Fainting or loss of consciousness',
  new_numbness_or_weakness: 'New numbness or weakness',
  unable_to_bear_weight: 'Unable to bear weight',
};

interface CoachingResponse {
  decision: { message: string; status: string };
  safety: AccountSafetyDecision;
}

async function accountRequest<T>(owner: string, signal: AbortSignal, path: string, method: string, payload?: unknown): Promise<T> {
  const assertOwner = async () => {
    const state = await auth().getSession();
    if (signal.aborted || state.status !== 'authenticated' || state.userId !== owner) throw new Error('Account session changed. Sign in again.');
  };
  await assertOwner();
  const token = await auth().getAccessToken();
  await assertOwner();
  if (!token) throw new Error('Sign in again to continue.');
  const options = {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  };
  const response = await fetch(path, options);
  await assertOwner();
  if (method === 'GET' && path === '/api/profile' && response.status === 404) return null as T;
  if (!response.ok) {
    const message = {
      401: 'Your sign-in expired. Sign in again to continue.',
      403: 'This account cannot access the service.',
      409: 'This account already has a profile.',
      422: 'Check the answers and try again.',
      503: 'The account service is unavailable. Try again later.',
    }[response.status] ?? 'The account service could not complete the request.';
    throw new Error(message);
  }
  const result = await response.json() as T;
  await assertOwner();
  return result;
}

export function AccountAssessment({
  onProfileSaved,
  onBack,
  onContinue,
  onSafetyDecision,
  getToken,
}: {
  onProfileSaved: (profile: SignedInProfileSummary) => void;
  onBack: () => void;
  onContinue: () => void;
  onSafetyDecision?: (decision: SafetyDecision) => void;
  getToken?: TokenProvider;
}) {
  const [account, setAccount] = useState<AuthState | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'safety' | 'progress'>('safety');

  useEffect(() => {
    const request = new AbortController();
    let mounted = true;
    const timeout = window.setTimeout(() => request.abort(), 5000);
    void fetch('/api/account/status', { signal: request.signal })
      .then(response => response.ok ? response.json() : null)
      .then((status: { configured?: boolean } | null) => { if (mounted) setConfigured(status?.configured === true); })
      .catch(() => { if (mounted) setConfigured(false); })
      .finally(() => window.clearTimeout(timeout));
    let unsubscribe = () => {};
    try { unsubscribe = auth().onAuthStateChange(state => { if (mounted) setAccount(state); }); }
    catch { request.abort(); }
    return () => { mounted = false; window.clearTimeout(timeout); request.abort(); unsubscribe(); };
  }, []);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNote('');
    const data = new FormData(event.currentTarget);
    const email = String(data.get('email')).trim();
    const password = String(data.get('password'));
    try {
      const result = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'register'
        ? await auth().register(email, password)
        : await auth().login(email, password);
      if (result.status === 'confirmation-required') setNote('Check your email to confirm your account, then sign in.');
      else if (result.status !== 'authenticated') setNote('Sign-in could not be completed. Check your email and password or try again later.');
    } catch {
      setNote('Unable to reach the account service. Please try again.');
    } finally { setBusy(false); }
  }

  return (
    <section className="p3-screen p3-intake" aria-label="Account safety and coaching">
      <button type="button" className="p3-btn" onClick={onBack}>← Assessment overview</button>
      <div className="p3-screen-head p3-account-heading"><div><h1>Your account</h1>
        <p>Profile, safety history and coaching.</p>
      </div></div>
      {configured === null || (configured && account === null) ? <p role="status">Checking account availability…</p>
        : !configured || account?.status === 'disabled' ? (
          <div className="p3-panel p3-paper guest-start">
            <h2>Continue as a guest</h2>
            <p role="status">Sign-in is unavailable. You can still record a movement, replay it and download your results.</p>
            <p>Save your report before leaving this tab. Guest sessions aren’t saved to an account.</p>
            <button type="button" className="p3-btn primary" onClick={onContinue}>Begin camera assessment →</button>
          </div>
        ) : account?.status === 'authenticated' ? (
          <>
            <div className="p4-account-toolbar"><div className="p3-choice-row p4-account-tabs" aria-label="Account sections">
              <button type="button" className="p3-choice-btn" aria-pressed={tab === 'safety'} onClick={() => setTab('safety')}>Profile &amp; safety</button>
              <button type="button" className="p3-choice-btn" aria-pressed={tab === 'progress'} onClick={() => setTab('progress')}>Progress &amp; recovery</button>
            </div><button type="button" className="p3-btn p4-signout" onClick={() => { setNote(''); void auth().logout(); }}>Sign out</button></div>
            {tab === 'safety' ? <SignedInSafety key={account.userId} owner={account.userId} onProfileSaved={onProfileSaved} onSafetyDecision={onSafetyDecision} /> : <ProgressPanel key={account.userId} getToken={getToken} />}
          </>
        ) : (
          <form className="p3-panel p3-paper p3-account-form" onSubmit={signIn}>
            <label className="p3-field">Email<input name="email" type="email" autoComplete="email" spellCheck={false} required /></label>
            <label className="p3-field">Password<input name="password" type="password" autoComplete="current-password" required /></label>
            {note && <p role="status">{note}</p>}
            <div className="p3-actions">
              <button type="submit" className="p3-btn primary" disabled={busy}>{busy ? 'Working…' : 'Sign in'}</button>
              <button type="submit" className="p3-btn" value="register" disabled={busy}>Create account</button>
            </div>
          </form>
        )}
    </section>
  );
}

function SignedInSafety({ owner, onSafetyDecision, onProfileSaved }: { owner: string; onProfileSaved: (profile: SignedInProfileSummary) => void; onSafetyDecision?: (decision: SafetyDecision) => void }) {
  const [decision, setDecision] = useState<AccountSafetyDecision | null>(null);
  const [coaching, setCoaching] = useState<CoachingResponse | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  function begin() { if (active.current || savingHistory) return null; const controller = new AbortController(); active.current = controller; setBusy(true); return controller; }
  function finish(controller: AbortController) { if (active.current === controller) { active.current = null; setBusy(false); } }

  const [profile, setProfile] = useState<SignedInProfileSummary | null>();
  const [profileError, setProfileError] = useState(false);
  const [reload, setReload] = useState(0);
  const [savingHistory, setSavingHistory] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    void accountRequest<SignedInProfileSummary | null>(owner, request.signal, '/api/profile', 'GET')
      .then(data => { if (!request.signal.aborted) setProfile(data); })
      .catch(() => { if (!request.signal.aborted) setProfileError(true); });
    return () => request.abort();
  }, [owner, reload]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const goals = String(form.get('goals') ?? '').split('\n').map(goal => goal.trim()).filter(Boolean);
    if (goals.length > 10 || goals.some(goal => goal.length > 120)) {
      const field = event.currentTarget.querySelector('textarea');
      field?.setCustomValidity('Enter up to 10 goals, each 120 characters or fewer.');
      field?.reportValidity();
      return;
    }
    const controller = begin();
    if (!controller) return;
    setDecision(null);
    setCoaching(null);
    try {
      const saved = await accountRequest<SignedInProfileSummary>(owner, controller.signal, '/api/profile', profile ? 'PATCH' : 'POST', {
        age: Number(form.get('age')),
        classification: form.get('classification'),
        activity_level: form.get('activity'),
        training_experience: form.get('experience'),
        training_days_per_week: Number(form.get('trainingDays')),
        primary_sport: String(form.get('sport')).trim() || null,
        fitness_goals: goals,
      });
      if (controller.signal.aborted) return;
      setProfile(saved);
      onProfileSaved(saved);
      setNote('Profile saved.');
    } catch (error) {
      if (!controller.signal.aborted) setNote((error as Error).message);
    } finally {
      finish(controller);
    }
  }

  async function submitSafety(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const wantsCoaching = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'coaching';
    const controller = begin();
    if (!controller) return;
    setNote('');
    setDecision(null);
    setCoaching(null);
    const intake = {
      injury_history_confirmed: form.get('history') === 'yes',
      has_current_symptoms: form.get('symptoms') === 'yes',
      professional_clearance: { status: form.get('clearance') },
      red_flags: Object.fromEntries(Object.keys(warningSigns).map(name => [name, form.has(name)])),
    };
    try {
      if (wantsCoaching) {
        const result = await accountRequest<CoachingResponse>(owner, controller.signal, '/api/coach/session', 'POST', { safety_intake: intake });
        if (!adaptServerSafety(result?.safety) || !result?.decision || typeof result.decision.status !== 'string') throw new Error('Incomplete server safety response.');
        if (controller.signal.aborted) return;
        setDecision(result.safety);
        setCoaching(result);
      } else {
        const result = await accountRequest<AccountSafetyDecision>(owner, controller.signal, '/api/safety/check', 'POST', intake);
        if (!adaptServerSafety(result)) throw new Error('Incomplete server safety response.');
        if (controller.signal.aborted) return;
        setDecision(result);
      }
    } catch (error) {
      if (!controller.signal.aborted) setNote((error as Error).message);
    } finally {
      finish(controller);
    }
  }

  return (
    <div className="p3-account-form">
      <details className="p3-panel p3-paper">
        <summary>Create or update a training profile</summary>
        {profile === undefined ? (profileError ? <button type="button" className="p3-btn" onClick={() => { setProfileError(false); setReload(value => value + 1); }}>Retry loading profile</button> : <p role="status">Loading profile…</p>) :
        <form onSubmit={saveProfile} className="p3-account-form">
          <div className="p3-row2">
            <label className="p3-field">Age<input name="age" defaultValue={profile?.age} type="number" min="1" max="120" required /></label>
            <label className="p3-field">Training days per week<input name="trainingDays" defaultValue={profile?.training_days_per_week} type="number" min="0" max="7" required /></label>
          </div>
          <label className="p3-field">Training type<select name="classification" defaultValue={profile?.classification}><option value="non_athlete">Recreational</option><option value="athlete">Athlete</option></select></label>
          <label className="p3-field">Usual activity<select name="activity" defaultValue={profile?.activity_level}><option value="sedentary">Sedentary</option><option value="light">Light</option><option value="moderate">Moderate</option><option value="high">High</option><option value="very_high">Very high</option></select></label>
          <label className="p3-field">Training experience<select name="experience" defaultValue={profile?.training_experience}><option value="none">None</option><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Advanced</option></select></label>
          <label className="p3-field">Primary sport<input name="sport" defaultValue={profile?.primary_sport ?? ''} maxLength={120} /></label>
          <label className="p3-field">Fitness goals (one per line)
            <textarea name="goals" onInput={event => event.currentTarget.setCustomValidity('')} rows={3} defaultValue={profile?.fitness_goals?.join('\n') ?? ''} />
          </label>
          {profile?.sport_dna && <section className="p3-callout">
            <h3>How your sport shapes screening</h3>
            <p>{profile.sport_dna.message}</p>
            {profile.sport_dna.candidates.map(item => <p key={item.movement}>
              <strong>{item.movement}</strong> · {item.explanation}
            </p>)}
          </section>}
          <button type="submit" className="p3-btn" disabled={busy || savingHistory}>Save profile</button>
        </form>}
      </details>
      <InjuryHistory disabled={busy || savingHistory} onSaving={setSavingHistory}
        request={(signal, path, method, payload) => accountRequest(owner, signal, path, method, payload)}
        invalidate={() => { setDecision(null); setCoaching(null); setNote(''); }} />
      <form className="p3-panel p3-paper p3-account-form" onSubmit={submitSafety} onChange={event => { active.current?.abort(); active.current = null; setBusy(false); setDecision(null); setCoaching(null); const data = new FormData(event.currentTarget); setUrgent(Object.keys(warningSigns).some(key => data.has(key))); }}>
        <h2>Server safety screening</h2>
        <label className="p3-field">Is your saved injury history complete?<select name="history" defaultValue="" required><option value="" disabled>Choose an answer</option><option value="yes">Yes, including if I have no injuries to report</option><option value="no">No or unsure</option></select></label>
        <label className="p3-field">Are you experiencing symptoms now?<select name="symptoms" defaultValue="" required><option value="" disabled>Choose an answer</option><option value="no">No</option><option value="yes">Yes</option></select></label>
        <label className="p3-field">Professional clearance<select name="clearance" defaultValue="" required><option value="" disabled>Choose an answer</option><option value="not_required">No known requirement for clearance</option><option value="cleared">Cleared without restrictions</option><option value="cleared_with_restrictions">Cleared with restrictions</option><option value="not_cleared">Not cleared</option><option value="unknown">Unsure</option></select></label>
        <fieldset className="p3-account-flags">
          <legend>Warning signs you currently have</legend>
          {Object.entries(warningSigns).map(([key, label]) => <label className="p3-check" key={key}><input name={key} type="checkbox" />{label}</label>)}
          <label className="p3-check"><input type="checkbox" required />I reviewed every warning sign above.</label>
        </fieldset>
        {urgent && <p role="alert" className="p3-callout danger">Stop physical testing and seek immediate medical evaluation. Do not wait for a server response.</p>}
        <div className="p3-actions">
          <button type="submit" className="p3-btn primary" disabled={busy || savingHistory}>Run server safety check</button>
          <button type="submit" className="p3-btn" value="coaching" disabled={busy || savingHistory}>Check coaching availability</button>
        </div>
        {busy && <p role="status">Contacting RED DEAD Lift…</p>}
        {note && <p role="status">{note}</p>}
      </form>
      {decision && <div className="p3-panel p3-paper p3-safety-board" data-safety={decision.status} role="status">
        <h2>{decision.status === 'urgent' ? 'Stop the assessment' : decision.status === 'consult' ? 'Consult before continuing' : 'Screening result'}</h2>
        <p>{decision.explanation}</p>
        {decision.escalation_message && <p>{decision.escalation_message}</p>}
        {(adaptServerSafety(decision)?.permitted_movements.length ?? 0) > 0 && <p>Permitted movements · {adaptServerSafety(decision)?.permitted_movements.join(', ')}</p>}
        {coaching && <p>{coaching.decision.status === 'insufficient_evidence' ? 'Personalized coaching needs movement findings from a connected analysis service.' : coaching.decision.message}</p>}
        {onSafetyDecision && !urgent && (adaptServerSafety(decision)?.permitted_movements.length ?? 0) > 0 && (
          <div className="p3-actions">
            <button
              type="button"
              className="p3-btn primary"
              onClick={() => { const adapted = adaptServerSafety(decision); if (adapted?.permitted_movements.length) onSafetyDecision(adapted); }}
            >
              Continue to assessment and camera consent →
            </button>
          </div>
        )}
      </div>}
    </div>
  );
}
