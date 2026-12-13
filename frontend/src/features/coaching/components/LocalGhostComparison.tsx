import { useMemo, useState } from 'react';
import {
  bottomPoses,
  compareBottomPoses,
  type LocalBaseline,
  type SnapshotPoint,
  type ComparisonPhase,
} from '../../assessment/localComparison.ts';
import type { CompletedAssessment } from '../../assessment/p3Types.ts';
import type { KneeSide } from '../../assessment/repetitionEvidence.ts';

function Trace({ points, color, dashed }: { points: SnapshotPoint[]; color: string; dashed?: boolean }) {
  const coords = points.map((p) => [150 + p.x * 40, 190 + p.y * 40]);
  return (
    <g stroke={color} strokeWidth="4" fill="none" strokeLinejoin="round" strokeLinecap="round">
      <polyline
        points={coords.map((p) => p.join(',')).join(' ')}
        strokeDasharray={dashed ? '7 5' : undefined}
      />
      {coords.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={5} fill={color} />
      ))}
    </g>
  );
}

export function LocalGhostComparison({
  result,
  baseline,
  onBaseline,
  onClear,
  onJump,
}: {
  result: CompletedAssessment;
  baseline: LocalBaseline | null;
  onBaseline: (value: LocalBaseline) => void;
  onClear: () => void;
  onJump: (timestamp: number) => void;
}) {
  const poses = useMemo(() => bottomPoses(result), [result]);
  const [side, setSide] = useState<KneeSide>(() =>
    poses.some((p) => p.side === 'left') && (!baseline || baseline.poses.some((p) => p.side === 'left'))
      ? 'left'
      : 'right',
  );
  const [consent, setConsent] = useState(false);
  const [sameSetup, setSameSetup] = useState(false);
  const [phase, setPhase] = useState<ComparisonPhase>('Bottom');
  if (result.movement !== 'squat' || result.view !== 'side') return null;
  const active = poses.find((p) => p.side === side);
  const earlier = baseline?.poses.find((p) => p.side === side);
  const comparison = active && earlier ? compareBottomPoses(earlier, active) : null;
  const selected =
    comparison?.phases.find((p) => p.phase === phase) ?? comparison?.phases.find((p) => p.phase === 'Bottom');
  return (
    <section
      className="p3-panel p3-paper p4-dossier-body p3-ghost-local"
      aria-label="Local Ghost-Fit comparison"
    >
      <div>
        <span className="p4-chat-kicker">Ghost-Fit · captured movement phases</span>
        <h2>Compare your own movement</h2>
        <p>
          Compare the first adequately measured repetition in each capture at shared movement-phase anchors.
          No interpolation, ideal pose or corrective instruction is generated.
        </p>
      </div>
      {!baseline ? (
        <>
          {!poses.length ? (
            <p className="p4-empty">
              Comparison unavailable: no adequately observed side-view squat repetition.
            </p>
          ) : (
            <>
              <label className="p3-check">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />{' '}
                Keep up to five small three-joint snapshots and angle measurements per visible knee in this
                tab for a follow-up comparison. The baseline is not uploaded or stored in account history.
              </label>
              <button
                type="button"
                className="p3-btn primary"
                disabled={!consent}
                onClick={() => onBaseline({ poses })}
              >
                Keep this capture as baseline &amp; start fresh screening
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <div className="p4-section-head">
            <label>
              Same knee{' '}
              <select
                value={side}
                onChange={(e) => {
                  setSide(e.target.value as KneeSide);
                  setPhase('Bottom');
                  setSameSetup(false);
                }}
              >
                <option value="left">Left</option>
                <option value="right">Right</option>
              </select>
            </label>
            <button type="button" className="p3-btn" onClick={onClear}>
              Delete baseline
            </button>
          </div>
          <label className="p3-check">
            <input type="checkbox" checked={sameSetup} onChange={(e) => setSameSetup(e.target.checked)} /> I
            used the same unloaded movement, person, camera orientation, framing and setup in both captures.
          </label>
          {!comparison ? (
            <p className="p4-empty">
              No comparable bottom poses for this knee and setup. The comparison is withheld.
            </p>
          ) : !sameSetup ? (
            <p className="p4-note">Confirm the setup before showing an overlay.</p>
          ) : (
            selected && (
              <>
                <label className="p3-field">
                  Matched phase{' '}
                  <select
                    value={selected.phase}
                    onChange={(e) => setPhase(e.target.value as ComparisonPhase)}
                  >
                    {comparison.phases.map((p) => (
                      <option key={p.phase} value={p.phase}>
                        {p.phase}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="p4-note">
                  {comparison.phases.length} of 5 shared phase anchors available. Midpoints use nearby
                  recorded frames; unavailable phases are omitted.
                </p>
                <svg
                  viewBox="0 0 300 250"
                  className="p3-judge-pose"
                  role="img"
                  aria-label="Actual baseline and follow-up hip, knee and ankle landmarks at a matched phase, aligned at the ankle and scaled by lower-leg length"
                >
                  <g stroke="#594b3d" opacity=".45">
                    {[30, 70, 110, 150, 190, 230].map((y) => (
                      <path key={y} d={`M0 ${y} H300`} />
                    ))}
                    {[30, 70, 110, 150, 190, 230, 270].map((x) => (
                      <path key={x} d={`M${x} 0 V250`} />
                    ))}
                  </g>
                  <Trace points={selected.before.points} color="#d5ba90" dashed />
                  <Trace points={selected.after.points} color="#ff7160" />
                </svg>
                <p className="p4-note">
                  Dashed: baseline · Red: follow-up. Actual three-joint landmarks, normalized to ankle
                  position and lower-leg length. No rotation or artificial correction.
                </p>
                <dl className="p4-metrics">
                  <div>
                    <dt>Baseline · rep {comparison.baseline.rep.number}</dt>
                    <dd>{selected.before.angle}°</dd>
                  </div>
                  <div>
                    <dt>Follow-up · rep {comparison.followup.rep.number}</dt>
                    <dd>{selected.after.angle}°</dd>
                  </div>
                  <div>
                    <dt>Difference</dt>
                    <dd>
                      {selected.angleChange > 0 ? '+' : ''}
                      {selected.angleChange}°
                    </dd>
                  </div>
                </dl>
                <button type="button" className="p3-btn" onClick={() => onJump(selected.after.timestampMs)}>
                  Inspect follow-up frame
                </button>
              </>
            )
          )}
        </>
      )}
      <p className="p4-note">
        A difference is not proof of improvement, recovery or injury risk. Stop if discomfort occurs. This is
        a temporary local comparison, not a trusted account assessment.
      </p>
    </section>
  );
}
