import type { AssessmentBundle } from './p3Types.ts';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type { Movement, SafetyDecision, ScreeningStep } from '../../types/contracts.ts';
import { isMovementAllowed, MOVEMENTS_META } from './p3Logic.ts';
import type { LocalView } from './p3Types.ts';
import squatArt from './art/movement-squat.webp';
import lungeArt from './art/movement-lunge.webp';
import runningArt from './art/movement-run.webp';
import jumpArt from './art/movement-land.webp';
import deadliftArt from './art/movement-deadlift.webp';

interface SafetyAndMovementsProps {
  stage: 'safety' | 'movement';
  safety: SafetyDecision;
  sourceMode: AssessmentBundle['sourceMode'];
  reportingNote?: string;
  movementNotes?: AssessmentBundle['movementNotes'];
  selectedMovement: Movement | null;
  selectedView: LocalView;
  screeningStep?: ScreeningStep;
  onSelectMovement: (m: Movement, defaultView: LocalView) => void;
  onSelectView: (v: LocalView) => void;
  onBack: () => void;
  onProceed: () => void;
  onQuickCamera?: () => void;
}

const movementArt: Record<Movement, string> = {
  squat: squatArt,
  lunge: lungeArt,
  running: runningArt,
  jump: jumpArt,
  deadlift: deadliftArt,
};

export function SafetyAndMovements({
  stage,
  safety,
  sourceMode,
  reportingNote,
  movementNotes,
  selectedMovement,
  selectedView,
  screeningStep,
  onSelectMovement,
  onSelectView,
  onBack,
  onProceed,
  onQuickCamera,
}: SafetyAndMovementsProps) {
  const blocked = !safety.critical_information_complete || safety.permitted_movements.length === 0 || (safety.status !== 'eligible' && safety.status !== 'caution');

  if (stage === 'safety') {
    const quick = !blocked && onQuickCamera && MOVEMENTS_META.find(m => m.id === selectedMovement);
    const DecisionIcon = blocked || safety.status === 'caution' ? ShieldAlert : ShieldCheck;
    const statusLabel = {
      eligible: 'Eligible',
      caution: 'Use caution',
      consult: 'Consult before continuing',
      urgent: 'Stop the assessment',
    }[safety.status];
    const modeText = sourceMode === 'api' ? 'Screening decision' : blocked ? 'Local safety stop' : 'Camera assessment';

    return (
      <section className="p3-screen p3-safety-screen" aria-label="Safety screening">
        <div className="p3-screen-head">
          <div>
            <span className="p3-cap p3-gold">Safety check</span>
            <h1>Safety Screening</h1>
            <p>Review your safety result before opening the camera.</p>
          </div>
        </div>
        <div className="p3-panel p3-paper p3-safety-board" data-safety={safety.status}>
          <div className="p3-safety-decision" role="status">
            <span className="p3-decision-icon"><DecisionIcon size={25} aria-hidden="true" /></span>
            <div>
              <p className="p3-decision-mode">{safety.status} · {modeText}</p>
              <h2>{blocked && (safety.status === 'eligible' || safety.status === 'caution') ? 'No permitted movements' : statusLabel}</h2>
            </div>
          </div>
          <div className="p3-safety-notes">
            {reportingNote && <p className="p3-callout" role="status">{reportingNote}</p>}
            {safety.reasons.length > 0 && <p>{safety.reasons.join(' ')}</p>}
            {safety.referral && <p><strong>Next step:</strong> {safety.referral.message}</p>}
            {safety.alert && safety.alert.action !== safety.referral?.message && <p>{safety.alert.action}</p>}
            {sourceMode === 'local' && !blocked && <p>Your browser tracks the pose. When you finish capture, the server calculates measurements from six lower-body joints.</p>}
            {sourceMode === 'api' && !blocked && <p><strong>Permitted movements:</strong> {safety.permitted_movements.map(id => MOVEMENTS_META.find(m => m.id === id)?.title ?? id).join(', ') || 'None'}.</p>}
            {safety.restrictions.length > 0 && (
              <details className="p3-safety-restrictions">
                <summary>Movement restrictions</summary>
                <ul>{safety.restrictions.map((restriction, index) => (
                  <li key={index}>{restriction.movement ? `${MOVEMENTS_META.find(m => m.id === restriction.movement)?.title ?? restriction.movement} · ` : ''}{restriction.reason}</li>
                ))}</ul>
              </details>
            )}
          </div>
          {quick && <p className="p3-callout"><strong>{quick.title} · {selectedView} view</strong><br />{quick.preparation}</p>}
          <div className="p3-actions p3-step-actions">
            <button type="button" className="p3-btn" onClick={onBack}>← Edit profile</button>
            <button type="button" className={quick ? 'p3-btn' : 'p3-btn primary'} disabled={blocked} onClick={onProceed}>
              {quick ? 'Change exercise or view' : 'Choose movement →'}
            </button>
            {quick && <button type="button" className="p3-btn primary" onClick={onQuickCamera}>Continue to camera →</button>}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="p3-screen" aria-label="Movement selection">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">Movement selection</span>
          <h1>Movement Protocols</h1>
          <p>Select an exercise below to see its camera angle and open the camera lab.</p>
        </div>
      </div>
      <div className="p3-panel p3-paper p3-movement-panel">
        <h2>Choose a movement</h2>
        {sourceMode === 'local' && <p>The server calculates knee angles from side views, front-view alignment for Lunge, and hip travel for Jump.</p>}
        <div className="p3-movement-grid">
          {MOVEMENTS_META.map((m) => {
            const allowed = !blocked && isMovementAllowed(safety, m.id);
            const active = selectedMovement === m.id && allowed;
            return (
              <button
                key={m.id}
                type="button"
                className={`p3-movement-card ${allowed ? '' : 'blocked'}`}
                aria-pressed={active}
                disabled={!allowed}
                onClick={() => onSelectMovement(m.id, m.defaultView)}
              >
                <div className="p3-movement-art">
                  <img src={movementArt[m.id]} alt="" decoding="async" loading="lazy" />
                </div>
                <div className="p3-movement-body">
                  <span className="p3-cap p3-gold">{m.badge}</span>
                  <h3>{m.title}</h3>
                  <p>{m.desc}</p>
                  <p>{allowed ? m.preparation : movementNotes?.[m.id] ?? 'Unavailable under the current screening decision.'}</p>
                  {m.id === 'deadlift' && <p className="p3-art-note">Barbell shown for illustration only; screen without weights.</p>}
                  <div className="p3-movement-meta">
                    <span>VIEW: {m.defaultView.toUpperCase()}</span>
                    <span>{active ? 'SELECTED' : allowed ? 'SELECT' : 'LOCKED'}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {!selectedMovement && <p className="p3-selection-prompt" role="status">Select a permitted exercise above to reveal its camera orientation.</p>}
        {selectedMovement && <div className="p3-orientation">
          <div>
            <h2>Camera orientation</h2>
            <p>
              Use the recommended angle shown on the exercise card, or choose another view for landmark replay.
            </p>
          </div>
          <div className="p3-choice-row" aria-label="Camera orientation">
            <button
              type="button"
              className="p3-choice-btn"
              aria-pressed={selectedView === 'side'}
              onClick={() => onSelectView('side')}
            >
              Side View
            </button>
            <button
              type="button"
              className="p3-choice-btn"
              aria-pressed={selectedView === 'front'}
              onClick={() => onSelectView('front')}
            >
              Front View
            </button>
          </div>
        </div>}

        {screeningStep && !blocked && <div className="p3-callout">
          <strong>Screening instructions</strong>
          <p>{screeningStep.rationale}</p>
          <ul>{screeningStep.instructions.map((instruction, i) => <li key={i}>{instruction}</li>)}</ul>
          {screeningStep.target_repetitions !== null && <p>Requested repetitions: {screeningStep.target_repetitions}</p>}
        </div>}
        <div className="p3-actions p3-step-actions">
          <button type="button" className="p3-btn" onClick={onBack}>
            ← Safety Screening
          </button>
          <button
            type="button"
            className="p3-btn primary"
            disabled={blocked || !selectedMovement || !isMovementAllowed(safety, selectedMovement)}
            onClick={onProceed}
          >
            Open camera lab →
          </button>
        </div>
      </div>
    </section>
  );
}
