import { useMemo, useState } from 'react';
import { describeRepChange, squatObservations, type KneeSide } from './repetitionEvidence.ts';
import type { CompletedAssessment } from './p3Types.ts';

export function RepetitionEvidence({
  result,
  onJump,
}: {
  result: CompletedAssessment;
  onJump: (timestamp: number) => void;
}) {
  const [side, setSide] = useState<KneeSide>(() => {
    if ('side' in result.measurements && (result.measurements.side === 'left' || result.measurements.side === 'right')) {
      return result.measurements.side;
    }
    return squatObservations(result.measurements, 'left').some(Boolean) ? 'left' : 'right';
  });
  const observations = useMemo(
    () => squatObservations(result.measurements, side),
    [result.measurements, side],
  );
  const change = describeRepChange(observations);
  if (result.movement !== 'squat' || result.view !== 'side') return null;
  return (
    <section className="p3-panel p3-paper p4-dossier-body" aria-label="Measured repetition consistency">
      <div className="p4-section-head">
        <div>
          <span className="p4-chat-kicker">Measured evidence · local preview</span>
          <h2>Movement consistency</h2>
        </div>
        <label>
          Visible knee{' '}
          <select value={side} onChange={(event) => setSide(event.target.value as KneeSide)}>
            <option value="left">Left</option>
            <option value="right">Right</option>
          </select>
        </label>
      </div>
      <p>
        Compare projected knee angles at the bottom of server-detected squat repetitions. Select a measurement
        to inspect the corresponding frame.
      </p>
      {observations.length === 0 ? (
        <p className="p4-empty">No complete squat repetitions were detected.</p>
      ) : (
        <>
          <div className="p3-rep-legend">
            <span>Minimum projected angle · fixed 0–180° scale</span>
            <span>Select to review</span>
          </div>
          <div className="p3-rep-plot" role="group" aria-label="Measured repetition angles">
            {observations.map((rep, index) =>
              rep ? (
                <button
                  key={index}
                  className="p3-rep-tile"
                  type="button"
                  onClick={() => onJump(rep.bottomMs)}
                  aria-label={
                    'Review repetition ' +
                    (index + 1) +
                    ' minimum ' +
                    rep.minimum +
                    ' degrees at ' +
                    (rep.bottomMs / 1000).toFixed(2) +
                    ' seconds'
                  }
                >
                  <strong>Rep {index + 1}</strong>
                  <div className="p3-rep-track" aria-hidden="true">
                    <span style={{ height: (rep.minimum / 180) * 100 + '%' }} />
                  </div>
                  <b>{rep.minimum}°</b>
                  <span>{(rep.durationMs / 1000).toFixed(2)}s cycle</span>
                  <small>Review {(rep.bottomMs / 1000).toFixed(1)}s ↗</small>
                </button>
              ) : (
                <div key={index} className="p3-rep-tile p3-rep-missing">
                  <strong>Rep {index + 1}</strong>
                  <div className="p3-rep-track" aria-hidden="true" />
                  <b>—</b>
                  <span>Insufficient evidence</span>
                </div>
              ),
            )}
          </div>
        </>
      )}
      {change ? (
        <dl className="p4-metrics">
          <div>
            <dt>First → last minimum</dt>
            <dd>
              {change.angleChange > 0 ? '+' : ''}
              {change.angleChange}°
            </dd>
          </div>
          <div>
            <dt>Across-rep range</dt>
            <dd>{change.range}°</dd>
          </div>
          <div>
            <dt>Cycle time change</dt>
            <dd>
              {change.durationChangeMs > 0 ? '+' : ''}
              {(change.durationChangeMs / 1000).toFixed(2)}s
            </dd>
          </div>
        </dl>
      ) : (
        <p className="p4-note">
          A trend requires at least two complete, continuously visible repetitions. Missing observations are
          not estimated.
        </p>
      )}
      <p className="p4-note">
        A changing angle or cycle duration is an observation, not proof of fatigue, unsafe form or injury
        risk. No prediction or clinical threshold has been validated.
      </p>
    </section>
  );
}
