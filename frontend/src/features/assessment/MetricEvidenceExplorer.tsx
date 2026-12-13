import { useMemo, useState } from 'react';
import type { ReplaySample } from '../../types/contracts.ts';
import { measurementTrace, TRACE_METRICS } from './measurementTrace.ts';
import { Activity } from 'lucide-react';

const format = (v: number) => Number(v.toFixed(1)).toString();
export function MetricEvidenceExplorer({
  samples,
  activeMs,
  onJump,
}: {
  samples: readonly ReplaySample[];
  activeMs: number | undefined;
  onJump: (ms: number) => void;
}) {
  const traces = useMemo(
    () =>
      TRACE_METRICS.flatMap((metric) => {
        const trace = measurementTrace(samples, metric.key, metric.scale);
        return trace ? [{ metric, trace }] : [];
      }),
    [samples],
  );
  const [selection, setSelection] = useState<string>('');
  const entry = traces.find((t) => t.metric.key === selection) ?? traces[0];
  if (!entry)
    return (
      <section className="p3-panel p3-paper p3-metric-explorer">
        <h2>Measurement explorer</h2>
        <p>
          There are no usable projected measurements for this capture. No movement conclusion is supplied.
        </p>
      </section>
    );
  const { metric, trace } = entry;
  const current = trace.points.find((p) => p.timestampMs === activeMs);
  const x = (ms: number) => 42 + ((ms - trace.startMs) / Math.max(1, trace.endMs - trace.startMs)) * 334;
  const y = (value: number) => 162 - (value / metric.scale) * 138;
  const activeInRange = typeof activeMs === 'number' && activeMs >= trace.startMs && activeMs <= trace.endMs;
  return (
    <section className="p3-panel p3-paper p3-metric-explorer" aria-label="Projected measurement explorer">
      <div className="p4-section-head">
        <div>
          <span className="p4-chat-kicker">Frame by frame</span>
          <h2>
            <Activity size={20} aria-hidden="true" /> Measurement explorer
          </h2>
        </div>
        <label className="p3-field">
          Metric
          <select value={metric.key} onChange={(e) => setSelection(e.target.value)}>
            {traces.map((t) => (
              <option key={t.metric.key} value={t.metric.key}>
                {t.metric.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p>
        Choose a measurement, then jump to its lowest or highest frame in the replay. Gaps indicate missing
        data.
      </p>
      <div className="trace-readout">
        <div>
          <span>Lowest</span>
          <strong>
            {format(trace.minimum.value)} {metric.unit}
          </strong>
        </div>
        <div>
          <span>Replay frame</span>
          <strong>{current ? format(current.value) + ' ' + metric.unit : '—'}</strong>
        </div>
        <div>
          <span>Highest</span>
          <strong>
            {format(trace.maximum.value)} {metric.unit}
          </strong>
        </div>
      </div>
      <div className="p3-trace-frame">
        <svg
          viewBox="0 0 400 195"
          role="img"
          aria-label={metric.label + ' across the capture; missing data breaks the line'}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <g key={f}>
              <line
                x1="42"
                x2="376"
                y1={y(f * metric.scale)}
                y2={y(f * metric.scale)}
                stroke="#c8aa87"
                strokeWidth=".6"
              />
              <text x="35" y={y(f * metric.scale) + 4} textAnchor="end" fontSize="10" fill="#58412f">
                {format(f * metric.scale)}
              </text>
            </g>
          ))}
          {trace.runs.map((run, i) =>
            run.length > 1 ? (
              <polyline
                key={i}
                points={run.map((p) => x(p.timestampMs) + ',' + y(p.value)).join(' ')}
                stroke="#982927"
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                fill="none"
              />
            ) : (
              <circle key={i} cx={x(run[0].timestampMs)} cy={y(run[0].value)} r="3" fill="#982927" />
            ),
          )}
          {activeInRange && (
            <line
              x1={x(activeMs!)}
              x2={x(activeMs!)}
              y1="24"
              y2="162"
              stroke="#866341"
              strokeDasharray="4 4"
            />
          )}
          {current && (
            <circle
              cx={x(current.timestampMs)}
              cy={y(current.value)}
              r="5"
              fill="#a91e20"
              stroke="#fff3dc"
              strokeWidth="2"
            />
          )}
          <text x="42" y="183" fontSize="10" fill="#58412f">
            {(trace.startMs / 1000).toFixed(2)}s
          </text>
          <text x="376" y="183" textAnchor="end" fontSize="10" fill="#58412f">
            {(trace.endMs / 1000).toFixed(2)}s
          </text>
        </svg>
        <p className="p4-note">
          {trace.observed}/{trace.total} retained frames contain this measurement.
        </p>
      </div>
      <div className="p3-actions p3-trace-actions">
        <button type="button" className="p3-btn" onClick={() => onJump(trace.minimum.timestampMs)}>
          Replay low · {(trace.minimum.timestampMs / 1000).toFixed(2)}s
        </button>
        <button type="button" className="p3-btn" onClick={() => onJump(trace.maximum.timestampMs)}>
          Replay high · {(trace.maximum.timestampMs / 1000).toFixed(2)}s
        </button>
      </div>
      <p className="p4-note">
        Coverage counts usable frames. Hip height and knee spacing are percentages of the image and cannot
        measure force or injury risk.
      </p>
    </section>
  );
}
