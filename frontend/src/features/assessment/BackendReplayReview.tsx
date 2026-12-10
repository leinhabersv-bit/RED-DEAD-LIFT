import { useEffect, useRef, useState } from 'react';
import { measureMotion } from './motionMeasurements.ts';
import type { ReplayReview, ReplayReviewRequest, ReplayValues } from '../../types/contracts.ts';
import type { CompletedAssessment } from './p3Types.ts';

const labels = {
  knee_angle: 'Projected knee angle',
  left_knee_degrees: 'Left knee angle',
  right_knee_degrees: 'Right knee angle',
  hip_height_pct: 'Hip position from bottom of frame',
  knee_spacing_pct: 'Knee spacing in frame',
};

const emptyValues: ReplayValues = {
  knee_angle: null,
  left_knee_degrees: null,
  right_knee_degrees: null,
  hip_height_pct: null,
  knee_spacing_pct: null,
};

export function BackendReplayReview({ result }: { result: CompletedAssessment }) {
  const requestRef = useRef<AbortController | null>(null);
  const [review, setReview] = useState<ReplayReview | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  useEffect(() => () => requestRef.current?.abort(), []);

  async function requestReview() {
    if (requestRef.current) return;
    const request = new AbortController();
    requestRef.current = request;
    setStatus('loading');
    try {
      const { movement, view, frames } = result;
      const samples = frames.map(frame => {
        const projected = movement === 'running' || movement === 'jump'
          ? measureMotion(movement, view, frame)
          : { knee_angle: frame.angle };
        return {
          timestamp_ms: frame.timestamp_ms,
          values: { ...emptyValues, ...projected },
        };
      });
      const response = await fetch('/api/replay/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ samples } satisfies ReplayReviewRequest),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok) throw new Error('Replay review unavailable');
      const data: ReplayReview = await response.json();
      if (!request.signal.aborted) {
        setReview(data);
        setStatus('idle');
      }
    } catch {
      if (!request.signal.aborted) setStatus('error');
    } finally {
      requestRef.current = null;
    }
  }

  return (
    <section className="p3-panel p3-paper" aria-label="Server review">
      <h2>Server review</h2>
      <p>Send projected measurements and relative timestamps to SafeMove for a summary of measurement ranges and tracking gaps. Video and raw landmarks stay on this device.</p>
      {!review && <button type="button" className="p3-btn" disabled={status === 'loading'} onClick={requestReview}>
        {status === 'error' ? 'Retry server review' : 'Request server review'}
      </button>}
      {status === 'loading' && <p role="status">Requesting server review…</p>}
      {status === 'error' && <p role="alert">Server review is unavailable. Your on-device replay and export are ready.</p>}
      {review && <div role="status">
        <p>Reviewed {(review.duration_ms / 1000).toFixed(2)} seconds of retained data. Largest gap between retained samples: {(review.longest_gap_ms / 1000).toFixed(2)} seconds.</p>
        <ul>
          {Object.entries(labels).map(([key, label]) => {
            const range = review.measurements[key as keyof typeof labels];
            if (!range) return null;
            const unit = key.endsWith('_pct') ? '%' : '°';
            return <li key={key}>{label} · {range.minimum.toFixed(1)}{unit}–{range.maximum.toFixed(1)}{unit} across {range.sample_count} samples</li>;
          })}
        </ul>
      </div>}
    </section>
  );
}
