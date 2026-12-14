import { useEffect, useMemo, useState } from 'react';
import { Eye, EyeOff, Pause, Play, Square, Volume2 } from 'lucide-react';
import type { Movement } from '../../types/contracts.ts';
import type { CompletedAssessment, LocalFrame } from './p3Types.ts';
import { primeVoiceSynthesis, speakBrowserText, stopBrowserSpeech } from '../voice/voicePlayer.ts';

interface PosePoint {
  x: number;
  y: number;
}

interface CharacterKeyframes {
  label: string;
  targetKneeDeg: number;
  cue: string;
  detail: string;
  head: PosePoint;
  shoulder: PosePoint;
  elbow: PosePoint;
  wrist: PosePoint;
  hip: PosePoint;
  knee: PosePoint;
  ankle: PosePoint;
  toe: PosePoint;
}

const SQUAT_KEYFRAMES: CharacterKeyframes[] = [
  {
    label: '1 · Tall Setup',
    targetKneeDeg: 172,
    cue: 'Stand tall, brace core, feet planted evenly.',
    detail: 'Start upright (~170°) with chest open, neutral spine, and balanced pressure through mid-foot and heel.',
    head: { x: 186, y: 42 },
    shoulder: { x: 184, y: 74 },
    elbow: { x: 196, y: 112 },
    wrist: { x: 204, y: 146 },
    hip: { x: 182, y: 142 },
    knee: { x: 188, y: 202 },
    ankle: { x: 184, y: 262 },
    toe: { x: 214, y: 268 },
  },
  {
    label: '2 · Controlled Descent',
    targetKneeDeg: 126,
    cue: 'Sit hips back and down for ~2 seconds.',
    detail: 'Unlock hips and knees together. Reach arms forward slightly for counterbalance while keeping heels glued to the floor.',
    head: { x: 200, y: 66 },
    shoulder: { x: 186, y: 96 },
    elbow: { x: 222, y: 112 },
    wrist: { x: 256, y: 108 },
    hip: { x: 152, y: 162 },
    knee: { x: 208, y: 204 },
    ankle: { x: 184, y: 262 },
    toe: { x: 214, y: 268 },
  },
  {
    label: '3 · Controlled Bottom (~92°)',
    targetKneeDeg: 92,
    cue: 'Pause briefly near parallel (~90°–100°).',
    detail: 'Hips sit back near knee height, spine stays long rather than rounding, and knees track cleanly over toes without collapsing.',
    head: { x: 208, y: 96 },
    shoulder: { x: 188, y: 124 },
    elbow: { x: 230, y: 124 },
    wrist: { x: 268, y: 116 },
    hip: { x: 138, y: 196 },
    knee: { x: 216, y: 204 },
    ankle: { x: 184, y: 262 },
    toe: { x: 214, y: 268 },
  },
  {
    label: '4 · Drive Up',
    targetKneeDeg: 132,
    cue: 'Drive through mid-foot, chest and hips rise together.',
    detail: 'Press the floor away smoothly without shooting your hips up faster than your chest.',
    head: { x: 198, y: 64 },
    shoulder: { x: 186, y: 94 },
    elbow: { x: 218, y: 112 },
    wrist: { x: 248, y: 114 },
    hip: { x: 156, y: 160 },
    knee: { x: 204, y: 204 },
    ankle: { x: 184, y: 262 },
    toe: { x: 214, y: 268 },
  },
  {
    label: '5 · Full Stand',
    targetKneeDeg: 172,
    cue: 'Finish tall with knees & hips fully extended.',
    detail: 'Pause upright briefly before starting your next repetition so every cycle stays controlled.',
    head: { x: 186, y: 42 },
    shoulder: { x: 184, y: 74 },
    elbow: { x: 196, y: 112 },
    wrist: { x: 204, y: 146 },
    hip: { x: 182, y: 142 },
    knee: { x: 188, y: 202 },
    ankle: { x: 184, y: 262 },
    toe: { x: 214, y: 268 },
  },
];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpPoint(a: PosePoint, b: PosePoint, t: number): PosePoint {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

function interpolatePose(progress: number): {
  pose: CharacterKeyframes;
  stageIndex: number;
} {
  const segments = SQUAT_KEYFRAMES.length - 1;
  const scaled = Math.max(0, Math.min(segments, progress * segments));
  const idx = Math.min(segments - 1, Math.floor(scaled));
  const localT = scaled - idx;
  // Smooth ease-in-out between anatomical checkpoints
  const t = localT * localT * (3 - 2 * localT);
  const a = SQUAT_KEYFRAMES[idx];
  const b = SQUAT_KEYFRAMES[idx + 1];
  return {
    stageIndex: Math.min(SQUAT_KEYFRAMES.length - 1, Math.round(scaled)),
    pose: {
      label: b.label,
      targetKneeDeg: Math.round(lerp(a.targetKneeDeg, b.targetKneeDeg, t)),
      cue: localT < 0.5 ? a.cue : b.cue,
      detail: localT < 0.5 ? a.detail : b.detail,
      head: lerpPoint(a.head, b.head, t),
      shoulder: lerpPoint(a.shoulder, b.shoulder, t),
      elbow: lerpPoint(a.elbow, b.elbow, t),
      wrist: lerpPoint(a.wrist, b.wrist, t),
      hip: lerpPoint(a.hip, b.hip, t),
      knee: lerpPoint(a.knee, b.knee, t),
      ankle: lerpPoint(a.ankle, b.ankle, t),
      toe: lerpPoint(a.toe, b.toe, t),
    },
  };
}

/**
 * Aligns the user's actual deepest recorded hip-knee-ankle geometry to the
 * character's ankle anchor and shin length so they can visually compare posture.
 */
function buildUserBottomOverlay(
  frames: readonly LocalFrame[],
  preferredSide?: 'left' | 'right' | null,
): { hip: PosePoint; knee: PosePoint; ankle: PosePoint; angle: number } | null {
  const valid = frames.filter((f) => typeof f.angle === 'number' && Number.isFinite(f.angle));
  if (!valid.length) return null;
  const deepest = valid.reduce((best, f) => ((f.angle ?? 999) < (best.angle ?? 999) ? f : best), valid[0]);
  const side =
    preferredSide ??
    ((deepest.landmarks[23]?.visibility ?? 0) >= (deepest.landmarks[24]?.visibility ?? 0) ? 'left' : 'right');
  const [hIdx, kIdx, aIdx] = side === 'right' ? [24, 26, 28] : [23, 25, 27];
  const h = deepest.landmarks[hIdx];
  const k = deepest.landmarks[kIdx];
  const a = deepest.landmarks[aIdx];
  if (!h || !k || !a || Math.min(h.visibility, k.visibility, a.visibility) < 0.55) return null;

  const aspect = deepest.aspect || 1.6;
  const dxKA = (k.x - a.x) * aspect;
  const dyKA = k.y - a.y;
  const shinLen = Math.hypot(dxKA, dyKA);
  if (shinLen < 0.03) return null;

  // Flip horizontally if user faced left so both figures face right for clean visual comparison
  const facingFlip = dxKA < 0 ? -1 : 1;
  const targetShinPx = 64;
  const scale = targetShinPx / shinLen;
  const anchor = { x: 184, y: 262 };

  return {
    ankle: anchor,
    knee: {
      x: anchor.x + dxKA * facingFlip * scale,
      y: anchor.y + dyKA * scale,
    },
    hip: {
      x: anchor.x + (h.x - a.x) * aspect * facingFlip * scale,
      y: anchor.y + (h.y - a.y) * scale,
    },
    angle: Math.round(deepest.angle!),
  };
}

interface ReferenceFormCoachProps {
  movement: Movement;
  result: CompletedAssessment;
  minObservedKnee: number | null;
}

export function ReferenceFormCoach({
  movement,
  result,
  minObservedKnee,
}: ReferenceFormCoachProps) {
  const [playing, setPlaying] = useState(true);
  const [slowMo, setSlowMo] = useState(true);
  const [progress, setProgress] = useState(0);
  const [showOverlay, setShowOverlay] = useState(true);
  const [speaking, setSpeaking] = useState(false);

  const preferredSide = 'side' in result.measurements ? result.measurements.side : null;
  const userOverlay = useMemo(
    () => buildUserBottomOverlay(result.frames, preferredSide),
    [result.frames, preferredSide],
  );

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const cycleMs = slowMo ? 6800 : 3400;
    const step = (now: number) => {
      const dt = Math.min(80, now - last);
      last = now;
      setProgress((prev) => (prev + dt / cycleMs) % 1);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, slowMo]);

  useEffect(() => () => stopBrowserSpeech(), []);

  const { pose, stageIndex } = interpolatePose(progress);
  const comparisonText = useMemo(() => {
    if (movement !== 'squat') {
      return 'Watch the controlled tempo, tall torso, and steady knee-over-foot alignment demonstrated by the reference character.';
    }
    if (minObservedKnee === null) {
      return 'Record from the side with head and feet visible so we can compare your bottom knee angle directly against this ~90°–100° reference demonstration.';
    }
    if (minObservedKnee < 70) {
      return `Your deepest bend reached ${minObservedKnee}° (very deep flexion). Compare with the ~92° reference pose — stopping closer to parallel can reduce knee pressure while keeping heels flat.`;
    }
    if (minObservedKnee <= 105) {
      return `Your deepest bend reached ${minObservedKnee}°, closely matching the ~90°–100° reference zone. Focus on matching the smooth 2-second descent and tall chest on the way up.`;
    }
    const diff = Math.round(minObservedKnee - 95);
    return `Your deepest bend reached ${minObservedKnee}°, about ${diff}° higher than the ~95° reference pose. Sit your hips back slightly deeper within a comfortable, pain-free range.`;
  }, [minObservedKnee, movement]);

  function toggleVoiceDemo() {
    if (speaking) {
      stopBrowserSpeech();
      setSpeaking(false);
      return;
    }
    primeVoiceSynthesis();
    setPlaying(true);
    setSlowMo(true);
    const script =
      `Hey! Mandy here — let me walk you through a super smooth bodyweight squat! ` +
      `First, stand tall with your feet about shoulder-width apart. ` +
      `Next, sit your hips back and lower down smoothly over about 2 seconds, keeping your heels down and your chest proud. ` +
      `At the bottom, aim for around 90 to 100 degrees — only as low as feels comfortable and steady. ` +
      `Then push evenly through your feet and stand right back up! ` +
      comparisonText;
    setSpeaking(true);
    const started = speakBrowserText(script, {
      lang: 'en',
      rate: 0.96,
      pitch: 1.06,
      onEnd: () => setSpeaking(false),
      onError: () => setSpeaking(false),
    });
    if (!started) setSpeaking(false);
  }

  return (
    <section className="p3-panel p3-paper p3-ref-coach" aria-label="Reference form character demonstration">
      <div className="p3-ref-head">
        <div>
          <span className="p3-cap p3-gold">Form demonstration · Reference character</span>
          <h2>How to perform the squat</h2>
          <p>{comparisonText}</p>
        </div>
        <div className="p3-ref-actions">
          <button type="button" className="p3-btn primary" onClick={toggleVoiceDemo}>
            {speaking ? <Square size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
            {speaking ? 'Stop Mandy' : 'Let Mandy explain proper form'}
          </button>
        </div>
      </div>

      <div className="p3-ref-grid">
        <div className="p3-ref-stage">
          <span className="p3-hud-tl">{SQUAT_KEYFRAMES[stageIndex].label.toUpperCase()}</span>
          <span className="p3-hud-br">
            TARGET KNEE {pose.targetKneeDeg}°{userOverlay && showOverlay ? ` · YOUR BOTTOM ${userOverlay.angle}°` : ''}
          </span>
          <svg
            viewBox="0 0 360 296"
            role="img"
            aria-label="Animated biomechanical reference character demonstrating controlled squat mechanics"
          >
            {/* Grid & floor line */}
            <g stroke="#5a4535" opacity="0.22" strokeWidth="1">
              {[60, 120, 180, 240, 300].map((x) => (
                <line key={`x-${x}`} x1={x} y1={16} x2={x} y2={272} />
              ))}
              {[70, 134, 198].map((y) => (
                <line key={`y-${y}`} x1={20} y1={y} x2={340} y2={y} />
              ))}
            </g>
            {/* Parallel depth guide line */}
            <line
              x1={42}
              y1={204}
              x2={318}
              y2={204}
              stroke="#FFB900"
              strokeWidth="1.2"
              strokeDasharray="5 5"
              opacity="0.45"
            />
            <text x={46} y={198} fill="#e9c487" fontSize="10" fontWeight="700" opacity="0.78">
              PARALLEL DEPTH GUIDE (~90°–100°)
            </text>
            {/* Floor */}
            <line x1={30} y1={270} x2={330} y2={270} stroke="#a67c52" strokeWidth="2.4" />

            {/* User's actual recorded bottom hip-knee-ankle ghost overlay (crimson dashed) */}
            {userOverlay && showOverlay && (
              <g opacity="0.92">
                <polyline
                  points={`${userOverlay.hip.x},${userOverlay.hip.y} ${userOverlay.knee.x},${userOverlay.knee.y} ${userOverlay.ankle.x},${userOverlay.ankle.y}`}
                  fill="none"
                  stroke="#D40810"
                  strokeWidth="5"
                  strokeDasharray="7 5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {[userOverlay.hip, userOverlay.knee, userOverlay.ankle].map((pt, idx) => (
                  <circle key={idx} cx={pt.x} cy={pt.y} r="5.5" fill="#D40810" stroke="#fff3df" strokeWidth="1.5" />
                ))}
                <text
                  x={Math.min(252, Math.max(24, userOverlay.hip.x - 18))}
                  y={Math.max(28, userOverlay.hip.y - 12)}
                  fill="#ff7b6b"
                  fontSize="11"
                  fontWeight="800"
                >
                  YOUR BOTTOM ({userOverlay.angle}°)
                </text>
              </g>
            )}

            {/* Animated Reference Character (articulated athletic silhouette + joints) */}
            <g strokeLinecap="round" strokeLinejoin="round">
              {/* Back-limb shadow */}
              <line x1={pose.hip.x - 4} y1={pose.hip.y + 2} x2={pose.knee.x - 4} y2={pose.knee.y + 2} stroke="#8f6322" strokeWidth="12" opacity="0.45" />
              <line x1={pose.knee.x - 4} y1={pose.knee.y + 2} x2={pose.ankle.x - 4} y2={pose.ankle.y + 2} stroke="#8f6322" strokeWidth="10" opacity="0.45" />

              {/* Torso */}
              <line x1={pose.shoulder.x} y1={pose.shoulder.y} x2={pose.hip.x} y2={pose.hip.y} stroke="#F4EDE0" strokeWidth="14" />
              <line x1={pose.shoulder.x} y1={pose.shoulder.y} x2={pose.hip.x} y2={pose.hip.y} stroke="#FFB900" strokeWidth="4" />

              {/* Thigh & Shin */}
              <line x1={pose.hip.x} y1={pose.hip.y} x2={pose.knee.x} y2={pose.knee.y} stroke="#F4EDE0" strokeWidth="13" />
              <line x1={pose.hip.x} y1={pose.hip.y} x2={pose.knee.x} y2={pose.knee.y} stroke="#FFB900" strokeWidth="4" />
              <line x1={pose.knee.x} y1={pose.knee.y} x2={pose.ankle.x} y2={pose.ankle.y} stroke="#F4EDE0" strokeWidth="11" />
              <line x1={pose.knee.x} y1={pose.knee.y} x2={pose.ankle.x} y2={pose.ankle.y} stroke="#FFB900" strokeWidth="3.5" />

              {/* Foot */}
              <line x1={pose.ankle.x} y1={pose.ankle.y} x2={pose.toe.x} y2={pose.toe.y} stroke="#F4EDE0" strokeWidth="8" />

              {/* Arm for counterbalance */}
              <line x1={pose.shoulder.x} y1={pose.shoulder.y} x2={pose.elbow.x} y2={pose.elbow.y} stroke="#d9c6ab" strokeWidth="8" />
              <line x1={pose.elbow.x} y1={pose.elbow.y} x2={pose.wrist.x} y2={pose.wrist.y} stroke="#d9c6ab" strokeWidth="7" />

              {/* Head */}
              <circle cx={pose.head.x} cy={pose.head.y} r="15" fill="#F4EDE0" stroke="#FFB900" strokeWidth="2.5" />

              {/* Highlighted joints */}
              {[pose.shoulder, pose.hip, pose.knee, pose.ankle].map((pt, idx) => (
                <circle
                  key={idx}
                  cx={pt.x}
                  cy={pt.y}
                  r={idx === 2 ? 6.5 : 4.8}
                  fill={idx === 2 ? '#FFB900' : '#0D0B0A'}
                  stroke="#F4EDE0"
                  strokeWidth="2"
                />
              ))}

              {/* Knee angle readout tag */}
              <rect x={pose.knee.x + 12} y={pose.knee.y - 14} width="52" height="22" rx="4" fill="#1b1410" stroke="#FFB900" strokeWidth="1.2" />
              <text x={pose.knee.x + 38} y={pose.knee.y + 1} textAnchor="middle" fill="#ffdf9a" fontSize="11" fontWeight="800">
                {pose.targetKneeDeg}°
              </text>
            </g>
          </svg>
        </div>

        <div className="p3-ref-sidebar">
          <div className="p3-ref-legend">
            <span><i style={{ background: '#FFB900' }} /> Ideal reference character</span>
            {userOverlay && <span><i style={{ background: '#D40810' }} /> Your deepest recorded leg angle ({userOverlay.angle}°)</span>}
          </div>
          <div className="p3-ref-controls">
            <button type="button" className="p3-btn primary" onClick={() => setPlaying((p) => !p)}>
              {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
              {playing ? 'Pause demo' : 'Play demo'}
            </button>
            <button
              type="button"
              className="p3-btn"
              aria-pressed={slowMo}
              onClick={() => setSlowMo((s) => !s)}
            >
              {slowMo ? '0.5× Slow-Mo' : '1× Normal'}
            </button>
            {userOverlay && (
              <button
                type="button"
                className="p3-btn"
                aria-pressed={showOverlay}
                onClick={() => setShowOverlay((s) => !s)}
              >
                {showOverlay ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                {showOverlay ? 'Hide my pose' : 'Overlay my pose'}
              </button>
            )}
          </div>
          <ol className="p3-ref-steps" aria-label="Proper form phases">
            {SQUAT_KEYFRAMES.slice(0, 4).map((step, idx) => (
              <li key={step.label}>
                <button
                  type="button"
                  className={`p3-ref-step-btn ${stageIndex === idx ? 'active' : ''}`}
                  onClick={() => {
                    setPlaying(false);
                    setProgress(idx / (SQUAT_KEYFRAMES.length - 1));
                  }}
                >
                  <strong>{step.label}</strong>
                  <span>{step.cue}</span>
                </button>
              </li>
            ))}
          </ol>
          <p className="p3-ref-detail">{pose.detail}</p>
          <p className="p3-field-note">Visual movement demonstration only — always stay within a comfortable, pain-free range.</p>
        </div>
      </div>
    </section>
  );
}
