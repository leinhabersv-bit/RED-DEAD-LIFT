import { useState } from 'react';
import type { CompletedAssessment } from './p3Types.ts';
import type { CaptureEvidenceDigest } from './captureEvidenceDigest.ts';

const limits = {
  squat: 'Only a supported side view can show squat phases. An unseen knee cannot be reconstructed.',
  running: 'Fixed side treadmill view. Knee bend alone cannot verify foot contact, swing or cadence.',
  jump: 'Hip travel is relative to image height. It cannot establish landing force or left–right loading.',
  deadlift: 'Unloaded side view. Knee angles cannot establish back position or lockout.',
  lunge: 'Front view. A visible knee does not identify the lead leg or verify a complete step.',
};

export function FrameInspector({ result, digest, jump }: {
  result: CompletedAssessment;
  digest: CaptureEvidenceDigest;
  jump: (ms: number) => void;
}) {
  const [index, setIndex] = useState(0);
  const samples = result.measurements.samples;
  const point = samples[index];
  const previous = samples[index - 1];
  return <details className="frame-links frame-inspector">
    <summary>Inspect timing and tracking limits</summary>
    <p>{limits[result.movement]}</p>
    {point && digest.sampleCount && digest.metrics.length ? <>
      <label>Camera sample {index + 1} of {digest.sampleCount}
        <input type="range" min={0} max={samples.length - 1} value={index}
          onChange={event => setIndex(Number(event.target.value))} />
      </label>
      <output>{point.timestamp_ms} ms {previous && ' · ' + (point.timestamp_ms - previous.timestamp_ms) + ' ms since previous sample'}</output>
      <dl>{digest.metrics.map(metric => {
        const value = point.values[metric.key];
        const valid = typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= metric.max;
        return <div key={metric.key}>
          <dt>{metric.en} · {metric.samples}/{digest.sampleCount} samples</dt>
          <dd>{valid ? value.toFixed(1) + metric.unit : 'Missing'}</dd>
        </div>;
      })}</dl>
      <button type="button" className="p3-btn" onClick={() => jump(point.timestamp_ms)}>Show this frame</button>
    </> : <p>No ordered series of usable measurements to inspect.</p>}
    <p>These projections use the same timestamp. Missing values stay blank. Coverage describes tracking, not confidence or symmetry.</p>
    <p>Camera only · Video stays on this device. The server analyzes landmarks. No wearable, workload or recovery readings are linked.</p>
    {!result.trustedReference && <p>No verified account reference for this replay. Forecasts, personalized corrections and cross-exercise comparisons are unavailable.</p>}
  </details>;
}
