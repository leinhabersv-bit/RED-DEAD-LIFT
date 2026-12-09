import { useEffect, useState } from 'react';
import { captureQualityPercent, nearestFrameIndex } from './p3Logic.ts';
import { emitAssessmentComplete } from './p3Api.ts';
import type { CompletedAssessment } from './p3Types.ts';

const SKELETON_LINKS: Array<[number, number]> = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [27, 31],
  [24, 26],
  [26, 28],
  [28, 32],
  [0, 11],
  [0, 12],
];

interface EvidenceReportProps {
  assessmentId: string;
  sessionId: string;
  result: CompletedAssessment;
  onReassess: () => void;
}

export function EvidenceReport({
  assessmentId,
  sessionId,
  result,
  onReassess,
}: EvidenceReportProps) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [handoffNotice, setHandoffNotice] = useState('');
  const [replayNotice, setReplayNotice] = useState('');
  const quality = captureQualityPercent(result.captureQuality.observed, result.captureQuality.accepted);

  const frames = result.frames;
  const frame = frames[Math.min(index, Math.max(0, frames.length - 1))];

  useEffect(() => {
    if (!playing || frames.length <= 1) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => {
        if (prev >= frames.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 85);
    return () => window.clearInterval(timer);
  }, [playing, frames.length]);

  const validAngles = frames.map((f) => f.angle).filter((a): a is number => a !== null);
  const minKnee = validAngles.length ? `${Math.min(...validAngles)}°` : '—';

  const chartStep = Math.max(1, Math.ceil(frames.length / 64));
  const chartBars = frames
    .map((f, i) => ({ f, i }))
    .filter(({ i }) => i % chartStep === 0);

  function jumpToTimestamp(ts: number) {
    if (!frames.length) return;
    const best = nearestFrameIndex(frames, ts);
    setPlaying(false);
    if (best === null) { setReplayNotice('Evidence for this timestamp is no longer retained.'); return; }
    setReplayNotice('');
    setIndex(best);
  }

  function handleExport() {
    const payload = {
      product: 'RED DEAD Lift',
      assessment_id: assessmentId,
      session_id: sessionId,
      mode: result.mode,
      movement: result.movement,
      view: result.view,
      repetitions: result.reps,
      findings: result.findings,
      frames: result.frames,
      backend_analysis: result.backendAnalysis,
      capture_quality: result.captureQuality,
      disclaimer: 'Experimental preventive screening record. Not medical diagnosis or clearance.',
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `red-dead-lift-${result.movement}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="p3-screen" aria-label="Assessment report and landmark replay">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">Chapter 04 / Explainable Movement Evidence</span>
          <h1>Assessment Report &amp; Replay</h1>
          <p>
            Inspect retained landmark frames, joint-angle timeline, and timestamp-linked findings.
            No clinical diagnosis is generated.
          </p>
        </div>
        <span className="p3-chapter-num" aria-hidden="true">04</span>
      </div>

      <div className="p3-lab-layout">
        <div className="p3-viewport">
          <div className="p3-viewport-head">
            <span className="p3-cap">Interactive Landmark Replay</span>
            <span className="p3-pill">
              {result.mode === 'live' ? 'LIVE TRACKING' : 'SYNTHETIC DEMO'}
            </span>
          </div>
          <div className="p3-stage">
            {frame && (
              <svg
                viewBox={`0 0 400 ${Math.round(400 / frame.aspect)}`}
                aria-label="Recorded landmark replay"
              >
                <g stroke="#5A4535" opacity="0.22">
                  {Array.from({ length: 9 }, (_, i) => (
                    <line
                      key={`v-${i}`}
                      x1={i * 50}
                      y1={0}
                      x2={i * 50}
                      y2={Math.round(400 / frame.aspect)}
                    />
                  ))}
                </g>
                {SKELETON_LINKS.map(([a, b]) => {
                  const pa = frame.landmarks[a];
                  const pb = frame.landmarks[b];
                  if (!pa || !pb || pa.visibility < 0.6 || pb.visibility < 0.6) return null;
                  const h = 400 / frame.aspect;
                  return (
                    <line
                      key={`${a}-${b}`}
                      x1={pa.x * 400}
                      y1={pa.y * h}
                      x2={pb.x * 400}
                      y2={pb.y * h}
                      stroke="#FFB900"
                      strokeWidth="3.2"
                      strokeLinecap="round"
                    />
                  );
                })}
                {frame.landmarks.map((pt, i) =>
                  pt.visibility >= 0.6 ? (
                    <circle
                      key={i}
                      cx={pt.x * 400}
                      cy={pt.y * (400 / frame.aspect)}
                      r={i === 0 ? 7 : 3.5}
                      fill="#F4EDE0"
                      stroke="#0D0B0A"
                      strokeWidth="1.2"
                    />
                  ) : null,
                )}
              </svg>
            )}
            <span className="p3-hud-tl">
              {frame ? `${(frame.timestamp_ms / 1000).toFixed(2)}s · ${frame.phase}` : '0.00s'}
            </span>
            <span className="p3-hud-br">LANDMARKS ONLY · NO RAW VIDEO</span>
          </div>
          <div className="p3-viewport-foot">
            <button
              type="button"
              className="p3-btn primary"
              onClick={() => {
                if (index >= frames.length - 1) setIndex(0);
                setPlaying((p) => !p);
              }}
            >
              {playing ? 'Pause Replay' : 'Play Replay'}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0, frames.length - 1)}
              value={index}
              aria-label="Scrub replay frame"
              onChange={(e) => {
                setPlaying(false);
                setIndex(Number(e.target.value));
              }}
              style={{ flex: 1, minWidth: 100 }}
            />
            <span className="p3-mono">
              {frames.length ? `${index + 1} / ${frames.length}` : '0 / 0'}
            </span>
          </div>
        </div>

        <aside style={{ display: 'grid', gap: 14 }}>
          <div className="p3-panel">
            <span className="p3-cap p3-gold">Frame Geometry &amp; Timeline</span>
            <div className="p3-metrics-grid">
              <div className="p3-metric-box">
                <span>Selected Knee</span>
                <strong>{frame?.angle == null ? '—' : `${frame.angle}°`}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Min Knee Angle</span>
                <strong>{minKnee}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Completed Reps</span>
                <strong>{result.reps}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Calibrated observations</span>
                <strong>{quality === null ? '—' : `${quality}%`}</strong>
              </div>
            </div>

            <span className="p3-cap">Joint-Angle Trace (Click bar to jump)</span>
            <div className="p3-chart">
              {chartBars.map(({ f, i }) => (
                <span
                  key={i}
                  className={Math.abs(i - index) <= chartStep ? 'active' : ''}
                  style={{
                    height: f.angle === null ? '4px' : `${Math.max(8, (f.angle / 180) * 100)}%`,
                  }}
                  onClick={() => {
                    setPlaying(false);
                    setIndex(i);
                  }}
                />
              ))}
            </div>
          </div>

          <div className="p3-panel">
            <h3>Timestamp-Linked Findings</h3>
            <ul className="p3-findings-list">
              {result.findings.length === 0 ? (
                <li>
                  <span>No movement deviations flagged in retained frames.</span>
                </li>
              ) : (
                result.findings.map((f, idx) => (
                  <li key={idx}>
                    <span>{f.message}</span>
                    <button
                      type="button"
                      className="p3-btn"
                      style={{ minHeight: 30, padding: '4px 10px', fontSize: 11 }}
                      onClick={() => jumpToTimestamp(f.timestamp_ms)}
                    >
                      {(f.timestamp_ms / 1000).toFixed(1)}s ↗
                    </button>
                  </li>
                ))
              )}
            </ul>
            {replayNotice && <p role="status">{replayNotice}</p>}
            <p style={{ fontSize: 12, marginTop: 8 }}>
              <strong>Limitations:</strong> 2D projected image geometry depends on camera
              alignment. Not a clinical or load-bearing measurement.
            </p>
            <div className="p3-panel" style={{ marginTop: 12 }}>
              <h3>Movement engine</h3>
              {result.backendAnalysis?.outcome === 'measured' ? result.backendAnalysis.findings.map(f => <p key={f.id}>{f.observation} — {f.explanation}</p>) : <p>{result.backendAnalysis?.outcome === 'abstained' ? result.backendAnalysis.reason : 'Backend analysis unavailable. Local geometry only.'}</p>}
            </div>
            <div className="p3-actions">
              <button type="button" className="p3-btn primary" onClick={handleExport}>
                Export Record (JSON)
              </button>
              <button
                type="button"
                disabled={result.mode !== 'live' || !result.backendAnalysis || result.backendAnalysis.outcome !== 'measured'}
                className="p3-btn crimson"
                onClick={() => {
                  emitAssessmentComplete(assessmentId, sessionId, result.movement);
                  setHandoffNotice(
                    `P4 Coaching Handoff emitted (safemove:assessment-complete · ${sessionId}).`,
                  );
                }}
              >
                Send to P4 Coaching
              </button>
              <button type="button" className="p3-btn" onClick={onReassess}>
                Reassess
              </button>
            </div>
            {handoffNotice && <div className="p3-callout ok">{handoffNotice}</div>}
          </div>
        </aside>
      </div>
    </section>
  );
}
