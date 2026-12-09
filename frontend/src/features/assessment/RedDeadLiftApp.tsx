import { useEffect, useRef, useState } from 'react';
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
import rider from './art/rider.webp';
import riderSmall from './art/rider-480.webp';
import riderMedium from './art/rider-768.webp';
import riderLaptop from './art/rider-1152.webp';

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

function makeLocalId() {
  // File previews may lack randomUUID on some browser configurations.
  return 'p3-' + Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join('-');
}

type Screen = 0 | 1 | 2 | 3 | 4 | 5;

export function RedDeadLiftApp({ getToken }: { getToken?: TokenProvider } = {}) {
  const [screen, setScreen] = useState<Screen>(0);
  const [unlocked, setUnlocked] = useState<Screen>(0);
  const [draft, setDraft] = useState<OnboardingDraft>(INITIAL_DRAFT);
  const [cameraCheck, setCameraCheck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const [bundle, setBundle] = useState<AssessmentBundle | null>(null);
  const [movement, setMovement] = useState<Movement>('squat');
  const [view, setView] = useState<LocalView>('side');
  const [completed, setCompleted] = useState<(CompletedAssessment & { assessmentId: string; sessionId: string }) | null>(null);
  const requestVersion = useRef(0);
  const [localId, setLocalId] = useState(makeLocalId);
  const screeningRequest = useRef<AbortController | null>(null);

  const assessmentId = bundle?.screening?.status === 'ready' ? bundle.screening.id : localId;
  const selectedSession = bundle?.screening?.status === 'ready' ? bundle.screening.sessions.find(s => s.movement === movement && s.data_mode === 'real') : undefined;
  const selectedStep = bundle?.screening?.status === 'ready' ? bundle.screening.steps.find(step => step.movement === movement) : undefined;
  const sessionId = selectedSession?.id ?? `${localId}-${movement}`;
  const allowLive = bundle?.sourceMode === 'api' && !!selectedSession && draft.consent && !!getToken?.();

  const navRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const chapter = cameraCheck ? 'camera' : screen;
  const previousChapter = useRef(chapter);

  useEffect(() => {
    if (previousChapter.current === chapter) return;
    previousChapter.current = chapter;

    const nav = navRef.current;
    const active = nav?.querySelector('[aria-current="step"]');
    if (nav && active) {
      const rail = nav.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < rail.left || tab.right > rail.right) {
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        nav.scrollBy({ left: tab.left - rail.left - (rail.width - tab.width) / 2, behavior: reduceMotion ? 'instant' : 'smooth' });
      }
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
    mainRef.current?.focus({ preventScroll: true });
  }, [chapter]);

  function invalidateAssessment(nextDraft?: OnboardingDraft) {
    requestVersion.current += 1;
    screeningRequest.current?.abort();
    screeningRequest.current = null;
    if (nextDraft) setDraft(nextDraft);
    setBundle(null);
    setCompleted(null);
    setUnlocked(1);
    setBusy(false);
  }

  function navigate(next: Screen) {
    setCameraCheck(false);
    if (next === 1 || (busy && next === 0)) invalidateAssessment();
    if (next === 4 && (!bundle || !isMovementAllowed(bundle.safety, movement))) return;
    setScreen(next);
  }

  async function handleOnboardingSubmit(nextDraft: OnboardingDraft) {
    invalidateAssessment(nextDraft);
    const version = requestVersion.current;
    setLocalId(makeLocalId());
    const request = new AbortController();
    screeningRequest.current = request;
    setBusy(true);
    setSubmitError('');
    try {
      const res = await submitOnboardingAndSafety(nextDraft, getToken, request.signal);
      if (version !== requestVersion.current) return;
      setBundle(res);
      setMovement('squat');
      setView('side');
      setUnlocked(2);
      setScreen(2);
    } catch (err) {
      if (version === requestVersion.current) setSubmitError(err instanceof Error ? err.message : 'Safety screening failed.');
    } finally {
      if (version === requestVersion.current) {
        screeningRequest.current = null;
        setBusy(false);
      }
    }
  }

  function handleQuickDemo() {
    const demoDraft = { ...INITIAL_DRAFT, consent: true };
    invalidateAssessment(demoDraft);
    setLocalId(makeLocalId());
    setBundle({
      safety: evaluateLocalSafety(demoDraft),
      screening: null,
      sourceMode: 'synthetic_fallback',
    });
    setMovement('squat');
    setView('side');
    setUnlocked(4);
    setScreen(4);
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
        <div className="p3-wrap p3-nav-rail" ref={navRef}>
          {[
            { id: 0 as const, num: '00', label: 'Overview' },
            { id: 1 as const, num: '01', label: 'Onboarding' },
            { id: 2 as const, num: '02', label: 'Safety' },
            { id: 3 as const, num: '03', label: 'Movements' },
            { id: 4 as const, num: '04–05', label: 'Calibration & Lab' },
            { id: 5 as const, num: '06', label: 'Evidence & Replay' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              disabled={busy || tab.id > unlocked || (tab.id === 4 && !isMovementAllowed(bundle?.safety ?? null, movement))}
              aria-current={screen === tab.id ? 'step' : undefined}
              onClick={() => navigate(tab.id)}
            >
              <b>{tab.num}</b>
              {tab.label}
            </button>
          ))}
        </div>
      </nav>

      <main className="p3-wrap p3-stage-main" data-chapter={chapter} ref={mainRef} tabIndex={-1}>
        <div key={chapter} className="p3-ink-wipe" aria-hidden="true" />
        {screen === 0 && !cameraCheck && (
          <section className="p3-screen" aria-label="Landing overview">
            <div className="p3-poster">
              <div className="p3-poster-copy">
                <span className="p3-poster-kicker">THE MOVEMENT FIELD GUIDE</span>
                <h1 className="p3-poster-title">
                  RED DEAD<span>LIFT</span>
                </h1>
                <div className="p3-poster-tag">Catch the flaw before the fall.</div>
                <p className="p3-poster-desc">
                  Use your camera to screen movement, check tracking quality and review the joint landmarks behind each observation.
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
                    Try Demo
                  </button>
                </div>
                <button type="button" className="p3-camera-link" onClick={() => setCameraCheck(true)}>
                  Check camera setup
                </button>
              </div>
              <div className="p3-poster-art" aria-hidden="true">
                <img
                  src={rider}
                  srcSet={`${riderSmall} 480w, ${riderMedium} 768w, ${riderLaptop} 1152w, ${rider} 1536w`}
                  sizes="(max-width: 760px) calc(100vw - 32px), (max-width: 1000px) calc(100vw - 64px), (max-width: 1380px) 960px, (max-width: 1540px) calc(69vw - 44px), 1020px"
                  width={1536}
                  height={1024}
                  alt=""
                  fetchPriority="high"
                />
              </div>
            </div>

            <div className="p3-protocol-strip">
              <div>
                <div>
                  <strong>Safety-First Screening</strong>
                  <p>Conservative pre-screen blocks testing immediately on pain or urgent flags.</p>
                </div>
              </div>
              <div>
                <div>
                  <strong>Calibrated Live Tracking</strong>
                  <p>MediaPipe pose landmarks with continuous visibility &amp; framing gates.</p>
                </div>
              </div>
              <div>
                <div>
                  <strong>Explainable Evidence</strong>
                  <p>Every observation links to recorded frames, joint angles &amp; timestamps.</p>
                </div>
              </div>
            </div>

          </section>
        )}

        {cameraCheck && (
          <CameraLab sessionId="" allowLive={false} diagnostic movement="squat" view="side"
            onPainStop={() => setCameraCheck(false)} onComplete={() => {}} />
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

        {(screen === 2 || screen === 3) && bundle && (
          <SafetyAndMovements
            stage={screen === 2 ? 'safety' : 'movement'}
            safety={bundle.safety}
            sourceMode={bundle.sourceMode}
            selectedMovement={movement}
            selectedView={view}
            screeningStep={selectedStep}
            onSelectMovement={(m, defaultView) => {
              setCompleted(null);
              setUnlocked(3);
              setMovement(m);
              setView(defaultView);
            }}
            onSelectView={(next) => { setCompleted(null); setUnlocked(3); setView(next); }}
            onBack={() => navigate(screen === 2 ? 1 : 2)}
            onProceed={() => {
              if (screen === 2) {
                setUnlocked(prev => prev < 3 ? 3 : prev);
                setScreen(3);
              } else if (isMovementAllowed(bundle.safety, movement)) {
                setUnlocked(prev => prev < 4 ? 4 : prev);
                setScreen(4);
              }
            }}
          />
        )}

        {screen === 4 && bundle && isMovementAllowed(bundle.safety, movement) && (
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
                sourceMode: 'synthetic_fallback',
              });
              setUnlocked(2);
              setScreen(2);
            }}
            onComplete={(res) => {
              setCompleted({ ...res, assessmentId, sessionId });
              setUnlocked(5);
              setScreen(5);
            }}
          />
        )}

        {screen === 5 && completed && (
          <EvidenceReport
            getToken={getToken}
            assessmentId={completed.assessmentId}
            sessionId={completed.sessionId}
            result={completed}
            onReassess={() => { setCompleted(null); setUnlocked(4); setScreen(4); }}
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
