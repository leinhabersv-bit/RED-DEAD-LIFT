import { BackendReplayReview } from './BackendReplayReview.tsx';
import { summarizeMotion } from './motionMeasurements.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Film } from 'lucide-react';
import { captureQualityPercent, MOVEMENTS_META, nearestFrameIndex } from './p3Logic.ts';
import { emitAssessmentComplete, requestMovementForecast, type TokenProvider } from './p3Api.ts';
import type { ForecastResponse } from '../../types/contracts.ts';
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
  getToken?: TokenProvider;
}

export function EvidenceReport({
  assessmentId,
  sessionId,
  result,
  onReassess,
  getToken,
}: EvidenceReportProps) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [handoffNotice, setHandoffNotice] = useState('');
  const [replayNotice, setReplayNotice] = useState('');
  const forecastRequest = useRef<AbortController | null>(null);
  const [forecast, setForecast] = useState<ForecastResponse | null>(null);
  const [forecastStatus, setForecastStatus] = useState<'idle' | 'loading' | 'unavailable'>('idle');
  useEffect(() => () => forecastRequest.current?.abort(), []);

  const quality = captureQualityPercent(result.captureQuality.observed, result.captureQuality.accepted);

  const { frames, movement, view } = result;
  const motion = useMemo(() => movement === 'running' || movement === 'jump'
    ? summarizeMotion(movement, view, frames)
    : null, [movement, view, frames]);
  const frame = frames[Math.min(index, Math.max(0, frames.length - 1))];

  useEffect(() => {
    if (!playing) return;
    const current = frames[index];
    const next = frames[index + 1];
    if (!current || !next) return;
    const timer = window.setTimeout(() => {
      setIndex(index + 1);
      if (index + 1 === frames.length - 1) setPlaying(false);
    }, next.timestamp_ms - current.timestamp_ms);
    return () => window.clearTimeout(timer);
  }, [playing, frames, index]);

  const analysis = result.backendAnalysis;
  const measured = analysis?.outcome === 'measured' ? analysis : null;
  const movementName = MOVEMENTS_META.find(m => m.id === result.movement)?.title;
  const confidence = (value: number | null) => value === null ? 'uncertainty unavailable' : Math.round(value * 100) + '% confidence';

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

  async function loadForecast() {
    if (!measured || result.mode !== 'live' || forecastRequest.current) return;
    const request = new AbortController();
    forecastRequest.current = request;
    setForecastStatus('loading');
    const response = await requestMovementForecast(measured, request.signal, getToken).catch(() => null);
    if (request.signal.aborted) return;
    forecastRequest.current = null;
    setForecast(response);
    setForecastStatus(response ? 'idle' : 'unavailable');
  }

  function handleExport() {
    const payload = {
      schema_version: 1,
      data_mode: result.mode === 'live' ? 'real' : 'synthetic',
      product: 'RED DEAD Lift',
      assessment_id: assessmentId,
      session_id: sessionId,
      mode: result.mode,
      movement: result.movement,
      view: result.view,
      repetitions: validAngles.length ? result.reps : null,
      findings: result.findings,
      frames: result.frames,
      backend_analysis: result.backendAnalysis,
      backend_forecast: forecast,
      capture_quality: result.captureQuality,
      ...(motion && { projected_measurements: motion }),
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
    <section className="p3-screen p3-evidence p3-workbench" aria-label="Assessment report and landmark replay">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">Evidence and replay</span>
          <h1>Movement Field Dossier</h1>
          <p>
            {movementName} · {result.view} view · {frames.length} retained landmark frames
          </p>
        </div>
      </div>

      <div className="p3-lab-layout">
        <div className="p3-viewport p3-paper">
          <div className="p3-viewport-head">
            <h2 className="p3-view-title"><Film size={18} aria-hidden="true" /> Landmark replay</h2>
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
          <div className="p3-viewport-foot p3-replay-controls">
            <label className="p3-replay-scrubber">
              <span className="p3-scrubber-label">
                <span>Replay position</span>
                <span>{frames.length ? `${index + 1} / ${frames.length}` : '0 / 0'}</span>
              </span>
              <input
                type="range"
                min={0}
                max={Math.max(0, frames.length - 1)}
                value={index}
                disabled={frames.length < 2}
                aria-label="Scrub replay frame"
                onChange={(e) => {
                  setPlaying(false);
                  setIndex(Number(e.target.value));
                }}
              />
            </label>
            <button
              type="button"
              className="p3-btn primary"
              disabled={frames.length < 2}
              onClick={() => {
                if (index >= frames.length - 1) setIndex(0);
                setPlaying((p) => !p);
              }}
            >
              {playing ? 'Pause Replay' : 'Play Replay'}
            </button>
            <div className="p3-frame-controls">
              <button type="button" className="p3-btn" aria-label="Previous frame" disabled={index === 0} onClick={() => {
                setPlaying(false);
                setIndex(index - 1);
              }}>←</button>
              <button type="button" className="p3-btn" aria-label="Next frame" disabled={index >= frames.length - 1} onClick={() => {
                setPlaying(false);
                setIndex(index + 1);
              }}>→</button>
            </div>
          </div>
        </div>

        <aside className="p3-workbench-aside" aria-label="Replay details">
          {motion && <div className="p3-panel p3-paper">
            <h2>{movement === 'running' ? 'Running measurements' : 'Jump measurements'}</h2>
            <p>Measurements use visible landmarks from retained frames. Select a timestamp to inspect the corresponding pose.</p>
            <ul className="p3-findings-list">
              {view === 'side' && ([['Left knee', motion.left_knee_degrees], ['Right knee', motion.right_knee_degrees]] as const).map(([label, range]) => (
                <li key={label}>
                  <span>{label} · {range ? `${range.min.value}°–${range.max.value}° across ${range.samples} frames` : 'Too few visible frames'}</span>
                  {range && <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(range.min.timestamp_ms)}>Most bent · {(range.min.timestamp_ms / 1000).toFixed(1)}s</button>}
                </li>
              ))}
              {motion.hip_height_pct && <li>
                <span>Vertical hip travel · {(motion.hip_height_pct.max.value - motion.hip_height_pct.min.value).toFixed(1)}% of frame height</span>
                <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(motion.hip_height_pct!.max.timestamp_ms)}>Highest hips · {(motion.hip_height_pct.max.timestamp_ms / 1000).toFixed(1)}s</button>
              </li>}
              {motion.knee_spacing_pct && <li>
                <span>Knee spacing · {motion.knee_spacing_pct.min.value.toFixed(1)}%–{motion.knee_spacing_pct.max.value.toFixed(1)}% of frame width</span>
                <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(motion.knee_spacing_pct!.min.timestamp_ms)}>Closest knees · {(motion.knee_spacing_pct.min.timestamp_ms / 1000).toFixed(1)}s</button>
              </li>}
            </ul>
            {movement === 'running' && <p>{view === 'side'
              ? 'Review the most bent knee frames during the stride. If a knee has too few samples, repeat from the side with that leg visible.'
              : 'Record from the side to measure knee bend during the stride.'}</p>}
            {movement === 'jump' && <p>{motion.hip_height_pct
              ? 'Use the highest-hip frame to find the rise, then step forward to review landing. Hip travel is an image measurement and can include crouching before the jump.'
              : 'Keep both hips visible through takeoff and landing to measure vertical hip travel.'}</p>}
            <p>{quality === null ? 'Tracking quality unavailable' : `${quality}% of observed frames accepted`}</p>
          </div>}
          {!motion && <div className="p3-panel p3-paper">
            <h2>Replay measurements</h2>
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
                <strong>{validAngles.length ? result.reps : '—'}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Calibrated observations</span>
                <strong>{quality === null ? '—' : `${quality}%`}</strong>
              </div>
            </div>

            <p>{result.captureQuality.accepted} accepted · {result.captureQuality.observed - result.captureQuality.accepted} excluded during calibration or tracking loss</p>
            <span className="p3-cap">Joint-angle trace</span>
            {!validAngles.length && <p>Projected angles are unavailable for this movement or camera view.</p>}
            <div className="p3-chart">
              {chartBars.map(({ f, i }) => (
                <button
                  type="button"
                  key={i}
                  aria-label={'Jump to ' + (f.timestamp_ms / 1000).toFixed(2) + ' seconds'}
                  aria-pressed={index >= i && index < i + chartStep}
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
          </div>}

          <div className="p3-panel p3-paper p3-dossier">
            <h2>Findings</h2>
            <ul className="p3-findings-list">
              {motion && !result.findings.length ? null : result.findings.length === 0 ? (
                <li>
                  <span>No local observations were recorded.</span>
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
            <div className="p3-field-engine">
              <h3>Movement engine</h3>
              {analysis?.outcome === 'abstained' && <p>{analysis.reason} {analysis.retry_hint}</p>}
              {!analysis && <p>{result.mode === 'synthetic' ? 'Generated landmarks and local measurements only.' : 'On-device landmark tracking and local measurements.'}</p>}
              {measured && (
                <>
                  <p>Analysis · {confidence(measured.confidence)}</p>
                  {measured.repetitions !== null && <p>P1 repetitions: {measured.repetitions}</p>}
                  {measured.score?.value != null && <p>P1 movement score: {measured.score.value} ({confidence(measured.score.confidence)})</p>}
                  {measured.findings.length === 0 && <p>P1 returned no findings.</p>}
                  {measured.findings.map(f => (
                    <div className="p3-engine-entry" key={f.id}>
                      <strong>{f.observation}</strong>
                      <p>{f.explanation} · {f.origin} · {confidence(f.confidence)}</p>
                      {Array.from(new Set(f.frame_indices)).map(i => frames[i] && (
                        <button key={i} type="button" className="p3-evidence-link" onClick={() => jumpToTimestamp(frames[i].timestamp_ms)}>
                          {(frames[i].timestamp_ms / 1000).toFixed(2)}s ↗
                        </button>
                      ))}
                    </div>
                  ))}
                  {!!measured.angles.length && (
                    <div className="p3-engine-entry">
                      <strong>P1 joint measurements</strong>
                      {measured.angles.map((angle, i) => <p key={i}>{angle.joint} · {angle.side} · {angle.angle_degrees === null ? 'unavailable' : angle.angle_degrees + '°'} · {angle.origin} · {confidence(angle.confidence)}</p>)}
                    </div>
                  )}
                  {measured.baseline && (
                    <div className="p3-engine-entry">
                      <strong>Personal movement baseline</strong>
                      <p>{new Date(measured.baseline.measured_at).toLocaleDateString()} · {measured.baseline.source_session_ids.length} source sessions</p>
                      {measured.baseline.score?.value != null && <p>Baseline score: {measured.baseline.score.value} ({confidence(measured.baseline.score.confidence)})</p>}
                      {measured.baseline.angles.map((angle, i) => <p key={i}>{angle.joint} · {angle.side} · {angle.angle_degrees === null ? 'unavailable' : angle.angle_degrees + '°'}</p>)}
                    </div>
                  )}
                  {measured.suggestions.length > 0 && (
                    <div className="p3-engine-entry">
                      <strong>Predicted effects</strong>
                      {measured.suggestions.map((suggestion, i) => (
                        <p key={i}>{suggestion.adjustment} · {suggestion.expected_effect} ({confidence(suggestion.confidence)})</p>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
            {result.mode === 'live' && measured && (
              <section className="p3-field-engine" aria-label="P1 movement forecast">
                <h3>Movement forecast</h3>
                {!forecast && (
                  <button type="button" className="p3-btn" disabled={forecastStatus === 'loading'} onClick={loadForecast}>
                    {forecastStatus === 'unavailable' ? 'Retry forecast' : 'Request 1-second forecast'}
                  </button>
                )}
                {forecastStatus === 'loading' && <p role="status">Requesting P1 forecast…</p>}
                {forecastStatus === 'unavailable' && <p role="status">P1 forecast unavailable. Your measured evidence is still available.</p>}
                {forecast?.outcome === 'abstained' && <p>P1 withheld the prediction. {forecast.reason} · {confidence(forecast.confidence)}</p>}
                {forecast?.outcome === 'predicted' && (
                  <>
                    <p>Predicted movement over {(forecast.horizon_ms / 1000).toFixed(2)} s after the final captured frame · {confidence(forecast.confidence)}</p>
                    {forecast.deterioration && <p>{forecast.deterioration.explanation} · {confidence(forecast.deterioration.confidence)}</p>}
                    {forecast.points.length > 0 && (
                      <table className="p3-forecast-table">
                        <caption>Predicted joint angles</caption>
                        <thead><tr><th scope="col">Offset</th><th scope="col">Joint</th><th scope="col">Angle</th><th scope="col">Uncertainty</th></tr></thead>
                        <tbody>
                          {forecast.points.flatMap((point, pointIndex) => point.joint_angles.map((angle, angleIndex) => (
                            <tr key={pointIndex + '-' + angleIndex}>
                              <td>+{point.offset_ms} ms</td>
                              <td>{angle.joint} · {angle.side}</td>
                              <td>{angle.angle_degrees === null ? 'Unavailable' : angle.angle_degrees + '°'}</td>
                              <td>{confidence(angle.confidence)}</td>
                            </tr>
                          )))}
                        </tbody>
                      </table>
                    )}
                  </>
                )}
              </section>
            )}
          </div>

          {result.mode === 'live' && <BackendReplayReview result={result} />}

          <div className="p3-panel p3-paper">
            <h2>Assessment record</h2>
            <p>Save the landmark data and observations as a JSON file.</p>
            <div className="p3-actions">
              <button type="button" className="p3-btn primary" onClick={handleExport}>
                <Download size={16} aria-hidden="true" /> Export Record (JSON)
              </button>
              {result.mode === 'live' && measured && <button
                type="button"
                className="p3-btn crimson"
                onClick={() => {
                  emitAssessmentComplete(assessmentId, sessionId, result.movement);
                  setHandoffNotice('Assessment and session identifiers sent to the coaching integration.');
                }}
              >
                Send to coaching
              </button>}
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
