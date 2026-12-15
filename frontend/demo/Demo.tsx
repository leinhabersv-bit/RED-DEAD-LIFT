import { useState } from 'react'
import { ResearchPreview } from '../tests/fixtures/p4-recovery/ResearchPreview'
import squat from '../../docs/examples/p2-squat-handoff.json'
import './demo.css'

const scenarios = {
  measured: 'Synthetic squat result',
  low: 'Low-confidence result',
  missing: 'Missing observations',
  hold: 'Safety restriction',
  offline: 'Provider unavailable',
} as const
type Scenario = keyof typeof scenarios

export function Demo() {
  const [scenario, setScenario] = useState<Scenario>('measured')
  const [stopped, setStopped] = useState(false)
  const result = {
    measured: 'Fixture score ' + squat.cases.trusted.score + '. This example illustrates the result format.',
    low: 'Assessment withheld because the fixture confidence is below the acceptance threshold.',
    missing: 'Practice guidance withheld because the fixture contains no supported findings.',
    hold: 'Safety restriction active. Practice and audio are unavailable.',
    offline: 'Provider unavailable. The demo can show reviewed fixture text. Audio is unavailable.',
  }[scenario]

  return (
    <>
      <header>
        <p>SafeMove · Team RED DEAD LIFT</p>
        <h1>Synthetic Demonstration — Not a Clinical Assessment.</h1>
        <p>Recorded examples only. Coaching and voice providers are offline. No camera or account is required.</p>
      </header>
      <main>
        <section aria-label="Assessment outcomes">
          <h2>Assessment and safety</h2>
          {stopped ? (
            <><p role="status">Session stopped. Results and guidance cleared.</p>
              <button onClick={() => { setScenario('measured'); setStopped(false) }}>Start fresh synthetic session</button></>
          ) : (
            <>
              <label>Scenario <select value={scenario} onChange={event => setScenario(event.target.value as Scenario)}>
                {Object.entries(scenarios).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select></label>
              <p role="status">{result}</p>
              <button onClick={() => setStopped(true)}>Stop session</button>
            </>
          )}
        </section>
        {!stopped && <ResearchPreview embedded />}
      </main>
    </>
  )
}
