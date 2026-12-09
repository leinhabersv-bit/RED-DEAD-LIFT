import type { Movement, SafetyDecision, ScreeningStep } from '../../types/contracts.ts';
import { isMovementAllowed, MOVEMENTS_META } from './p3Logic.ts';
import type { LocalView } from './p3Types.ts';

interface SafetyAndMovementsProps {
  stage: 'safety' | 'movement';
  safety: SafetyDecision;
  sourceMode: 'api' | 'synthetic_fallback';
  selectedMovement: Movement;
  selectedView: LocalView;
  screeningStep?: ScreeningStep;
  onSelectMovement: (m: Movement, defaultView: LocalView) => void;
  onSelectView: (v: LocalView) => void;
  onBack: () => void;
  onProceed: () => void;
}

function MovementIllustration({ id }: { id: Movement }) {
  const paths: Record<Movement, string> = {
    squat: 'M100 22L82 58 106 84 94 112 M82 58L50 86 48 112 M92 38L128 48',
    lunge: 'M100 22L100 58 134 78 144 112 M100 58L64 94 40 112 M100 38L130 54',
    deadlift: 'M135 38L84 62 92 90 90 112 M84 62L70 90 69 112 M120 46L144 76',
    running: 'M100 22L88 57 125 77 108 112 M88 57L57 79 29 73 M95 36L125 48 148 32',
    jump: 'M100 22L100 55 124 82 119 111 M100 55L74 83 79 111 M100 36L67 14 M100 36L133 14',
  };
  return (
    <svg viewBox="0 0 200 124" aria-hidden="true">
      <circle cx="100" cy="60" r="46" fill="#FFB900" opacity="0.9" />
      <path d="M0 112H200" stroke="#7A5A3A" />
      <g
        stroke="#18110E"
        strokeWidth="8"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      >
        <circle
          cx={id === 'deadlift' ? 142 : 100}
          cy={id === 'deadlift' ? 25 : 11}
          r="7.5"
          fill="#18110E"
        />
        <path d={paths[id]} />
      </g>
    </svg>
  );
}

export function SafetyAndMovements({
  stage,
  safety,
  sourceMode,
  selectedMovement,
  selectedView,
  screeningStep,
  onSelectMovement,
  onSelectView,
  onBack,
  onProceed,
}: SafetyAndMovementsProps) {
  const blocked = !safety.critical_information_complete || (safety.status !== 'eligible' && safety.status !== 'caution');

  if (stage === 'safety') {
    return (
      <section className="p3-screen" aria-label="Safety screening">
        <div className="p3-screen-head">
          <div>
            <span className="p3-cap p3-gold">Chapter 02</span>
            <h1>Safety Screening</h1>
            <p>Review the screening decision before selecting a movement protocol.</p>
          </div>
          <span className="p3-chapter-num" aria-hidden="true">02</span>
        </div>
        <div className={`p3-callout ${blocked ? 'danger' : 'ok'}`} role="status">
          <strong>
            SAFETY STATUS: {safety.status.toUpperCase()} (
            {sourceMode === 'api' ? 'CONTRACT API' : blocked ? 'LOCAL SAFETY STOP' : 'SYNTHETIC DEMO ONLY'})
          </strong>
          <p>{safety.reasons.join(' ')}</p>
          {safety.referral && <p>{safety.referral.message}</p>}
          {safety.alert && <p>{safety.alert.action}</p>}
          {sourceMode !== 'api' && !blocked && <p>Authenticated screening is unavailable. You can review a generated squat sequence.</p>}
          {sourceMode === 'api' && !blocked && <p>Permitted: {safety.permitted_movements.map(id => MOVEMENTS_META.find(m => m.id === id)?.title ?? id).join(', ') || 'None'}.</p>}
          {safety.restrictions.length > 0 && (
            <ul>{safety.restrictions.map((restriction, index) => (
              <li key={index}>{restriction.movement ? `${MOVEMENTS_META.find(m => m.id === restriction.movement)?.title ?? restriction.movement} · ` : ''}{restriction.reason}</li>
            ))}</ul>
          )}
        </div>
        <div className="p3-actions">
          <button type="button" className="p3-btn" onClick={onBack}>← Edit Profile</button>
          <button type="button" className="p3-btn primary" disabled={blocked} onClick={onProceed}>Choose Movement →</button>
        </div>
      </section>
    );
  }

  return (
    <section className="p3-screen" aria-label="Movement selection">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">Chapter 03</span>
          <h1>Movement Protocols</h1>
          <p>Choose a movement and review its camera setup.</p>
        </div>
        <span className="p3-chapter-num" aria-hidden="true">03</span>
      </div>
      <div className="p3-panel" style={{ marginTop: 18 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <h2>Camera orientation</h2>
            <p>
              Squat supports side-view measurements. Lunge and hip hinge support landmark capture.
            </p>
          </div>
          <div className="p3-choice-row" style={{ margin: 0 }}>
            <button
              type="button"
              className="p3-choice-btn"
              aria-pressed={selectedView === 'side'}
              onClick={() => onSelectView('side')}
              style={{ minWidth: 110, padding: '8px 12px' }}
            >
              Side View
            </button>
            <button
              type="button"
              className="p3-choice-btn"
              aria-pressed={selectedView === 'front'}
              disabled={sourceMode !== 'api'}
              onClick={() => onSelectView('front')}
              style={{ minWidth: 110, padding: '8px 12px' }}
            >
              Front View
            </button>
          </div>
        </div>

        <div className="p3-movement-grid">
          {MOVEMENTS_META.map((m) => {
            const allowed = !blocked && m.supported && (sourceMode === 'api' || m.id === 'squat') && isMovementAllowed(safety, m.id);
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
                <div className="p3-movement-art" data-movement={m.id}>
                  <MovementIllustration id={m.id} />
                </div>
                <div className="p3-movement-body">
                  <span className="p3-cap p3-gold">{m.badge}</span>
                  <h3>{m.title}</h3>
                  <p>{m.desc}</p>
                  <p>{m.preparation}</p>
                  <div className="p3-movement-meta">
                    <span>VIEW: {m.defaultView.toUpperCase()}</span>
                    <span>{allowed ? 'READY' : 'LOCKED'}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {screeningStep && !blocked && <div className="p3-callout">
          <strong>Screening instructions</strong>
          <p>{screeningStep.rationale}</p>
          <ul>{screeningStep.instructions.map((instruction, i) => <li key={i}>{instruction}</li>)}</ul>
          {screeningStep.target_repetitions !== null && <p>Requested repetitions: {screeningStep.target_repetitions}</p>}
        </div>}
        <div className="p3-actions">
          <button type="button" className="p3-btn" onClick={onBack}>
            ← Safety Screening
          </button>
          <button
            type="button"
            className="p3-btn primary"
            disabled={blocked || !isMovementAllowed(safety, selectedMovement) || (sourceMode !== 'api' && (selectedMovement !== 'squat' || selectedView !== 'side'))}
            onClick={onProceed}
          >
            Enter Calibration &amp; Lab →
          </button>
        </div>
      </div>
    </section>
  );
}
