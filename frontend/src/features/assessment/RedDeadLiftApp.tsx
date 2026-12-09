import { useRef, useState } from 'react';
import type { Movement } from '../../types/contracts.ts';
import { OnboardingFlow } from '../onboarding/OnboardingFlow.tsx';
import { CameraLab } from './CameraLab.tsx';
import { EvidenceReport } from './EvidenceReport.tsx';
import { submitOnboardingAndSafety, type TokenProvider } from './p3Api.ts';
import { evaluateLocalSafety, isMovementAllowed } from './p3Logic.ts';
import type {
  AssessmentBundle,
  CompletedAssessment,
  LocalView,
  OnboardingDraft,
} from './p3Types.ts';
import { SafetyAndMovements } from './SafetyAndMovements.tsx';
import './p3.css';

const INITIAL_DRAFT: OnboardingDraft = {
  classification: 'athlete',
  sport: 'Strength & Conditioning',
  experienceMonths: 18,
  sessionsPerWeek: 2,
  injuryHistory: '',
  restrictions: '',
  worsening: false,
  urgentSymptoms: false,
  painRegions: [],
  painLevel: 0,
  consent: false,
};

export function RedDeadLiftApp({ getToken }: { getToken?: TokenProvider } = {}) {
  const [screen, setScreen] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [unlocked, setUnlocked] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [draft, setDraft] = useState<OnboardingDraft>(INITIAL_DRAFT);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const [bundle, setBundle] = useState<AssessmentBundle | null>(null);
  const [movement, setMovement] = useState<Movement>('squat');
  const [view, setView] = useState<LocalView>('side');
  const [completed, setCompleted] = useState<(CompletedAssessment & { assessmentId: string; sessionId: string }) | null>(null);
  const requestVersion = useRef(0);
  const [localId, setLocalId] = useState(() => crypto.randomUUID());

  const assessmentId = bundle?.screening?.status === 'ready' ? bundle.screening.id : localId;
  const selectedSession = bundle?.screening?.status === 'ready' ? bundle.screening.sessions.find(s => s.movement === movement && s.data_mode === 'real') : undefined;
  const sessionId = selectedSession?.id ?? `${localId}-${movement}`;
  const allowLive = bundle?.sourceMode === 'api' && !!selectedSession && draft.consent && !!getToken?.();

  function invalidateAssessment(nextDraft?: OnboardingDraft) {
    requestVersion.current += 1;
    if (nextDraft) setDraft(nextDraft);
    setBundle(null);
    setCompleted(null);
    setUnlocked(1);
    setBusy(false);
  }

  function navigate(next: 0 | 1 | 2 | 3 | 4) {
    if (next === 1 || (busy && next === 0)) invalidateAssessment();
    if (next === 3 && (!bundle || !isMovementAllowed(bundle.safety, movement))) return;
    setScreen(next);
  }

  async function handleOnboardingSubmit(nextDraft: OnboardingDraft) {
    invalidateAssessment(nextDraft);
    const version = requestVersion.current;
    setLocalId(crypto.randomUUID());
    setBusy(true);
    setSubmitError('');
    try {
      const res = await submitOnboardingAndSafety(nextDraft, getToken);
      if (version !== requestVersion.current) return;
      setBundle(res);
      setMovement('squat');
      setView('side');
      setUnlocked(2);
      setScreen(2);
    } catch (err) {
      if (version === requestVersion.current) setSubmitError(err instanceof Error ? err.message : 'Safety screening failed.');
    } finally {
      if (version === requestVersion.current) setBusy(false);
    }
  }

  function handleQuickDemo() {
    const demoDraft = { ...INITIAL_DRAFT, consent: true };
    invalidateAssessment(demoDraft);
    setLocalId(crypto.randomUUID());
    setBundle({
      safety: evaluateLocalSafety(demoDraft),
      screening: null,
      sourceMode: 'synthetic_fallback',
    });
    setMovement('squat');
    setView('side');
    setUnlocked(3);
    setScreen(3);
  }

  return (
    <div className="p3-root">
      <header className="p3-topbar">
        <div
          className="p3-wrap"
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
          }}
        >
          <button
            type="button"
            className="p3-brand"
            aria-label="Return to landing page"
            onClick={() => navigate(0)}
          >
            <span className="p3-brand-badge" aria-hidden="true">
              <svg viewBox="0 0 36 36" width="26" height="26">
                <circle cx="18" cy="18" r="14" fill="#FFB900" />
                <path
                  d="M8 25L15 12 20 19 27 9 30 23"
                  fill="none"
                  stroke="#0D0B0A"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="20" cy="19" r="3" fill="#D40810" />
              </svg>
            </span>
            <span className="p3-brand-text">
              RED DEAD Lift<small>Catch the flaw before the fall</small>
            </span>
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span className="p3-cap" style={{ color: 'var(--muted)' }}>
              UNSCRIPTED 2026 · TRACK 04
            </span>
            <span className="p3-pill">P3 ASSESSMENT</span>
          </div>
        </div>
      </header>

      <div className="p3-disclaimer">
        <div className="p3-wrap">
          <span>
            <strong className="p3-gold">PREVENTIVE SCREENING PROTOTYPE</strong> — Local browser
            processing only. Not medical diagnosis or return-to-sport clearance.
          </span>
          <span className="p3-mono">PRIVACY-FIRST / ZERO RAW VIDEO UPLOAD</span>
        </div>
      </div>

      <nav className="p3-nav" aria-label="Assessment steps">
        <div className="p3-wrap" style={{ display: 'flex', width: '100%', overflowX: 'auto' }}>
          {[
            { id: 0 as const, num: '00', label: 'Overview' },
            { id: 1 as const, num: '01', label: 'Onboarding' },
            { id: 2 as const, num: '02', label: 'Safety & Movements' },
            { id: 3 as const, num: '03', label: 'Calibration & Lab' },
            { id: 4 as const, num: '04', label: 'Evidence & Replay' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              disabled={busy || tab.id > unlocked || (tab.id === 3 && !isMovementAllowed(bundle?.safety ?? null, movement))}
              aria-current={screen === tab.id ? 'step' : undefined}
              onClick={() => navigate(tab.id)}
            >
              <b>{tab.num}</b>
              {tab.label}
            </button>
          ))}
        </div>
      </nav>

      <main className="p3-wrap p3-stage-main">
        {screen === 0 && (
          <section className="p3-screen" aria-label="Landing overview">
            <div className="p3-poster">
              <div className="p3-poster-copy">
                <span className="p3-poster-kicker">UNSCRIPTED 2026 · PREVENTIVE BIOMECHANICS</span>
                <h1 className="p3-poster-title">
                  RED DEAD<span>LIFT.</span>
                </h1>
                <div className="p3-poster-tag">Catch the flaw before the fall.</div>
                <p className="p3-poster-desc">
                  Turn any laptop or smartphone camera into a privacy-first movement screening lab.
                  Detect tracking quality, inspect real-time joint geometry, and link every
                  observation to timestamped evidence.
                </p>
                <div className="p3-actions" style={{ marginTop: 0 }}>
                  <button
                    type="button"
                    className="p3-btn primary"
                    onClick={() => {
                      navigate(1);
                    }}
                  >
                    Begin Assessment ↗
                  </button>
                  <button type="button" className="p3-btn" onClick={handleQuickDemo}>
                    Jump to Squat Lab (Demo)
                  </button>
                </div>
              </div>
              <div className="p3-poster-art">
                <svg viewBox="0 0 600 540" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
                  <defs>
                    <pattern
                      id="p3-woodcut"
                      width="7"
                      height="7"
                      patternUnits="userSpaceOnUse"
                      patternTransform="rotate(32)"
                    >
                      <line
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="7"
                        stroke="#8C310C"
                        strokeOpacity="0.28"
                        strokeWidth="2"
                      />
                    </pattern>
                    <clipPath id="p3-sunclip">
                      <circle cx="315" cy="245" r="215" />
                    </clipPath>
                  </defs>
                  <circle cx="315" cy="245" r="215" fill="#FFB900" />
                  <circle cx="315" cy="245" r="215" fill="url(#p3-woodcut)" />
                  <circle
                    cx="315"
                    cy="245"
                    r="226"
                    fill="none"
                    stroke="#FFB900"
                    strokeWidth="2.5"
                    strokeDasharray="38 10 6 10"
                  />
                  <g clipPath="url(#p3-sunclip)">
                    <path
                      d="M0 400L110 310 195 360 280 280 370 350 470 265 600 370V540H0Z"
                      fill="#D85B20"
                    />
                    <path
                      d="M0 440L130 390 240 420 350 360 480 410 600 375V540H0Z"
                      fill="#8C1D11"
                    />
                  </g>
                  <path
                    d="M0 475L120 442 250 468 380 438 510 464 600 440V540H0Z"
                    fill="#0D0B0A"
                  />
                  <g transform="translate(20,10)">
                    <path
                      d="M300 112c-18-14-42-10-52 8-9 16-5 36 10 46l2 22 38-4-2-24c14-12 18-35 4-48z"
                      fill="#120E0D"
                    />
                    <path
                      d="M266 178c-30 12-56 44-76 78l42 22 34-46 18 70 68-14-10-76-34-34z"
                      fill="#15100F"
                    />
                    <path d="M312 192l44 34 52-10 12 20-58 18-48-34z" fill="#15100F" />
                    <path d="M258 292l-78 46-38 86 24 12 42-68 62-34z" fill="#0D0B0A" />
                    <path d="M332 290l64 56-10 82 26 8 18-98-70-62z" fill="#0D0B0A" />
                    <g fill="none" stroke="#FFB900" strokeWidth="2.5" strokeDasharray="5 5">
                      <path d="M286 184L296 296 202 344 152 426" />
                      <path d="M296 296L392 346 388 430" />
                      <path d="M286 184L352 228 408 220" />
                    </g>
                    <g fill="#F4EDE0" stroke="#0D0B0A" strokeWidth="2">
                      <circle cx="286" cy="184" r="6" />
                      <circle cx="296" cy="296" r="7" />
                      <circle cx="202" cy="344" r="7" />
                      <circle cx="392" cy="346" r="7" />
                      <circle cx="152" cy="426" r="5" />
                      <circle cx="388" cy="430" r="5" />
                    </g>
                    <path d="M216 320Q238 345 215 368" fill="none" stroke="#FFB900" strokeWidth="2" />
                  </g>
                </svg>
                <span className="p3-poster-plate">PLATE 01 · SQUAT BIOMECHANICS</span>
              </div>
            </div>

            <div className="p3-protocol-strip">
              <div>
                <b>01</b>
                <div>
                  <strong>Safety-First Screening</strong>
                  <p>Conservative pre-screen blocks testing immediately on pain or urgent flags.</p>
                </div>
              </div>
              <div>
                <b>02</b>
                <div>
                  <strong>Calibrated Live Tracking</strong>
                  <p>MediaPipe pose landmarks with continuous visibility &amp; framing gates.</p>
                </div>
              </div>
              <div>
                <b>03</b>
                <div>
                  <strong>Explainable Evidence</strong>
                  <p>Every observation links to recorded frames, joint angles &amp; timestamps.</p>
                </div>
              </div>
            </div>

            <div className="p3-diff-grid">
              <div className="p3-diff-card">
                <span className="p3-cap p3-gold">01 · Reliability</span>
                <strong>Reliability Engine</strong>
                <p>Withholds unsupported angles and rejects poorly framed captures.</p>
              </div>
              <div className="p3-diff-card">
                <span className="p3-cap p3-gold">02 · Baseline</span>
                <strong>Movement Fingerprint</strong>
                <p>Captures repeatable individual baselines for longitudinal comparison.</p>
              </div>
              <div className="p3-diff-card">
                <span className="p3-cap p3-gold">03 · Evidence</span>
                <strong>Explainable Findings</strong>
                <p>Links every cue to exact frame indices, joint angles, and timestamps.</p>
              </div>
              <div className="p3-diff-card">
                <span className="p3-cap p3-gold">04 · Loop</span>
                <strong>P4 Coaching Handoff</strong>
                <p>Exports structured records for corrective coaching and reassessment.</p>
              </div>
              <div className="p3-diff-card">
                <span className="p3-cap p3-gold">05 · Privacy</span>
                <strong>Local-First Camera</strong>
                <p>All video frames stay in browser memory; zero raw video uploaded.</p>
              </div>
            </div>
          </section>
        )}

        {screen === 1 && (
          <OnboardingFlow
            draft={draft}
            busy={busy}
            error={submitError}
            onChange={invalidateAssessment}
            onBackToLanding={() => navigate(0)}
            onSubmit={handleOnboardingSubmit}
          />
        )}

        {screen === 2 && bundle && (
          <SafetyAndMovements
            safety={bundle.safety}
            sourceMode={bundle.sourceMode}
            selectedMovement={movement}
            selectedView={view}
            onSelectMovement={(m, defaultView) => {
              setCompleted(null);
              setUnlocked(2);
              setMovement(m);
              setView(defaultView);
            }}
            onSelectView={(next) => { setCompleted(null); setUnlocked(2); setView(next); }}
            onBack={() => navigate(1)}
            onProceed={() => {
              if (isMovementAllowed(bundle.safety, movement)) {
                setUnlocked((prev) => (prev < 3 ? 3 : prev));
                setScreen(3);
              }
            }}
          />
        )}

        {screen === 3 && bundle && isMovementAllowed(bundle.safety, movement) && (
          <CameraLab
            sessionId={sessionId}
            allowLive={allowLive}
            getToken={getToken}
            movement={movement}
            view={view}
            onPainStop={() => {
              setCompleted(null);
              setBundle({
                safety: {
                  id: 'local-pain-stop',
                  status: 'consult',
                  assessed_at: new Date().toISOString(),
                  session_id: sessionId,
                  permitted_movements: [],
                  restricted_movements: ['squat', 'lunge', 'running', 'jump', 'deadlift'],
                  restrictions: [
                    {
                      movement: null,
                      kind: 'pause',
                      reason: 'Discomfort reported during live assessment.',
                    },
                  ],
                  reasons: [
                    'Discomfort reported during live assessment. Capture discarded and testing halted.',
                  ],
                  referral: {
                    urgency: 'routine',
                    message: 'Consult a qualified clinician before resuming physical screening.',
                  },
                  alert: null,
                  critical_information_complete: true,
                  data_mode: 'synthetic',
                },
                screening: null,
                sourceMode: bundle.sourceMode,
              });
              setUnlocked(2);
              setScreen(2);
            }}
            onComplete={(res) => {
              setCompleted({ ...res, assessmentId, sessionId });
              setUnlocked(4);
              setScreen(4);
            }}
          />
        )}

        {screen === 4 && completed && (
          <EvidenceReport
            assessmentId={completed.assessmentId}
            sessionId={completed.sessionId}
            result={completed}
            onReassess={() => { setCompleted(null); setUnlocked(3); setScreen(3); }}
          />
        )}
      </main>

      <footer className="p3-wrap p3-footer">
        <span>RED DEAD Lift · UNSCRIPTED 2026 Track 04 · P3 Onboarding &amp; Assessment</span>
        <span>
          Original Western-inspired visual system · Not affiliated with Rockstar Games · Not medical
          advice
        </span>
      </footer>
    </div>
  );
}
