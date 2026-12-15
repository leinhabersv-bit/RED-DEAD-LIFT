import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

type Status = {
  measurement: string;
  account: string;
  adaption: string;
  elevenlabs: string;
  detail: string;
  checkedAt?: string;
};
const pending: Status = {
  measurement: 'Checking',
  account: 'Checking',
  adaption: 'Not verified',
  elevenlabs: 'Not verified',
  detail: 'Checking service availability. This is not a camera or end-to-end test.',
};

export function ServiceReadiness() {
  const [status, setStatus] = useState<Status>(pending);
  const [revision, setRevision] = useState(0);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    async function read(path: string): Promise<Record<string, unknown> | null> {
      try {
        const response = await fetch(path, {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
        });
        if (!response.ok) return null;
        const value: unknown = await response.json();
        return value && typeof value === 'object' && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    function providerLabel(info: Record<string, unknown> | null, key: string) {
      const integrations = info?.integrations;
      if (!integrations || typeof integrations !== 'object' || Array.isArray(integrations))
        return 'Not confirmed';
      const state = (integrations as Record<string, unknown>)[key];
      const providerStatus=info?.provider_status;
      if(providerStatus && typeof providerStatus==='object' && !Array.isArray(providerStatus)) {
        const detail=(providerStatus as Record<string,unknown>)[key];
        if (detail && typeof detail === 'object') {
          switch ((detail as Record<string, unknown>).reason) {
            case 'account_service_required': return 'Needs account service';
            case 'deployment_controls_required': return 'Live access gated';
            case 'disabled': return 'Disabled';
            case 'invalid_configuration': return 'Setup error';
          }
        }
      }
      if (state === 'available') return 'Available';
      if (state === 'degraded') return 'Limited service';
      return state === 'configured'
        ? 'Configured'
        : state === 'mock'
          ? 'Synthetic / mock'
          : state === 'pending' || state === 'unconfigured'
            ? 'Not configured'
            : 'Not confirmed';
    }
    void Promise.all([read('/health'), read('/api/account/status'), read('/api/info')]).then(
      ([health, account, info]) => {
        if (controller.signal.aborted) return;
        setStatus({
          measurement: health?.status === 'healthy' ? 'API reachable' : 'Not confirmed',
          account:
            account?.configured === true
              ? 'Configured'
              : account?.configured === false
                ? 'Not configured'
                : 'Not confirmed',
          adaption: providerLabel(info, 'adaption_ai'),
          elevenlabs: providerLabel(info, 'elevenlabs'),
          checkedAt: new Date().toISOString(),
          detail:
            account?.configured === false
              ? 'You can measure and export a session as a guest. Account history and personalized coaching are offline.'
              : 'Configuration and reachability do not verify database writes, camera measurement or external AI execution.',
        });
      },
    );
    return () => controller.abort();
  }, [revision]);
  return (
    <details className="p3-service-readiness">
      <summary>
        <span>Service status</span>
        <strong>
          {status.measurement === 'API reachable'
            ? 'Server online'
            : status.measurement === 'Checking'
              ? 'Checking…'
              : 'Server unconfirmed'}
        </strong>
      </summary>
      <div className="p4-section-head">
        <h2>Connected services</h2>
        <button
          type="button"
          className="p3-btn"
          onClick={() => {
            request.current?.abort();
            setStatus(pending);
            setRevision((v) => v + 1);
          }}
        >
          <RefreshCw size={15} aria-hidden="true" /> Check again
        </button>
      </div>
      <dl aria-live="polite">
        <div>
          <dt>Measurement API</dt>
          <dd>{status.measurement}</dd>
        </div>
        <div>
          <dt>Account service</dt>
          <dd>{status.account}</dd>
        </div>
        <div>
          <dt>Adaption AI</dt>
          <dd>{status.adaption}</dd>
        </div>
        <div>
          <dt>ElevenLabs</dt>
          <dd>{status.elevenlabs}</dd>
        </div>
      </dl>
      <p className="p4-note">
        {status.detail}
        {status.checkedAt && ' · Checked ' + new Date(status.checkedAt).toLocaleTimeString()}
      </p>
    </details>
  );
}
