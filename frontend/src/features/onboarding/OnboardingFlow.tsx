import { useState } from 'react';
import { validateOnboarding } from '../assessment/p3Logic.ts';
import type { OnboardingDraft } from '../assessment/p3Types.ts';

const BODY_ZONES = ['Neck', 'Shoulder', 'Back', 'Hip', 'Knee', 'Ankle'];

interface OnboardingFlowProps {
  draft: OnboardingDraft;
  busy: boolean;
  error: string;
  onChange: (next: OnboardingDraft) => void;
  onBackToLanding: () => void;
  onSubmit: (draft: OnboardingDraft) => void;
}

export function OnboardingFlow({
  draft,
  busy,
  error,
  onChange,
  onBackToLanding,
  onSubmit,
}: OnboardingFlowProps) {
  const [substep, setSubstep] = useState<1 | 2 | 3>(1);
  const [localError, setLocalError] = useState('');

  function patch<K extends keyof OnboardingDraft>(key: K, value: OnboardingDraft[K]) {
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
    const issue = validateOnboarding(draft);
    setLocalError(issue ?? '');
    if (!issue) {
      onSubmit(draft);
    }
  }

  return (
    <section className="p3-screen" aria-label="Onboarding">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">Chapter 01 / Pre-Assessment Intake</span>
          <h1>Field Profile &amp; Comfort Check</h1>
          <p>
            Complete your activity background and symptom check. Navigating backwards
            preserves all entered details.
          </p>
        </div>
        <span className="p3-chapter-num" aria-hidden="true">01</span>
      </div>

      <div className="p3-stepper">
        <div className={`p3-stepper-item ${substep === 1 ? 'active' : substep > 1 ? 'done' : ''}`}>
          1. Activity &amp; Experience
        </div>
        <div className={`p3-stepper-item ${substep === 2 ? 'active' : substep > 2 ? 'done' : ''}`}>
          2. Injuries &amp; Body Map
        </div>
        <div className={`p3-stepper-item ${substep === 3 ? 'active' : ''}`}>
          3. Consent &amp; Camera
        </div>
      </div>

      <form onSubmit={handleSubmit}>
        {substep === 1 && (
          <div className="p3-panel">
            <h2>Activity &amp; Training Background</h2>
            <div className="p3-field">
              <label>Classification</label>
              <div className="p3-choice-row">
                <button
                  type="button"
                  className="p3-choice-btn"
                  aria-pressed={draft.classification === 'athlete'}
                  onClick={() => patch('classification', 'athlete')}
                >
                  Athlete / Competitive Sport
                </button>
                <button
                  type="button"
                  className="p3-choice-btn"
                  aria-pressed={draft.classification === 'non_athlete'}
                  onClick={() => patch('classification', 'non_athlete')}
                >
                  General Fitness / Everyday
                </button>
              </div>
            </div>

            <div className="p3-row2">
              <div className="p3-field">
                <label htmlFor="p3-sport">Primary Sport or Activity</label>
                <input
                  id="p3-sport"
                  value={draft.sport}
                  maxLength={80}
                  placeholder="e.g. Basketball, Running, Lifting"
                  onChange={(e) => patch('sport', e.target.value)}
                />
              </div>
              <div className="p3-field">
                <label htmlFor="p3-exp">Training Experience (months)</label>
                <input
                  id="p3-exp"
                  type="number"
                  min={0}
                  max={600}
                  value={draft.experienceMonths}
                  onChange={(e) => patch('experienceMonths', Number(e.target.value || 0))}
                />
              </div>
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

            <div className="p3-actions">
              <button type="button" className="p3-btn" onClick={onBackToLanding}>
                ← Overview
              </button>
              <button type="button" className="p3-btn primary" onClick={() => setSubstep(2)}>
                Next: Injuries &amp; Body Map →
              </button>
            </div>
          </div>
        )}

        {substep === 2 && (
          <div className="p3-grid-2">
            <div className="p3-panel">
              <h2>Injury History &amp; Flags</h2>
              <div className="p3-field">
                <label htmlFor="p3-injury">
                  Previous Injuries (optional — avoid personal identifiers)
                </label>
                <input
                  id="p3-injury"
                  value={draft.injuryHistory}
                  maxLength={240}
                  placeholder="e.g. Mild left ankle sprain (resolved)"
                  onChange={(e) => patch('injuryHistory', e.target.value)}
                />
              </div>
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
              <label className="p3-check">
                <input
                  type="checkbox"
                  checked={draft.worsening}
                  onChange={(e) => patch('worsening', e.target.checked)}
                />
                <span>Current discomfort is persistent or worsening.</span>
              </label>
              <label className="p3-check">
                <input
                  type="checkbox"
                  checked={draft.urgentSymptoms}
                  onChange={(e) => patch('urgentSymptoms', e.target.checked)}
                />
                <span>
                  I have urgent symptoms (severe acute pain, dizziness, inability to bear weight).
                </span>
              </label>
              <div className="p3-callout danger">
                If urgent symptoms or active restrictions are present, physical testing is blocked
                immediately.
              </div>
              <div className="p3-actions">
                <button type="button" className="p3-btn" onClick={() => setSubstep(1)}>
                  ← Activity
                </button>
                <button type="button" className="p3-btn primary" onClick={() => setSubstep(3)}>
                  Next: Consent →
                </button>
              </div>
            </div>

            <div className="p3-panel p3-ledger">
              <span className="p3-cap">Self-Reported Body Map</span>
              <h2 style={{ marginTop: 6 }}>Where does it hurt?</h2>
              <p>Click body regions or chips to mark current discomfort. Leave unselected if pain-free.</p>
              <div className="p3-bodymap">
                <svg viewBox="0 0 120 226" aria-label="Interactive anatomical body selector">
                  <circle cx="60" cy="24" r="16" fill="#B6A07C" stroke="#6E573B" strokeWidth="1.5" />
                  <path
                    data-region="Neck"
                    className={draft.painRegions.includes('Neck') ? 'active' : ''}
                    onClick={() => toggleRegion('Neck')}
                    d="M52 40H68V49H52Z"
                  />
                  <path
                    data-region="Shoulder"
                    className={draft.painRegions.includes('Shoulder') ? 'active' : ''}
                    onClick={() => toggleRegion('Shoulder')}
                    d="M40 48L24 54 14 92 27 97 41 69 79 69 93 97 106 92 96 54 80 48Z"
                  />
                  <path
                    data-region="Back"
                    className={draft.painRegions.includes('Back') ? 'active' : ''}
                    onClick={() => toggleRegion('Back')}
                    d="M42 50H78L84 112 60 122 36 112Z"
                  />
                  <path
                    data-region="Hip"
                    className={draft.painRegions.includes('Hip') ? 'active' : ''}
                    onClick={() => toggleRegion('Hip')}
                    d="M36 111H84L80 144H40Z"
                  />
                  <path
                    data-region="Knee"
                    className={draft.painRegions.includes('Knee') ? 'active' : ''}
                    onClick={() => toggleRegion('Knee')}
                    d="M40 145L58 145 55 182 38 182ZM62 145H80L82 182H65Z"
                  />
                  <path
                    data-region="Ankle"
                    className={draft.painRegions.includes('Ankle') ? 'active' : ''}
                    onClick={() => toggleRegion('Ankle')}
                    d="M38 183H55L51 207 35 219 22 214 37 202ZM65 183H82L83 202 98 214 85 219 69 207Z"
                  />
                </svg>
                <div className="p3-regions">
                  {BODY_ZONES.map((zone) => {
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
          </div>
        )}

        {substep === 3 && (
          <div className="p3-panel">
            <h2>Privacy, Consent &amp; Camera Permissions</h2>
            <div className="p3-callout">
              <strong>Privacy-First Guarantee:</strong> Video frames are processed locally inside
              your browser using MediaPipe. Raw video is never recorded, stored, or uploaded. Only
              normalized skeletal landmarks are retained in memory for evidence replay.
            </div>
            <label className="p3-check">
              <input
                type="checkbox"
                checked={draft.consent}
                onChange={(e) => patch('consent', e.target.checked)}
              />
              <span>
                I consent to local camera-based movement screening and understand this prototype
                provides movement observations, not medical diagnosis or clinical clearance.
              </span>
            </label>
            {(localError || error) && (
              <div className="p3-callout danger" role="alert">
                {localError || error}
              </div>
            )}
            <div className="p3-actions">
              <button type="button" className="p3-btn" onClick={() => setSubstep(2)}>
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
