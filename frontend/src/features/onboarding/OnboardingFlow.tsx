import { useEffect, useRef, useState } from 'react';
import { hasAnyRedFlag, validateActivity, validateDiscomfort, validateOnboarding } from '../assessment/p3Logic.ts';
import type { OnboardingDraft, RedFlagChecks } from '../assessment/p3Types.ts';

const DEFAULT_RED_FLAGS: RedFlagChecks = {
  chest_pain: false,
  difficulty_breathing: false,
  fainting_or_loss_of_consciousness: false,
  new_numbness_or_weakness: false,
  unable_to_bear_weight: false,
};

const RED_FLAG_LABELS: Array<[keyof RedFlagChecks, string]> = [
  ['chest_pain', 'Chest pain or pressure'],
  ['difficulty_breathing', 'Shortness of breath or difficulty breathing'],
  ['fainting_or_loss_of_consciousness', 'Fainting, dizziness, or loss of consciousness'],
  ['new_numbness_or_weakness', 'New numbness, tingling, or limb weakness'],
  ['unable_to_bear_weight', 'Unable to bear weight or acute severe joint pain'],
];

const LIMBS = [
  ['Neck', 'M52 36H68L72 48H48Z'],
  ['Shoulders', 'M47 46Q25 45 21 61L32 72 45 62ZM73 46Q95 45 99 61L88 72 75 62Z'],
  ['Arms', 'M21 64L32 74 26 96 19 123 9 120 12 94ZM99 64L88 74 94 96 101 123 111 120 108 94Z'],
  ['Hips', 'M39 92Q60 100 81 92L84 116 68 126 60 120 52 126 36 116Z'],
  ['Thighs', 'M36 118L52 128 58 124 54 153 35 153ZM84 118L68 128 62 124 66 153 85 153Z'],
  ['Knees', 'M35 155H54L52 174H34ZM85 155H66L68 174H86Z'],
  ['Ankles & feet', 'M34 176H52L47 204 48 214 22 217 19 212 31 201ZM86 176H68L73 204 72 214 98 217 101 212 89 201Z'],
] as const;

interface OnboardingFlowProps {
  draft: OnboardingDraft;
  busy: boolean;
  error: string;
  substep?: 1 | 2 | 3;
  onSubstepChange?: (step: 1 | 2 | 3) => void;
  onChange: (next: OnboardingDraft) => void;
  onBackToLanding: () => void;
  onSubmit: (draft: OnboardingDraft) => void;
}

export function OnboardingFlow({
  draft,
  busy,
  error,
  substep: controlledSubstep,
  onSubstepChange,
  onChange,
  onBackToLanding,
  onSubmit,
}: OnboardingFlowProps) {
  const [internalSubstep, setInternalSubstep] = useState<1 | 2 | 3>(1);
  const substep = controlledSubstep ?? internalSubstep;
  const setSubstep = (next: 1 | 2 | 3) => {
    setInternalSubstep(next);
    onSubstepChange?.(next);
  };
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(substep);

  useEffect(() => {
    if (previousStep.current === substep) return;
    previousStep.current = substep;
    stepHeading.current?.focus();
  }, [substep]);

  const [bodyView, setBodyView] = useState<'front' | 'back'>('front');
  const [localError, setLocalError] = useState('');

  function patch<K extends keyof OnboardingDraft>(key: K, value: OnboardingDraft[K]) {
    setLocalError('');
    onChange({ ...draft, [key]: value });
  }

  function toggleRegion(region: string) {
    const exists = draft.painRegions.includes(region);
    patch(
      'painRegions',
      exists
        ? draft.painRegions.filter((r) => r !== region)
        : [...draft.painRegions, region],
    );
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const issue = substep === 1 ? validateActivity(draft) : substep === 2 ? validateDiscomfort(draft) : validateOnboarding(draft);
    setLocalError(issue ?? '');
    if (issue || busy) return;
    if (substep === 1) setSubstep(2);
    else if (substep === 2 && !hasAnyRedFlag(draft)) setSubstep(3);
    else if (substep === 3) onSubmit(draft);
  }

  function toggleRedFlag(key: keyof RedFlagChecks, checked: boolean) {
    const nextFlags: RedFlagChecks = {
      ...(draft.redFlags ?? DEFAULT_RED_FLAGS),
      [key]: checked,
    };
    const anyFlag = Object.values(nextFlags).some(Boolean);
    setLocalError('');
    onChange({
      ...draft,
      redFlags: nextFlags,
      urgentSymptoms: anyFlag,
    });
  }

  return (
    <section className={`p3-screen p3-intake ${substep === 2 ? 'p3-intake-wide' : ''}`} aria-label="Onboarding">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">Assessment intake</span>
          <h1>Set up your assessment</h1>
          <p>
            Tell us how you train, note any discomfort, and review camera consent.
          </p>
        </div>
      </div>

      <ol className="p3-stepper" aria-label="Intake progress">
        <li aria-current={substep === 1 ? 'step' : undefined} className={`p3-stepper-item ${substep === 1 ? 'active' : substep > 1 ? 'done' : ''}`}>
          <span aria-hidden="true">01</span> Activity
        </li>
        <li aria-current={substep === 2 ? 'step' : undefined} className={`p3-stepper-item ${substep === 2 ? 'active' : substep > 2 ? 'done' : ''}`}>
          <span aria-hidden="true">02</span> Injuries
        </li>
        <li aria-current={substep === 3 ? 'step' : undefined} className={`p3-stepper-item ${substep === 3 ? 'active' : ''}`}>
          <span aria-hidden="true">03</span> Consent
        </li>
      </ol>

      <form className="p3-intake-form" onSubmit={handleSubmit}>
        {substep === 1 && (
          <div className="p3-panel p3-paper">
            <h2 ref={stepHeading} tabIndex={-1}>Your training</h2>
            <fieldset className="p3-field p3-classification">
              <legend>How do you train?</legend>
              <div className="p3-choice-row">
                <button
                  type="button"
                  className="p3-choice-btn"
                  aria-pressed={draft.classification === 'athlete'}
                  onClick={() => patch('classification', 'athlete')}
                >
                  Competitive sport
                </button>
                <button
                  type="button"
                  className="p3-choice-btn"
                  aria-pressed={draft.classification === 'non_athlete'}
                  onClick={() => patch('classification', 'non_athlete')}
                >
                  General fitness
                </button>
              </div>
            </fieldset>

            <div className="p3-row2">
              <div className="p3-field">
                <label htmlFor="p3-sport">Primary Sport or Activity</label>
                <input
                  id="p3-sport"
                  name="sport"
                  list="screening-sports"
                  autoComplete="off"
                  value={draft.sport}
                  maxLength={80}
                  placeholder="e.g. Basketball, Running, Weightlifting…"
                  onChange={(e) => patch('sport', e.target.value)}
                />
                <datalist id="screening-sports">
                  {["General fitness", "Football", "Basketball", "Badminton", "Running", "Cricket", "Weightlifting"].map(sport => (
                    <option key={sport} value={sport} />
                  ))}
                </datalist>
              </div>
              <div className="p3-field">
                <label htmlFor="p3-exp">Training Experience (months)</label>
                <input
                  id="p3-exp"
                  name="experienceMonths"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={600}
                  value={draft.experienceMonths}
                  onChange={(e) => patch('experienceMonths', Number(e.target.value || 0))}
                />
              </div>
            </div>

            <div className="p3-row2">
              <div className="p3-field">
                <label htmlFor="p3-age">Age (years)</label>
                <input
                  id="p3-age"
                  name="age"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={120}
                  value={draft.age ?? ''}
                  onChange={(e) => patch('age', e.target.value === '' ? undefined : Number(e.target.value))}
                />
              </div>
              <div className="p3-field">
                <label htmlFor="p3-freq">Weekly Sessions</label>
                <select
                  id="p3-freq"
                  value={draft.sessionsPerWeek}
                  onChange={(e) => patch('sessionsPerWeek', Number(e.target.value))}
                >
                  <option value={1}>Occasional (0–1 days/week)</option>
                  <option value={2}>Moderate (2–3 days/week)</option>
                  <option value={5}>High (4+ days/week)</option>
                </select>
              </div>
            </div>

            <div className="p3-field">
              <label htmlFor="p3-goals">Movement Goals (optional, comma-separated)</label>
              <input
                id="p3-goals"
                value={(draft.fitnessGoals ?? []).join(', ')}
                maxLength={160}
                placeholder="e.g. Squat depth, Knee stability"
                onChange={(e) =>
                  patch(
                    'fitnessGoals',
                    e.target.value
                      .split(',')
                      .map((g) => g.trim())
                      .filter(Boolean)
                      .slice(0, 10),
                  )
                }
              />
            </div>

            {localError && <p className="p3-callout danger" role="alert">{localError}</p>}
            <div className="p3-actions p3-step-actions">
              <button type="button" className="p3-btn" onClick={onBackToLanding}>
                ← Overview
              </button>
              <button type="submit" className="p3-btn primary">
                Next: Injuries &amp; Body Map →
              </button>
            </div>
          </div>
        )}

        {substep === 2 && (
          <div className="p3-grid-2">
            <div className="p3-panel p3-paper">
              <h2 ref={stepHeading} tabIndex={-1}>Injuries and restrictions</h2>
              <div className="p3-field">
                <label htmlFor="p3-injury">
                  Previous injuries
                </label>
                <input
                  id="p3-injury"
                  value={draft.injuryHistory}
                  maxLength={240}
                  placeholder="e.g. Mild left ankle sprain (resolved)"
                  onChange={(e) => patch('injuryHistory', e.target.value)}
                  aria-describedby="p3-injury-note"
                />
                <p id="p3-injury-note" className="p3-field-note">Optional. Leave out names and identifying details.</p>
              </div>
              {draft.injuryHistory.trim() && <div className="p3-field">
                <label htmlFor="p3-injury-date">Injury date (required to save to your account)</label>
                <input id="p3-injury-date" type="date" max={new Date().toISOString().slice(0, 10)}
                  value={draft.injuryDate ?? ''} onChange={(e) => patch('injuryDate', e.target.value || undefined)} />
              </div>}
              <div className="p3-field">
                <label htmlFor="p3-restrict">Current Medical / Activity Restrictions</label>
                <input
                  id="p3-restrict"
                  value={draft.restrictions}
                  maxLength={240}
                  placeholder="Leave blank if none"
                  onChange={(e) => patch('restrictions', e.target.value)}
                />
              </div>
              <div className="p3-field">
                <label htmlFor="p3-clearance">Professional Clearance</label>
                <select
                  id="p3-clearance"
                  value={draft.clearanceStatus ?? 'not_required'}
                  onChange={(e) =>
                    patch(
                      'clearanceStatus',
                      e.target.value as NonNullable<OnboardingDraft['clearanceStatus']>,
                    )
                  }
                >
                  <option value="not_required">No known requirement for clearance</option>
                  <option value="cleared">Cleared without restrictions</option>
                  <option value="cleared_with_restrictions">Cleared with restrictions</option>
                  <option value="not_cleared">Not cleared for exercise</option>
                  <option value="unknown">Unsure</option>
                </select>
              </div>
              <label className="p3-check">
                <input
                  type="checkbox"
                  checked={draft.worsening}
                  onChange={(e) => patch('worsening', e.target.checked)}
                />
                <span>Current discomfort is persistent or worsening.</span>
              </label>
              <fieldset className="p3-field" style={{ border: 0, padding: 0, margin: '12px 0' }}>
                <legend style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                  Urgent symptom red flags
                </legend>
                {RED_FLAG_LABELS.map(([flagKey, label]) => (
                  <label className="p3-check" key={flagKey}>
                    <input
                      type="checkbox"
                      checked={Boolean(draft.redFlags?.[flagKey] || (flagKey === 'unable_to_bear_weight' && draft.urgentSymptoms && !draft.redFlags))}
                      onChange={(e) => toggleRedFlag(flagKey, e.target.checked)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              {hasAnyRedFlag(draft) && (
                <div className="p3-urgent-notice">
                  <p role="alert">Stop physical testing and seek immediate medical evaluation.</p>
                  <button type="button" className="p3-btn stop" disabled={busy} onClick={() => onSubmit(draft)}>View Safety Stop</button>
                </div>
              )}
            </div>

            <div className="p3-panel p3-ledger p3-paper">
              <span className="p3-cap">Self-Reported Body Map</span>
              <h2 style={{ marginTop: 6 }}>Where does it hurt?</h2>
              <p>Click body regions or chips to mark current discomfort. Leave unselected if pain-free.</p>
              <div className="p3-choice-row" aria-label="Body map view">
                <button type="button" className="p3-choice-btn" aria-pressed={bodyView === 'front'} onClick={() => setBodyView('front')}>Front</button>
                <button type="button" className="p3-choice-btn" aria-pressed={bodyView === 'back'} onClick={() => setBodyView('back')}>Back</button>
              </div>
              <div className="p3-bodymap">
                <svg viewBox="0 0 120 224" aria-hidden="true">
                  <path d="M44 23C44 0 76 0 76 23Q75 39 60 42 45 39 44 23Z" fill="#B6A07C" stroke="#6E573B" />
                  {[...LIMBS, [bodyView === 'front' ? 'Chest & abdomen' : 'Back', 'M48 47Q60 52 72 47L80 72 80 91Q60 97 40 91L40 72Z']].map(([region, path]) => (
                    <path key={region} d={path} data-region={region}
                      className={draft.painRegions.includes(region) ? 'active' : ''}
                      onClick={() => toggleRegion(region)} />
                  ))}
                  <path d={bodyView === 'front' ? 'M51 23H55M65 23H69M55 32Q60 33 65 32M43 71Q60 76 77 71' : 'M60 53V89M47 60Q52 69 58 71M73 60Q68 69 62 71'} fill="none" stroke="#6e573b" pointerEvents="none" />
                </svg>
                <div className="p3-regions">
                  {[LIMBS[0][0], LIMBS[1][0], bodyView === 'front' ? 'Chest & abdomen' : 'Back', ...LIMBS.slice(2).map(([region]) => region)].map((zone) => {
                    const active = draft.painRegions.includes(zone);
                    return (
                      <button
                        key={zone}
                        type="button"
                        className="p3-chip"
                        aria-pressed={active}
                        onClick={() => toggleRegion(zone)}
                      >
                        {zone}
                      </button>
                    );
                  })}
                </div>
              </div>

              {draft.painRegions.length > 0 && <p>Selected: {draft.painRegions.join(', ')}</p>}
              <label className="p3-cap" htmlFor="p3-pain-slider">
                Discomfort Intensity (0–10)
              </label>
              <div className="p3-pain-row">
                <input
                  id="p3-pain-slider"
                  type="range"
                  min={0}
                  max={10}
                  value={draft.painLevel}
                  onChange={(e) => patch('painLevel', Number(e.target.value))}
                />
                <output className="p3-pain-num">{draft.painLevel}</output>
              </div>
            </div>
            {(localError || error) && <p className="p3-callout danger" role="alert">{localError || error}</p>}
            <div className="p3-actions p3-step-actions p3-injury-actions">
              <button type="button" className="p3-btn" onClick={() => { setLocalError(''); setSubstep(1); }}>
                ← Activity
              </button>
              {!hasAnyRedFlag(draft) && (
                <button type="submit" className="p3-btn primary">
                  Next: Consent →
                </button>
              )}
            </div>
          </div>
        )}

        {substep === 3 && (
          <div className="p3-panel p3-paper">
            <h2 ref={stepHeading} tabIndex={-1}>Review and consent</h2>
            <dl className="p3-intake-summary">
              <div>
                <dt>Training</dt>
                <dd>{draft.sport.trim() || 'General fitness'} · {draft.experienceMonths} months</dd>
              </div>
              <div>
                <dt>Reported discomfort</dt>
                <dd>{draft.painLevel} / 10{draft.painRegions.length > 0 && ' · ' + draft.painRegions.join(', ')}</dd>
              </div>
            </dl>
            <div className="p3-callout">
              <strong>Camera privacy</strong>
              <p>Your browser processes video locally. When you finish capture, RED DEAD Lift receives the hip, knee, and ankle coordinates, visibility, and relative timing needed to calculate your measurements. Raw video stays on this device.</p>
            </div>
            <label className="p3-check">
              <input
                type="checkbox"
                checked={draft.consent}
                onChange={(e) => patch('consent', e.target.checked)}
              />
              <span>
                I consent to camera-based screening and sending those joint coordinates for server analysis. This prototype
                provides movement observations, not medical diagnosis or clinical clearance.
              </span>
            </label>
            {(localError || error) && (
              <div className="p3-callout danger" role="alert">
                {localError || error}
              </div>
            )}
            <div className="p3-actions p3-step-actions">
              <button type="button" className="p3-btn" onClick={() => { setLocalError(''); setSubstep(2); }}>
                ← Injuries &amp; Body Map
              </button>
              <button type="submit" className="p3-btn primary" disabled={busy}>
                {busy ? 'Running Safety Check…' : 'Run Safety Screening →'}
              </button>
            </div>
          </div>
        )}
      </form>
    </section>
  );
}
