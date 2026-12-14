import { mapBodySide } from '../assessment/p3Api.ts';
import { useEffect, useRef, useState } from 'react';
import { hasAnyRedFlag, validateActivity, validateDiscomfort, validateOnboarding } from '../assessment/p3Logic.ts';
import type { OnboardingDraft, RedFlagChecks } from '../assessment/p3Types.ts';
import { BodyPainMap } from '../dashboard/components/BodyPainMap.tsx';
import '../dashboard/dashboard.css';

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

interface OnboardingFlowProps {
  signedIn: boolean;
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
  signedIn,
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
    stepHeading.current?.focus({ preventScroll: true });
    window.scrollTo({top:0, behavior:"instant"});
  }, [substep]);

  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const [localError, setLocalError] = useState('');
  const [goalsText, setGoalsText] = useState((draft.fitnessGoals ?? []).join(', '));
  const goalsEditing = useRef(false);
  useEffect(() => { if (!goalsEditing.current) setGoalsText((draft.fitnessGoals ?? []).join(', ')); }, [draft.fitnessGoals]);

  function patch<K extends keyof OnboardingDraft>(key: K, value: OnboardingDraft[K]) {
    setLocalError('');
    onChange({ ...draft, [key]: value, ...(key === 'experienceMonths' ? { trainingExperience: undefined } : key === 'sessionsPerWeek' ? { activityLevel: undefined } : {}) });
  }

  function toggleRegion(region: string) {
    const exists = draft.painRegions.includes(region);
    const painDetails = { ...draft.painDetails };
    delete painDetails[region];
    setLocalError('');
    onChange({ ...draft, painDetails, painRegions: exists
      ? draft.painRegions.filter(r => r !== region)
      : [...draft.painRegions, region] });
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (substep === 1 && signedIn && draft.age === undefined) {
      setLocalError("Enter your age to continue with an account profile.");
      return;
    }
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
      redFlagsReviewed: false,
    });
  }

  return (
    <section className={`p3-screen p3-intake ${substep === 2 ? 'p3-intake-wide' : ''}`} aria-label="Onboarding">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">Before you record</span>
          <h1>Set up your assessment</h1>
          <p>
            Review your training, symptoms and camera permissions.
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
                <label htmlFor="p3-sport">Sport or activity</label>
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
                <label htmlFor="p3-exp">{draft.trainingExperience !== undefined ? 'Saved training experience' : 'Months trained'}</label>
                {draft.trainingExperience !== undefined ? <select id="p3-exp" name="trainingExperience" value={draft.trainingExperience} onChange={e => patch('trainingExperience', e.target.value as OnboardingDraft['trainingExperience'])}>{['none','beginner','intermediate','advanced'].map(value => <option key={value} value={value}>{value}</option>)}</select> : <input
                  id="p3-exp"
                  name="experienceMonths"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={600}
                  value={draft.experienceMonths}
                  onChange={(e) => patch('experienceMonths', Number(e.target.value || 0))}
                />}
              </div>
            </div>

            <div className="p3-row2">
              <div className="p3-field">
                <label htmlFor="p3-age">Age{signedIn ? " · required" : " · optional"}</label>
                <input
                  id="p3-age"
                  required={signedIn}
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
                <label htmlFor="p3-freq">Days per week</label>
                <select
                  id="p3-freq"
                  name="sessionsPerWeek"
                  value={draft.sessionsPerWeek}
                  onChange={(e) => patch('sessionsPerWeek', Number(e.target.value))}
                >
                  {Array.from({ length: 8 }, (_, days) => <option key={days} value={days}>{days} {days === 1 ? 'day' : 'days'} per week</option>)}
                </select>
              </div>
            </div>

            <details className="p3-field intake-goals" open={draft.fitnessGoals?.length ? true : undefined}>
              <summary>Training goals (optional)</summary>
              <label htmlFor="p3-goals">Separate goals with commas</label>
              <input
                id="p3-goals"
                name="fitnessGoals"
                value={goalsText}
                onFocus={() => { goalsEditing.current = true; }}
                onBlur={() => { goalsEditing.current = false; }}
                maxLength={160}
                placeholder="e.g. Squat depth, Knee stability"
                onChange={(e) => { setGoalsText(e.target.value); patch('fitnessGoals', e.target.value.split(',').map(g => g.trim()).filter(Boolean).slice(0,10)); }}
              />
            </details>

            {localError && <p className="p3-callout danger" role="alert">{localError}</p>}
            <div className="p3-actions p3-step-actions">
              <button type="button" className="p3-btn" onClick={onBackToLanding}>
                Overview
              </button>
              <button type="submit" className="p3-btn primary">
                Next: Injuries →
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
                  name="injuryHistory"
                  value={draft.injuryHistory}
                  maxLength={240}
                  placeholder="e.g. Mild left ankle sprain (resolved)"
                  onChange={(e) => patch('injuryHistory', e.target.value)}
                  aria-describedby="p3-injury-note"
                />
                <p id="p3-injury-note" className="p3-field-note">Optional. Leave out names and identifying details.</p>
              </div>
              {draft.injuryHistory.trim() && <><div className="p3-field">
                <label>Injury location<select id="p3-injury-region" name="injuryRegion" value={draft.injuryRegion ?? 'other'} onChange={e => patch('injuryRegion', e.target.value)}>{['other','neck','shoulder','arms','lower back','hip','thighs','knee','ankle'].map(region => <option key={region} value={region}>{region === 'other' ? 'Other / unspecified' : region}</option>)}</select></label>
                <label>Side<select id="p3-injury-side" name="injurySide" value={draft.injurySide ?? 'unknown'} onChange={e => patch('injurySide', e.target.value as OnboardingDraft['injurySide'])}>{['unknown','left','right','bilateral'].map(side => <option key={side} value={side}>{side}</option>)}</select></label>
                <label>Recovery status<select id="p3-injury-recovery" name="injuryRecovery" value={draft.injuryRecovery ?? 'unknown'} onChange={e => patch('injuryRecovery', e.target.value as OnboardingDraft['injuryRecovery'])}>{['unknown','recovering','recovered','ongoing'].map(status => <option key={status} value={status}>{status}</option>)}</select></label>
              </div><div className="p3-field">
                <label htmlFor="p3-injury-date">Injury date (required to save to your account)</label>
                <input id="p3-injury-date" name="injuryDate" type="date" max={today}
                  value={draft.injuryDate ?? ''} onChange={(e) => patch('injuryDate', e.target.value || undefined)} />
              </div></>}
              <div className="p3-field">
                <label htmlFor="p3-restrict">Current Medical / Activity Restrictions</label>
                <input
                  id="p3-restrict"
                  name="restrictions"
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
                  name="clearanceStatus"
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
                  id="p3-worsening"
                  name="worsening"
                  type="checkbox"
                  checked={draft.worsening}
                  onChange={(e) => patch('worsening', e.target.checked)}
                />
                <span>Current discomfort is worsening.</span>
              </label>
              <fieldset className="p3-field" style={{ border: 0, padding: 0, margin: '12px 0' }}>
                <legend style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                  Select any urgent symptoms
                </legend>
                {RED_FLAG_LABELS.map(([flagKey, label]) => (
                  <label className="p3-check" key={flagKey}>
                    <input
                      id={`p3-redflag-${flagKey}`}
                      name={`redFlag_${flagKey}`}
                      type="checkbox"
                      checked={Boolean(draft.redFlags?.[flagKey] || (flagKey === 'unable_to_bear_weight' && draft.urgentSymptoms && !draft.redFlags))}
                      onChange={(e) => toggleRedFlag(flagKey, e.target.checked)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
                <label className="p3-check"><input id="p3-redflags-reviewed" name="redFlagsReviewed" type="checkbox" checked={Boolean(draft.redFlagsReviewed)} onChange={e => patch('redFlagsReviewed', e.target.checked)} /> I reviewed every urgent symptom question above.</label>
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
              <div className="sm-dash sm-dash--embedded p4-live-surface">
                <BodyPainMap selectedRegion="" selectedRegions={draft.painRegions}
                  onSelectRegion={region => toggleRegion(region)} />
              </div>
              <div className="p3-regions" aria-label="Additional body regions">
                {['Arms', 'Thighs', 'Other'].map(region => <button key={region} type="button"
                  className="p3-chip" aria-pressed={draft.painRegions.includes(region)}
                  onClick={() => toggleRegion(region)}>{region}</button>)}
              </div>
              <p className="p3-field-note">Body locations are self-reported; this map is not a diagnosis.</p>
              {draft.painRegions.length > 0 && <p>Selected: {draft.painRegions.join(', ')}</p>}
              <label className="p3-cap" htmlFor="p3-pain-slider">
                Discomfort Intensity (0–10)
              </label>
              <div className="p3-pain-row">
                <input
                  id="p3-pain-slider"
                  name="painLevel"
                  type="range"
                  min={0}
                  max={10}
                  value={draft.painLevel}
                  onChange={(e) => patch('painLevel', Number(e.target.value))}
                />
                <output className="p3-pain-num">{draft.painLevel}</output>
              </div>
              {(draft.painLevel > 0 || draft.painRegions.length > 0) && <div className="p3-field">
                <label htmlFor="p3-pain-duration">Discomfort duration (minutes)</label>
                <input id="p3-pain-duration" name="painDurationMinutes" type="number" min={0} step={1} inputMode="numeric" value={draft.painDurationMinutes ?? ''} onChange={e => patch('painDurationMinutes', e.target.value === '' ? undefined : Number(e.target.value))} />
                <p className="p3-field-note">Leave blank if unknown. A detailed account pain record requires a duration; the safety check can still run without it.</p>
                {draft.painRegions.map(region => {
                  const details = draft.painDetails?.[region];
                  const fields = [
                    ['side', 'Side', ['unknown','left','right']],
                    ['type', 'Pain type', ['unknown','aching','sharp','burning','throbbing','tingling','cramping','other']],
                    ['onset', 'How it started', ['unknown','sudden','gradual']],
                    ['timing', 'When you felt it', ['unknown','during_activity','after_activity','during_and_after_activity','unrelated']],
                    ['trend', 'Change over time', ['unknown','improving','unchanged','fluctuating']],
                  ] as const;
                  return <details key={region}>
                    <summary>{region} · optional details</summary>
                    <p>Saved only with detailed account history consent. Mark any worsening in the safety checklist above.</p>
                    {fields.map(([key,label,options]) => {
                      if ((key === 'side' && mapBodySide(region) !== 'unknown') || (key === 'trend' && draft.worsening)) return null;
                      return <label className="p3-field" key={key}>{label}
                        <select value={details?.[key] ?? 'unknown'} onChange={e => patch('painDetails', {
                          ...draft.painDetails, [region]: { ...details, [key]: e.target.value },
                        })}>
                          {options.map(value => <option value={value} key={value}>{value.replaceAll('_',' ')}</option>)}
                        </select>
                      </label>;
                    })}
                  </details>;
                })}
              </div>}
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
                <dd>{draft.sport.trim() || 'General fitness'} · {draft.trainingExperience ?? `${draft.experienceMonths} months`}</dd>
              </div>
              <div>
                <dt>Reported discomfort</dt>
                <dd>{draft.painLevel} / 10{draft.painRegions.length > 0 && ' · ' + draft.painRegions.join(', ')}</dd>
              </div>
            </dl>
            <div className="p3-callout">
              <strong>Camera privacy</strong>
              <p>Video stays on your device. For measurements, the server receives your hip, knee and ankle coordinates, visibility and timing.</p>
              <p>{signedIn ? "Submitting saves your profile and sends your safety answers to the server. Detailed history is optional." : "Your safety answers stay in this browser. Sign in before screening to use account history."}</p>
            </div>
            <label className="p3-check">
              <input
                id="p3-consent"
                name="consent"
                type="checkbox"
                checked={draft.consent}
                onChange={(e) => patch('consent', e.target.checked)}
              />
              <span>
                I confirm I have reviewed my injuries and symptoms. I agree to camera screening and server analysis of the joint data above. This check cannot diagnose injuries or provide medical clearance.
              </span>
            </label>
            {signedIn && (draft.injuryHistory.trim() || draft.painRegions.length > 0) && <label className="p3-check"><input id="p3-save-history" name="saveDetailedHistory" type="checkbox" checked={Boolean(draft.saveDetailedHistory)} onChange={e => patch('saveDetailedHistory', e.target.checked)} /> Save new detailed symptom or injury records to my signed-in account. Only select for information not already recorded.</label>}
            {(localError || error) && (
              <div className="p3-callout danger" role="alert">
                {localError || error}
              </div>
            )}
            <div className="p3-actions p3-step-actions">
              <button type="button" className="p3-btn" onClick={() => { setLocalError(''); setSubstep(2); }}>
                ← Back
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
