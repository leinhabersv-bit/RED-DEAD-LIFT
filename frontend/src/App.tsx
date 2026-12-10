import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { BrowserRouter, Link, Route, Routes, useNavigate } from 'react-router-dom'
import { ArrowRight, ArrowUpRight, Check, Crosshair, Dumbbell, ScanLine, X } from 'lucide-react'
import hingeArt from './features/assessment/art/movement-hinge.webp'
import squatArt from './features/assessment/art/movement-squat.webp'
import lungeArt from './features/assessment/art/movement-lunge.webp'
import runArt from './features/assessment/art/movement-run.webp'
import landArt from './features/assessment/art/movement-land.webp'
import './App.css'

const Assessment = lazy(async () => {
  const { RedDeadLiftApp } = await import('./features/assessment/RedDeadLiftApp')
  return { default: RedDeadLiftApp }
})

const movements = [
  { name: 'Deadlift', id: 'deadlift', art: hingeArt, detail: 'Hip hinge & trunk control', setup: 'Set up sideways to the camera with your entire body and the barbell in frame.' },
  { name: 'Squat', id: 'squat', art: squatArt, detail: 'Depth & lower-body alignment', setup: 'Leave enough room in the frame to stay visible at the top and bottom of the squat.' },
  { name: 'Lunge', id: 'lunge', art: lungeArt, detail: 'Balance & single-leg control', setup: 'Keep both feet in frame and leave space to take a full step.' },
  { name: 'Running', id: 'running', art: runArt, detail: 'Stride & running mechanics', setup: 'Choose a clear side view with room to capture several strides.' },
  { name: 'Jump', id: 'jump', art: landArt, detail: 'Takeoff & landing mechanics', setup: 'Leave headroom above your standing position and keep the landing area in frame.' },
] as const

type Movement = (typeof movements)[number]

function App() {
  const dialog = useRef<HTMLDialogElement>(null)
  const guideTrigger = useRef<HTMLElement | null>(null)
  const movementHeading = useRef<HTMLHeadingElement>(null)
  const [movement, setMovement] = useState<Movement>(movements[0])
  const [ready, setReady] = useState(false)
  const [catalog, setCatalog] = useState<Movement[]>([...movements])
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'live' | 'offline'>('loading')

  useEffect(() => {
    const controller = new AbortController()
    let mounted = true
    const timeout = window.setTimeout(() => controller.abort(), 5000)

    async function loadCatalog() {
      try {
        const response = await fetch('/api/info', { signal: controller.signal })
        if (!response.ok) throw new Error('Movement catalog request failed')

        const data: { movements?: unknown } = await response.json()
        if (!Array.isArray(data?.movements)) throw new Error('Invalid movement catalog')

        const names = new Set<unknown>(data.movements)
        const available = movements.filter((item) => names.has(item.name))
        if (available.length === 0) throw new Error('No supported movements returned')

        if (!mounted) return
        setCatalog(available)
        setCatalogStatus('live')
      } catch {
        if (mounted) setCatalogStatus('offline')
      } finally {
        window.clearTimeout(timeout)
      }
    }

    void loadCatalog()
    return () => {
      mounted = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [])

  function openSetup(selected: Movement) {
    guideTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setMovement(selected)
    setReady(false)
    dialog.current?.showModal()
  }

  return (
    <>
      <a className="skip-link" href="#site-content">Skip to content</a>
      <header className="site-header">
        <div className="shell header-inner">
          <a className="brand" href="#" aria-label="Red Dead Lift home">
            <span className="brand-mark"><Dumbbell size={21} /></span> Red Dead <span>Lift</span>
          </a>
          <nav aria-label="Main navigation">
            <a href="#movements">Movements</a>
            <Link className="assessment-nav-link" to="/assessment">Assessment <ArrowUpRight size={13} aria-hidden="true" /></Link>
          </nav>
          <button className="button button-outline" onClick={() => openSetup(catalog.includes(movement) ? movement : catalog[0])}>
            View setup guide <ArrowUpRight size={16} />
          </button>
        </div>
      </header>

      <main id="site-content" tabIndex={-1}>
        <section className="hero">
          <div className="shell hero-inner">
            <div className="hero-copy">
              <p className="eyebrow"><span className="signal" /> Movement assessment</p>
              <h1>Red Dead<br /><em>Lift.</em></h1>
            </div>
            <figure className="hero-visual">
              <img src="/frontier-deadlift.webp" srcSet="/frontier-deadlift-480.webp 480w, /frontier-deadlift-768.webp 768w, /frontier-deadlift-1152.webp 1152w, /frontier-deadlift.webp 1500w" sizes="(max-width: 780px) 100vw, 65vw" alt="Illustration of a frontier lifter gripping a barbell at sundown" width="1500" height="1000" fetchPriority="high" />
              <span className="frame-corner top-right" />
              <span className="frame-corner bottom-right" />
              <figcaption><ScanLine size={17} /> Deadlift <span>Side view</span></figcaption>
            </figure>
            <div className="hero-copy hero-details">
              <p className="intro">Explore the movement library and learn how to frame each exercise for a form assessment.</p>
              <div className="hero-actions">
                <Link className="button button-accent" to="/assessment">
                  Open assessment <ArrowRight size={18} aria-hidden="true" />
                </Link>
                <button className="button button-outline" onClick={() => openSetup(catalog.includes(movement) ? movement : catalog[0])}>
                  View setup guide
                </button>
              </div>
            </div>
          </div>
        </section>

        <section className="shell movements" id="movements">
          <p className="eyebrow section-label"><Crosshair size={16} /> Movement library</p>
          <h2 ref={movementHeading} tabIndex={-1}>Choose your movement.</h2>
          <p>Pick an exercise to see its camera setup.</p>
          <p className="catalog-status" role="status">
            {catalogStatus === 'loading' && 'Loading the movement catalog…'}
            {catalogStatus === 'live' && `${catalog.length} ${catalog.length === 1 ? 'movement' : 'movements'} from the live catalog`}
            {catalogStatus === 'offline' && 'Live catalog unavailable. Showing built-in setup guides.'}
          </p>
          <div className="movement-grid">
            {catalog.map((item) => (
              <button key={item.name} className="movement-card" onClick={() => openSetup(item)}>
                <img className="movement-art" src={item.art} alt="" width={360} height={480} loading="lazy" decoding="async" />
                <span className="movement-caption">
                  <strong>{item.name}</strong>
                  <span className="movement-detail">{item.detail}</span>
                </span>
                <ArrowUpRight className="movement-arrow" size={19} aria-hidden="true" />
              </button>
            ))}
          </div>
        </section>

        <section className="workflow" id="how-it-works">
          <div className="shell workflow-inner">
            <div className="workflow-cover">
              <p className="eyebrow section-label"><ScanLine size={16} /> How it works</p>
              <h2>Set up<br />your shot.</h2>
            </div>
            <ol>
              <li><strong>Choose an exercise</strong><span>Open the setup guide for the movement you plan to record.</span></li>
              <li><strong>Check your framing</strong><span>Use the movement-specific cue and leave room for the full range of motion.</span></li>
              <li><strong>Review your setup</strong><span>Try the framing checklist without recording or scoring.</span><button className="guide-action" onClick={() => openSetup(catalog.includes(movement) ? movement : catalog[0])}>Open setup guide <ArrowRight size={16} aria-hidden="true" /></button></li>
            </ol>
          </div>
        </section>
      </main>

      <footer className="shell site-footer">
        <a className="brand" href="#" aria-label="Red Dead Lift home">
          <span className="brand-mark"><Dumbbell size={20} /></span> Red Dead <span>Lift</span>
        </a>
        <p>Predict. Prevent. Perform.</p>
      </footer>

      <dialog ref={dialog} aria-labelledby="setup-title" onClose={() => {
        if (!guideTrigger.current?.isConnected) movementHeading.current?.focus();
      }}>
        <form method="dialog" className="dialog-close">
          <button className="icon-button" aria-label="Close setup"><X size={21} /></button>
        </form>
        <div className="setup-heading">
          <img src={movement.art} alt="" width="360" height="584" />
          <div>
            <p className="eyebrow section-label"><ScanLine size={16} /> Setup guide</p>
            <h2 id="setup-title">{movement.name} setup</h2>
          </div>
        </div>
        <p>{movement.setup}</p>
        <label className="check-row">
          <input type="checkbox" checked={ready} onChange={(event) => setReady(event.target.checked)} />
          I’ve reviewed the camera framing.
        </label>
        <p className="setup-status" role="status">
          {ready ? <><Check size={18} /> Framing checklist complete.</> : 'Review the framing cue before you open the camera assessment.'}
        </p>
        <Link className="button button-accent" to={`/assessment?movement=${movement.id}`}>
          Begin camera assessment <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </dialog>
    </>
  )
}

function AssessmentRoute() {
  const navigate = useNavigate()
  return (
    <Suspense fallback={<main className="shell"><p role="status">Loading assessment…</p></main>}>
      <Assessment onGoHome={() => navigate('/')} />
    </Suspense>
  )
}

export default function Site() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/assessment" element={<AssessmentRoute />} />
        <Route path="*" element={<App />} />
      </Routes>
    </BrowserRouter>
  )
}
