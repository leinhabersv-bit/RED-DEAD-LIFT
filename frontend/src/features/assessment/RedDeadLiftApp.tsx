import { CoachLanguage } from '../voice/CoachLanguage.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ClipboardCheck, Dumbbell, Film, ScanLine } from 'lucide-react';
import type { Movement } from '../../types/contracts.ts';
import { getConfiguredAuthService } from '../../services/auth.ts';
import { registerVoiceListener } from '../voice/voicePlayer.ts';
import { OnboardingFlow } from '../onboarding/OnboardingFlow.tsx';
import { AccountAssessment } from './AccountAssessment.tsx';
import { CameraLab } from './CameraLab.tsx';
import { EvidenceReport } from './EvidenceReport.tsx';
import { ServiceReadiness } from './ServiceReadiness.tsx';
import type { LocalBaseline } from './localComparison.ts';
import {
  fetchSignedInProfile,
  persistDiscomfortStop,
  submitOnboardingAndSafety,
  toBackendSafetyIntake,
  type TokenProvider,
} from './p3Api.ts';
import { evaluateLocalSafety, isMovementAllowed, MOVEMENTS_META, supportsMeasuredView, validateOnboarding } from './p3Logic.ts';
import type {
  AssessmentBundle,
  CompletedAssessment,
  LocalView,
  OnboardingDraft,
} from './p3Types.ts';
import { SafetyAndMovements } from './SafetyAndMovements.tsx';
import './p3.css';
import './frontier-assessment.css';
import './studio-assessment.css';
import squat from './art/movement-squat.webp';
import lunge from './art/movement-lunge.webp';
import deadlift from './art/movement-deadlift.webp';
import running from './art/movement-run.webp';
import jump from './art/movement-land.webp';
import highPass from './art/high-pass.webp';
import redMoon from './art/red-moon.webp';
import frontier from './art/frontier.webp';
import rider from './art/rider.webp';
import riderSmall from './art/rider-480.webp';
import riderMedium from './art/rider-768.webp';
import riderLaptop from './art/rider-1152.webp';

const INITIAL_DRAFT: OnboardingDraft = {
  classification: 'non_athlete',
  sport: 'General fitness',
  experienceMonths: 18,
  sessionsPerWeek: 2,
  injuryHistory: '',
  restrictions: '',
  worsening: false,
  urgentSymptoms: false,
  redFlagsReviewed: false,
  painRegions: [],
  painLevel: 0,
  consent: false,
  saveDetailedHistory: false,
};

function makeLocalId() {
  // File previews may lack randomUUID on some browser configurations.
  return 'p3-' + Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join('-');
}

const exerciseArt = { squat, lunge, deadlift, running, jump };

type Screen = 0 | 1 | 2 | 3 | 4 | 5;

export function RedDeadLiftApp({
  getToken,
  onGoHome,
}: {
  getToken?: TokenProvider;
  onGoHome?: () => void;
} = {}) {
  const [preferredMovement, setPreferredMovement] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get('movement');
    return MOVEMENTS_META.find(item => item.id === requested);
  });
  const entry = preferredMovement || new URLSearchParams(window.location.search).get('start') === '1' ? 1 : 0;
  const [screen, setScreen] = useState<Screen>(entry);
  const [localBaseline, setLocalBaseline] = useState<LocalBaseline | null>(null);
  const clearLocalBaseline = useCallback(() => setLocalBaseline(null), []);
  const [unlocked, setUnlocked] = useState<Screen>(entry);
  const [onboardingStep, setOnboardingStep] = useState<1 | 2 | 3>(1);
  const [draft, setDraft] = useState<OnboardingDraft>(INITIAL_DRAFT);
  const draftEdited = useRef(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(Boolean(getToken));
  const [authIssue, setAuthIssue] = useState('');
  const authReadyRef = useRef(Boolean(getToken));
  const authTokenRef = useRef<string | null>(null);
  const accountOwner = useRef<string | null>(null);
  const readAuthToken = useCallback(() => authTokenRef.current, []);
  const effectiveGetToken: TokenProvider = getToken ?? readAuthToken;

  const [accountOpen, setAccountOpen] = useState(false);
  const [cameraCheck, setCameraCheck] = useState(false);
  const [diagnosticMovement, setDiagnosticMovement] = useState<Movement | null>(null);
  const [movementChosen, setMovementChosen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const [bundle, setBundle] = useState<AssessmentBundle | null>(null);
  const [movement, setMovement] = useState<Movement>('squat');
  const [view, setView] = useState<LocalView>('side');
  const [completed, setCompleted] = useState<(CompletedAssessment & { assessmentId: string; sessionId: string }) | null>(null);
  useEffect(() => {
    const url = completed?.localVideoUrl;
    return () => {
      if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
    };
  }, [completed?.localVideoUrl]);
  const requestVersion = useRef(0);
  const [localId, setLocalId] = useState(makeLocalId);
  const screeningRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const unlistenVoice = registerVoiceListener();
    let mounted = true;
    let authRevision = 0;
    let pendingAuth: ReturnType<typeof setTimeout> | undefined;
    let unsubAuth = () => {};
    try {
      const auth = getConfiguredAuthService();
      unsubAuth = auth.onAuthStateChange((state) => {
        const revision = ++authRevision;
        clearTimeout(pendingAuth);
        const nextOwner = state.status === 'authenticated' ? state.userId : null;
        if (!getToken) {
          const ready = state.status === 'anonymous' || state.status === 'disabled' || (state.status === 'authenticated' && accountOwner.current === nextOwner && Boolean(authTokenRef.current));
          authReadyRef.current = ready;
          setAuthReady(ready);
          setAuthIssue(ready || state.status === 'authenticated' ? '' : 'Account status could not be verified. Reopen Account & coaching to reconnect.');
        }
        if (accountOwner.current !== nextOwner) {
          accountOwner.current = nextOwner;
          authTokenRef.current = null;
          setAuthToken(null);
          requestVersion.current += 1;
          screeningRequest.current?.abort();
          screeningRequest.current = null;
          draftEdited.current = false;
          setDraft({ ...INITIAL_DRAFT, painRegions: [] });
          setBundle(null);
          setLocalBaseline(null);
          setCompleted(null);
          setMovementChosen(false);
          setCameraCheck(false);
          setDiagnosticMovement(null);
          setBusy(false);
          setSubmitError('');
          setOnboardingStep(1);
          setLocalId(makeLocalId());
          setUnlocked(0);
          setScreen(0);
        }
        if (state.status !== 'authenticated') {
          if (state.status === 'unavailable' || state.status === 'rejected') setLocalBaseline(null);
          authTokenRef.current = null;
          if (mounted) setAuthToken(null);
          return;
        }
        // Defer Supabase calls until its auth-state callback has returned.
        pendingAuth = setTimeout(() => {
          void auth.getAccessToken().then((token) => {
            if (!mounted || revision !== authRevision) return;
            authTokenRef.current = token;
            if (!getToken) { authReadyRef.current = Boolean(token); setAuthReady(Boolean(token)); setAuthIssue(token ? '' : 'Your account session could not be verified. Sign in again before screening.'); }
            if (mounted) {
              setAuthToken(token);
              if (token) {
                void fetchSignedInProfile(() => token).then((profile) => {
                  if (!mounted || revision !== authRevision || !profile || draftEdited.current) return;
                  setDraft((prev) => ({
                    ...prev,
                    age: profile.age,
                    classification: profile.classification,
                    sport: profile.primary_sport ?? '',
                    sessionsPerWeek: profile.training_days_per_week,
                    trainingExperience: profile.training_experience,
                    activityLevel: profile.activity_level,
                    fitnessGoals: profile.fitness_goals,
                  }));
                });
              }
            }
          }).catch(() => {
            if (mounted && revision === authRevision) {
              authTokenRef.current = null;
              setAuthToken(null);
              if (!getToken) { authReadyRef.current = false; setAuthReady(false); setAuthIssue('Unable to verify your account session. Sign in again.'); }
            }
          });
        }, 0);
      });
    } catch {
      // An unexpected account initialization failure is not an anonymous session.
      if (!getToken) {
        authReadyRef.current = false;
        queueMicrotask(() => {
          if (mounted) { setAuthReady(false); setAuthIssue('Account initialization failed. Reopen Account & coaching to reconnect.'); }
        });
      }
    }
    return () => {
      mounted = false;
      ++authRevision;
      clearTimeout(pendingAuth);
      unsubAuth();
      unlistenVoice();
    };
  }, [getToken]);
  const assessmentId = bundle?.screening?.status === 'ready' ? bundle.screening.id : localId;
  const selectedSession = bundle?.screening?.status === 'ready' ? bundle.screening.sessions.find(s => s.movement === movement && s.data_mode === 'real') : undefined;
  const selectedStep = bundle?.screening?.status === 'ready' ? bundle.screening.steps.find(step => step.movement === movement) : undefined;
  const sessionId = selectedSession?.id ?? `${localId}-${movement}`;
  const canEnterLab = movementChosen && supportsMeasuredView(movement, view) && isMovementAllowed(bundle?.safety ?? null, movement);
  const requiresSession = bundle?.sourceMode === 'api';
  const hasToken = Boolean(getToken ? getToken() : authToken);
  const allowLive = authReady && draft.consent && (bundle?.sourceMode === 'local' ? !hasToken : requiresSession && !!selectedSession && hasToken);

  const reviewSafetyIntake = useMemo(() => toBackendSafetyIntake(draft), [draft]);
  const mainRef = useRef<HTMLElement>(null);
  const chapter = accountOpen ? 'account' : cameraCheck ? 'camera' : screen;
  const previousChapter = useRef(chapter);

  useEffect(() => {
    if (previousChapter.current === chapter) return;
    previousChapter.current = chapter;

    window.scrollTo({ top: 0, behavior: 'instant' });
    mainRef.current?.focus({ preventScroll: true });
  }, [chapter]);

  useEffect(() => () => {
    requestVersion.current += 1;
    screeningRequest.current?.abort();
  }, []);

  function invalidateAssessment(nextDraft?: OnboardingDraft) {
    requestVersion.current += 1;
    screeningRequest.current?.abort();
    screeningRequest.current = null;
    if (nextDraft) { draftEdited.current = true; setDraft(nextDraft); }
    setBundle(null);
    setMovementChosen(false);
    setCompleted(null);
    setUnlocked(1);
    setBusy(false);
  }

  function openCameraCheck() {
    setLocalBaseline(null);
    setDiagnosticMovement(null);
    setCameraCheck(true);
  }

  function navigate(next: Screen) {
    if (screen === 5 && next > 0 && next < 5) { reassess(null, next === 3); return; }
    if (next === 0 || next === 1) setLocalBaseline(null);
    setAccountOpen(false);
    setCameraCheck(false);
    if (next === 1 || next === 0) {
      invalidateAssessment(next === 0 && screen !== 0
        ? { ...draft, consent: false, redFlagsReviewed: false, saveDetailedHistory: false }
        : undefined);
      if (next === 0) setOnboardingStep(1);
      setSubmitError('');
    }
    if (next === 4 && (!canEnterLab || !allowLive)) return;
    if (next === 4 && screen !== 4) { setCompleted(null); setUnlocked(4); }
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
    const immediate = evaluateLocalSafety(nextDraft);
    if (immediate.status === 'urgent' || immediate.status === 'consult' || nextDraft.painLevel > 0 || nextDraft.worsening || nextDraft.painRegions.length > 0) setLocalBaseline(null);
    if (immediate.status === 'urgent' || (immediate.status === 'consult' && !validateOnboarding(nextDraft))) {
      setBundle({ safety: immediate, screening: null, sourceMode: 'local', reportingNote: 'Local safety stop applied immediately. Account reporting, where consented, is checked separately.' });
      setUnlocked(2);
      setScreen(2);
    }
    try {
      if (!getToken && !authReadyRef.current) {
        if (immediate.status === 'urgent' || immediate.status === 'consult') {
          setBundle({ safety: immediate, screening: null, sourceMode: 'local', reportingNote: 'Safety stop applied. Account reporting is unavailable until your session is verified.' });
          setUnlocked(2); setScreen(2); return;
        }
        throw new Error('Account session is not verified. Reconnect through Account & coaching before screening.');
      }
      const res = await submitOnboardingAndSafety(nextDraft, effectiveGetToken, request.signal);
      if (version !== requestVersion.current) return;
      setBundle(res);
      if (!isMovementAllowed(res.safety, 'squat')) setLocalBaseline(null);
      // Consuming the opt-in prevents a reassessment silently creating another history record.
      setDraft(previous => previous.saveDetailedHistory ? { ...previous, saveDetailedHistory: false } : previous);
      const preferred = preferredMovement && isMovementAllowed(res.safety, preferredMovement.id)
        ? preferredMovement : undefined;
      setMovementChosen(Boolean(preferred));
      setMovement(preferred?.id ?? 'squat');
      setView(preferred?.defaultView ?? 'side');
      setUnlocked(2);
      setScreen(2);
    } catch (err) {
      if (version === requestVersion.current) {
        setDraft(previous => ({ ...previous, saveDetailedHistory: false }));
        setSubmitError(err instanceof Error ? err.message : "Safety screening failed.");
      }
    } finally {
      if (version === requestVersion.current) {
        screeningRequest.current = null;
        setBusy(false);
      }
    }
  }

  function stopAssessment(kind: 'reported' | 'uncertain') {
    setLocalBaseline(null);
    const owner = accountOwner.current;
    const version = ++requestVersion.current;
    if (kind === 'reported') void persistDiscomfortStop(effectiveGetToken).then(status => {
      if (accountOwner.current !== owner || requestVersion.current !== version) return;
      const note = status === 'accepted' ? 'Server safety hold received; persistent alert storage is not independently confirmed.' : status === 'local' ? 'Safety stop applied locally; no signed-in account.' : 'Server safety hold not confirmed. Do not resume until a fresh safety check.';
      setBundle(previous => previous?.safety.id === 'local-pain-stop' ? { ...previous, reportingNote: note } : previous);
    });
    setCompleted(null);
    draftEdited.current = true;
    setDraft(prev => ({ ...prev, consent: false, redFlagsReviewed: false, clearanceStatus: 'unknown' }));
    setOnboardingStep(2);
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
            reason: kind === 'reported' ? 'Discomfort reported during or after the assessment.' : 'Post-capture symptom status is uncertain.',
          },
        ],
        reasons: [
          kind === 'reported' ? 'Discomfort reported. Capture discarded and testing halted.' : 'Symptom status is uncertain. Capture discarded and testing halted.',
        ],
        referral: {
          urgency: 'routine',
          message: 'Consult a qualified clinician before resuming physical screening.',
        },
        alert: null,
        critical_information_complete: false,
        data_mode: 'real',
      },
      screening: null,
      sourceMode: 'local',
      reportingNote: kind === 'reported' ? 'Local safety stop applied. Checking server acknowledgement…' : 'Local safety hold applied. Uncertain symptoms were not submitted as a positive report.',
    });
    setUnlocked(2);
    setScreen(2);

  }

  function reassess(baseline: LocalBaseline | null = null, chooseDifferent = false) {
    setLocalBaseline(baseline);
    setPreferredMovement(chooseDifferent ? undefined : MOVEMENTS_META.find(item => item.id === movement));
    invalidateAssessment({ ...draft, consent: false, redFlagsReviewed: false, saveDetailedHistory: false });
    setOnboardingStep(1);
    setScreen(1);
  }

  return (
    <div className="p3-root">
      <a className="skip-link" href="#assessment-content">Skip to assessment</a>
      <header className="p3-topbar">
        <div className="p3-wrap p3-topbar-inner">
          <button type="button" className="p3-brand" aria-label="Assessment overview" onClick={() => navigate(0)}>
            <span className="p3-brand-badge"><Dumbbell size={21} aria-hidden="true" /></span>
            <span className="p3-brand-text">Red Dead <span>Lift</span></span>
          </button>
          <a
            className="p3-home-link"
            href="/"
            onClick={(event) => {
              if (onGoHome && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                onGoHome();
              }
            }}
          >
            <ArrowLeft size={16} aria-hidden="true" /> Home
          </a>
        </div>
      </header>

      {!accountOpen && chapter !== 0 && <nav className="p3-nav" data-intake={screen === 1 && !cameraCheck} aria-label="Assessment steps">
        <div className="p3-wrap p3-nav-rail">
          {[
            { id: 0 as const, num: '00', label: 'Start' },
            { id: 1 as const, num: '01', label: 'Profile' },
            { id: 2 as const, num: '02', label: 'Safety' },
            { id: 3 as const, num: '03', label: 'Exercise' },
            { id: 4 as const, num: '04', label: 'Camera' },
            { id: 5 as const, num: '05', label: 'Results' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              disabled={busy || tab.id > unlocked || (tab.id === 4 && !canEnterLab)}
              aria-current={!cameraCheck && screen === tab.id ? 'step' : undefined}
              onClick={() => navigate(tab.id)}
            >
              <b aria-hidden="true">{!cameraCheck && screen > tab.id ? <Check size={14} /> : tab.num}</b>
              {tab.label}
            </button>
          ))}
        </div>
      </nav>}

      <main id="assessment-content" className="p3-wrap p3-stage-main" data-chapter={chapter} ref={mainRef} tabIndex={-1}>
        {accountOpen && (
          <AccountAssessment
            getToken={effectiveGetToken}
            onProfileSaved={profile => {
              invalidateAssessment({
                ...draft, consent: false, saveDetailedHistory: false, age: profile.age,
                classification: profile.classification, sport: profile.primary_sport ?? '',
                sessionsPerWeek: profile.training_days_per_week, activityLevel: profile.activity_level,
                trainingExperience: profile.training_experience, fitnessGoals: profile.fitness_goals,
              });
              setOnboardingStep(1);
            }}
            onBack={() => navigate(0)}
            onContinue={() => navigate(1)}
            onSafetyDecision={() => {
              // Account screening is not camera consent. Re-run the full intake
              // before allowing capture, using the existing signed-in API path.
              invalidateAssessment({ ...draft, consent: false, saveDetailedHistory: false });
              setOnboardingStep(1);
              navigate(1);
            }}
          />
        )}
        {screen === 0 && !cameraCheck && !accountOpen && (
          <section className="p3-screen" aria-label="Landing overview">
            <div className="p3-poster">
              <div className="p3-poster-heading">
                <p className="p3-poster-kicker"><ScanLine size={17} aria-hidden="true" /> Camera assessment</p>
                <h1 className="p3-poster-title">Movement <span>assessment.</span></h1>
              </div>
              <figure className="p3-poster-art">
                <img
                  src={rider}
                  srcSet={`${riderSmall} 480w, ${riderMedium} 768w, ${riderLaptop} 1152w, ${rider} 1536w`}
                  sizes="(max-width: 780px) 100vw, 74vw"
                  width={1536}
                  height={1024}
                  alt="Illustration of a rider against a red canyon sunset"
                  fetchPriority="high"
                />
              </figure>
              <div className="p3-poster-details">
                <p><span className="p3-intro-full">Choose your exercise, answer a few safety questions, then let the camera guide you.</span><span className="p3-intro-mobile">Choose an exercise, check safety and record hands-free.</span></p>
                <div className="p3-actions">
                  <button type="button" className="p3-btn primary" onClick={() => navigate(1)}>
                    Begin camera assessment <ArrowRight size={16} aria-hidden="true" />
                  </button>
                </div>
                <CoachLanguage />
                <div className="p3-poster-secondary">
                  <button type="button" className="p3-camera-link" onClick={openCameraCheck}>
                    <ScanLine size={16} aria-hidden="true" /> Camera setup only
                  </button>
                  <button type="button" className="p3-camera-link" onClick={() => { setLocalBaseline(null); setAccountOpen(true); }}>
                    <ClipboardCheck size={16} aria-hidden="true" /> Account &amp; coaching
                  </button>
                </div>
              </div>
            </div>

            <ServiceReadiness />
            <details className="p3-protocol review-section">
              <summary>How assessment works</summary>
              <ol className="p3-protocol-strip">
                <li>
                  <img className="protocol-art" src={highPass} alt="" loading="lazy" decoding="async" />
                  <ClipboardCheck className="protocol-icon" size={24} aria-hidden="true" />
                  <h3>Screen first</h3>
                  <p>Review symptoms and restrictions before choosing a movement.</p>
                  <button type="button" className="guide-action" onClick={() => navigate(1)}>Start screening <ArrowRight size={15} aria-hidden="true" /></button>
                </li>
                <li>
                  <img className="protocol-art" src={redMoon} alt="" loading="lazy" decoding="async" />
                  <ScanLine className="protocol-icon" size={24} aria-hidden="true" />
                  <h3>Check your framing</h3>
                  <p>Check lighting, camera angle, and whether your whole body is in view.</p>
                  <button type="button" className="guide-action" onClick={openCameraCheck}>Open camera check <ArrowRight size={15} aria-hidden="true" /></button>
                </li>
                <li>
                  <img className="protocol-art" src={frontier} alt="" loading="lazy" decoding="async" />
                  <Film className="protocol-icon" size={24} aria-hidden="true" />
                  <h3>Review the evidence</h3>
                  <p>Review server-calculated angles, compare observed squat repetitions and revisit your own baseline.</p>
                </li>
              </ol>
            </details>
          </section>
        )}

        {cameraCheck && !diagnosticMovement && (
          <section className="p3-screen p3-diagnostic-picker" aria-label="Choose camera setup">
            <div className="p3-screen-head"><div>
              <span className="p3-cap p3-gold">Camera field manual</span>
              <h1>Choose your setup</h1>
              <CoachLanguage />
              <p>Select the exercise you intend to assess. This check only previews framing and tracking; do not perform repetitions yet.</p>
            </div></div>
            <div className="p3-panel p3-paper">
              <h2>Recommended camera angle</h2>
              <div className="p3-diagnostic-options">
                {MOVEMENTS_META.map(item => <button type="button" key={item.id} onClick={() => setDiagnosticMovement(item.id)}>
                  <span className="p3-cap">{item.defaultView} view</span>
                  <strong>{item.title}</strong>
                  <span>{item.preparation}</span>
                  <ArrowRight size={18} aria-hidden="true" />
                </button>)}
              </div>
              <button type="button" className="p3-btn" onClick={() => navigate(0)}>← Back to overview</button>
            </div>
          </section>
        )}
        {cameraCheck && diagnosticMovement && (
          <CameraLab key={diagnosticMovement} allowLive={false} diagnostic movement={diagnosticMovement}
            view={MOVEMENTS_META.find(item => item.id === diagnosticMovement)?.defaultView ?? 'side'}
            onChangeMovement={() => setDiagnosticMovement(null)}
            onPainStop={() => setCameraCheck(false)} onContinueToScreening={() => {
              setPreferredMovement(MOVEMENTS_META.find(item => item.id === diagnosticMovement));
              navigate(1);
              setDraft(previous => ({ ...previous, consent: false }));
            }} onComplete={() => {}} />
        )}

        {screen === 1 && localBaseline && !accountOpen && !cameraCheck && <div className="p3-baseline-notice" role="status"><span>Baseline retained in this tab only. Complete a fresh safety check for the follow-up.</span><button type="button" className="p3-btn" onClick={() => setLocalBaseline(null)}>Delete baseline</button></div>}
        {screen === 1 && onboardingStep === 1 && !accountOpen && !cameraCheck && (
          <label className="p3-pick-first">
            {preferredMovement ? <img src={exerciseArt[preferredMovement.id]} alt="" width={720} height={1168} /> : <Dumbbell size={24} aria-hidden="true" />}
            <strong>Choose your exercise</strong>
            <select id="p3-pick-movement" name="preferredMovement" value={preferredMovement?.id ?? ''} disabled={busy} onChange={event => {
              const next = MOVEMENTS_META.find(item => item.id === event.target.value);
              if (next?.id !== 'squat') setLocalBaseline(null);
              setPreferredMovement(next);
            }}>
              <option value="">Choose later</option>
              {MOVEMENTS_META.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
        )}
        {screen === 1 && onboardingStep === 1 && !accountOpen && !cameraCheck && <CoachLanguage />}
        {screen === 1 && onboardingStep !== 1 && preferredMovement && <p className="p3-intake-target"><strong>{preferredMovement.title}</strong></p>}
        {screen === 1 && !accountOpen && !cameraCheck && (
          <OnboardingFlow
            signedIn={hasToken}
            draft={draft}
            busy={busy}
            error={submitError || authIssue}
            substep={onboardingStep}
            onSubstepChange={setOnboardingStep}
            onChange={invalidateAssessment}
            onBackToLanding={() => navigate(0)}
            onSubmit={handleOnboardingSubmit}
          />
        )}

        {(screen === 2 || screen === 3) && !accountOpen && !cameraCheck && bundle && (
          <SafetyAndMovements
            stage={screen === 2 ? 'safety' : 'movement'}
            safety={bundle.safety}
            sourceMode={bundle.sourceMode}
            reportingNote={bundle.reportingNote}
            movementNotes={bundle.movementNotes}
            selectedMovement={movementChosen ? movement : null}
            selectedView={view}
            onQuickCamera={screen === 2 && allowLive && canEnterLab && bundle.sourceMode === 'local'
              && bundle.safety.status === 'eligible' && !bundle.safety.restrictions.length
              && !bundle.movementNotes?.[movement] ? () => { setUnlocked(4); setScreen(4); } : undefined}
            screeningStep={movementChosen ? selectedStep : undefined}
            onSelectMovement={(m, defaultView) => {
              if (m !== 'squat' || defaultView !== 'side') setLocalBaseline(null);
              setCompleted(null);
              setUnlocked(3);
              setMovement(m);
              setMovementChosen(true);
              setView(defaultView);
            }}
            onSelectView={(next) => { if (next !== 'side') setLocalBaseline(null); setCompleted(null); setUnlocked(3); setView(next); }}
            onBack={() => navigate(screen === 2 ? 1 : 2)}
            onProceed={() => {
              if (!authReady) return;
              if (screen === 2) {
                setUnlocked(prev => prev < 3 ? 3 : prev);
                setScreen(3);
              } else if (canEnterLab && allowLive) {
                setUnlocked(prev => prev < 4 ? 4 : prev);
                setScreen(4);
              }
            }}
          />
        )}

        {screen === 4 && !accountOpen && !cameraCheck && bundle && canEnterLab && (
          <CameraLab
            key={`${sessionId}-${view}`}
            allowLive={allowLive}
            requiresSession={requiresSession}
            getToken={effectiveGetToken}
            movement={movement}
            view={view}
            onChangeMovement={() => navigate(3)}
            onPainStop={() => stopAssessment('reported')}
            onComplete={(res) => {
              setCompleted({ ...res, assessmentId, sessionId });
              setUnlocked(5);
              setScreen(5);
            }}
          />
        )}

        {screen === 5 && !accountOpen && !cameraCheck && completed && (
          <EvidenceReport
            key={completed.sessionId}
            assessmentId={completed.assessmentId}
            sessionId={completed.sessionId}
            result={completed}
            baseline={localBaseline}
            onKeepBaseline={value => reassess(value)}
            onClearBaseline={clearLocalBaseline}
            safetyIntake={reviewSafetyIntake}
            getToken={effectiveGetToken}
            onChangeMovement={() => reassess(null,true)}
            onReviewStop={stopAssessment}
            onReassess={() => reassess()}
          />
        )}
      </main>

      <footer className="p3-wrap p3-footer">
        <a
          href="/"
          onClick={(event) => {
            if (onGoHome && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
              event.preventDefault();
              onGoHome();
            }
          }}
        >
          Red Dead Lift Frontier
        </a>
        <span>Movement screening only. No diagnosis or medical clearance.</span>
      </footer>
    </div>
  );
}
