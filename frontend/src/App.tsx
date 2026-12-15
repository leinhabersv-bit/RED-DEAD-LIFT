import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createBrowserRouter, Link, Outlet, RouterProvider, useLocation, useNavigate } from 'react-router-dom'
import { ArrowRight, ArrowUpRight, Check, Crosshair, Dumbbell, Menu, ScanLine, X } from 'lucide-react'
import hingeArt from './features/assessment/art/movement-hinge.webp'
import deadliftArt from './features/assessment/art/movement-deadlift.webp'
import squatArt from './features/assessment/art/movement-squat.webp'
import lungeArt from './features/assessment/art/movement-lunge.webp'
import runArt from './features/assessment/art/movement-run.webp'
import landArt from './features/assessment/art/movement-land.webp'
import { SessionBoundary } from './SessionBoundary'
import './App.css'
import './frontier.css'
import './studio.css'

const loadAssessment = () => import('./features/assessment/RedDeadLiftApp')
function warmAssessment() {
  void loadAssessment().catch(() => { /* Navigation retains its normal error handling. */ })
}

// Catalog illustrations are editorial; the deadlift screening remains unloaded.
const movements = [
  { name: 'Deadlift', id: 'deadlift', art: deadliftArt, detail: 'Unloaded hip hinge & knee-angle preview', setup: 'Keep the movement unloaded. Set up sideways to the camera with your entire body in frame.' },
  { name: 'Squat', id: 'squat', art: squatArt, detail: 'Knee bend & squat count', setup: 'Leave enough room in the frame to stay visible at the top and bottom of the squat.' },
  { name: 'Lunge', id: 'lunge', art: lungeArt, detail: 'Front-view knee alignment', setup: 'Face the lens. Keep both feet and your full stance in frame, with a clear step-length space.' },
  { name: 'Running', id: 'running', art: runArt, detail: 'Side-view knee bend & stride replay', setup: 'Choose a clear side view with room to capture several strides.' },
  { name: 'Jump', id: 'jump', art: landArt, detail: 'Hip travel & landing replay', setup: 'Face the lens. Leave headroom above your standing position and keep both feet and the landing area in frame.' },
] as const

type Movement = (typeof movements)[number]

function App() {
  const navigate = useNavigate()
  const dialog = useRef<HTMLDialogElement>(null)
  const guideTrigger = useRef<HTMLElement | null>(null)
  const movementHeading = useRef<HTMLHeadingElement>(null)
  const [selection, setMovement] = useState<Movement | null>(null)
  const [ready, setReady] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuToggle = useRef<HTMLButtonElement>(null)
  const [catalog, setCatalog] = useState<Movement[]>([...movements])
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'live' | 'offline'>('loading')

  useEffect(() => {
    // Warm the lazy route without competing with the initial artwork on slow mobile data.
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
    if (connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? '')) return
    const timer = window.setTimeout(warmAssessment, 1600)
    return () => window.clearTimeout(timer)
  }, [])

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

  const [showDock, setShowDock] = useState(false)
  useEffect(() => {
    const actions = document.querySelector('.hero-actions')
    if (!actions) return
    const observer = new IntersectionObserver(([entry]) => {
      setShowDock(entry.boundingClientRect.bottom <= 0)
    })
    observer.observe(actions)
    return () => observer.disconnect()
  }, [])

  const movement = selection && catalog.includes(selection) ? selection : null

  function openSetup(selected: Movement | null = null) {
    guideTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    warmAssessment()
    setMovement(selected)
    setReady(false)
    dialog.current?.showModal()
  }

  return (
    <div className="frontier-home">
      <a className="skip-link" href="#site-content">Skip to content</a>
      <header className="site-header" onKeyDown={event => {
        if (event.key === 'Escape' && menuOpen) { setMenuOpen(false); menuToggle.current?.focus() }
      }}>
        <div className="shell header-inner">
          <a className="brand" href="#site-content" aria-label="Red Dead Lift home">
            <span className="brand-mark"><Dumbbell size={21} /></span> Red Dead <span>Lift</span>
          </a>
          <button ref={menuToggle} className="mobile-menu-toggle" type="button" aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} aria-controls="main-navigation" onClick={() => setMenuOpen(open => !open)}>
            {menuOpen ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
          </button>
          <nav id="main-navigation" aria-label="Main navigation" data-open={menuOpen} onClick={() => setMenuOpen(false)}>
            <a href="#movements">Movements</a>
            <a href="#how-it-works">Field guide</a>
            <Link to="/assessment?account=1">Account</Link>
            <Link className="assessment-nav-link" to="/assessment" viewTransition onPointerEnter={warmAssessment} onFocus={warmAssessment}>Assessment hub <ArrowUpRight size={13} aria-hidden="true" /></Link>
          </nav>
          <button className="button button-outline" onClick={() => openSetup()}>
            Camera setup <ArrowUpRight size={16} />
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
              <img src="/frontier-deadlift.webp" srcSet="/frontier-deadlift-480.webp 480w, /frontier-deadlift-768.webp 768w, /frontier-deadlift-1152.webp 1152w, /frontier-deadlift.webp 1500w" sizes="(max-width: 780px) 114vw, 74vw" alt="Western illustration of a lifter gripping a barbell at sundown" width="1500" height="1000" fetchPriority="high" />
            </figure>
            <div className="hero-copy hero-details">
              <p className="intro"><span className="hero-intro-full">Choose an exercise, complete a safety check and record one movement. See your joint angles and replay right away.</span><span className="hero-intro-compact">Record your movement.<br />See your joint angles in replay.</span></p>
              <div className="hero-actions">
                <Link className="button button-accent" to="/assessment?start=1" viewTransition onPointerEnter={warmAssessment} onFocus={warmAssessment}>
                  Start assessment <ArrowRight size={18} aria-hidden="true" />
                </Link>
                <button className="button button-outline" onClick={() => openSetup()}>
                  View setup guide
                </button>
              </div>
              <p className="hero-tagline">Your video stays on your device.</p>
            </div>
          </div>
        </section>

        <section className="shell movements" id="movements">
          <p className="eyebrow section-label"><Crosshair size={16} /> Movement library</p>
          <h2 ref={movementHeading} tabIndex={-1}>Exercise guides</h2>
          <p>Choose an exercise for camera placement and a safety check.</p>
          <p hidden={catalogStatus === 'live'} className="catalog-status" role="status">
            {catalogStatus === 'loading' && 'Loading the movement catalog…'}
            {catalogStatus === 'live' && `${catalog.length} ${catalog.length === 1 ? 'movement' : 'movements'} from the live catalog`}
            {catalogStatus === 'offline' && 'Live catalog unavailable. Showing built-in setup guides.'}
          </p>
          <div className="movement-grid">
            {catalog.map((item, index) => (
              <button key={item.name} className="movement-card" onClick={() => openSetup(item)}>
                <span className="movement-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                <img className="movement-art" src={item.art} alt="" width={360} height={584} loading="lazy" decoding="async" />
                <span className="movement-caption">
                  <strong>{item.name}</strong>
                  <span className="view-label">{item.id === 'lunge' || item.id === 'jump' ? 'Front view' : 'Side view'}</span>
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
              <h2>How your<br />session works</h2>
            </div>
            <ol>
              <li><strong>Screen first</strong><span>Review your symptoms, history and restrictions before testing.</span></li>
              <li><strong>Capture and inspect</strong><span>Follow the camera guide, then record one movement.</span><button className="guide-action" onClick={() => openSetup()}>Open setup guide <ArrowRight size={16} aria-hidden="true" /></button></li>
              <li><strong>Review your results</strong><span>Watch your replay, hear Mandy’s feedback and save your report.</span></li>
            </ol>
          </div>
        </section>
      </main>

      {showDock && !menuOpen && <nav className="training-dock" aria-label="Training shortcuts">
        <a href="#site-content">Home</a>
        <Link to="/assessment?start=1" viewTransition>Start assessment</Link>
        <button type="button" onClick={() => openSetup()}>Setup</button>
      </nav>}
      <footer className="shell site-footer">
        <a className="brand" href="#site-content" aria-label="Red Dead Lift home">
          <span className="brand-mark"><Dumbbell size={20} /></span> Red Dead <span>Lift</span>
        </a>
        <p>Your video stays on your device.</p>
      </footer>

      <dialog ref={dialog} aria-labelledby="setup-title" onClose={() => {
        if (guideTrigger.current?.isConnected) guideTrigger.current.focus({ preventScroll: true });
        else movementHeading.current?.focus({ preventScroll: true });
      }}>
        <form method="dialog" className="dialog-close">
          <button className="icon-button" aria-label="Close setup"><X size={21} /></button>
        </form>
        <div className="setup-heading">
          {movement && <img src={movement.id === 'deadlift' ? hingeArt : movement.art} alt="" width="360" height="584" />}
          <div>
            <p className="eyebrow section-label"><ScanLine size={16} /> Field manual</p>
            <h2 id="setup-title">{movement ? `${movement.name} setup` : 'Choose your exercise'}</h2>
            <p>{movement ? 'Prepare your space before recording.' : 'Select a movement for its recommended camera angle and framing instructions.'}</p>
          </div>
        </div>
        <div className="setup-select">
          <label htmlFor="guide-movement">Exercise</label>
          <select id="guide-movement" value={movement?.id ?? ''} onChange={event => {
            setMovement(catalog.find(item => item.id === event.target.value) ?? null)
            setReady(false)
          }}>
            <option value="">Select an exercise</option>
            {catalog.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </div>
        {movement && <>
          <div className="setup-instructions">
            <p className="setup-angle">{movement.id === 'lunge' || movement.id === 'jump' ? 'Front view' : 'Side view'} · Recommended angle</p>
            <p>{movement.setup}</p>
            <p>Video stays on this device. For replay measurements, the app sends hip, knee and ankle coordinates to the server.</p>
            <ol>
              <li>Place your device on a stable surface around hip height.</li>
              <li>Use even lighting and keep your head, feet and full movement area visible.</li>
              <li>Clear the floor around you. Do not perform the movement until safety screening is complete.</li>
            </ol>
          </div>
          <label className="check-row">
            <input type="checkbox" checked={ready} onChange={(event) => setReady(event.target.checked)} />
            I’ve reviewed the camera angle and framing instructions.
          </label>
        </>}
        <p className="setup-status" role="status">
          {!movement ? 'Select an exercise to reveal its setup guide.' : ready ? <><Check size={18} /> Ready for safety screening.</> : 'Review the instructions before continuing.'}
        </p>
        <button type="button" className="button button-accent" disabled={!movement || !ready} onClick={() => {
          if (!movement || !ready) return
          dialog.current?.close()
          void navigate(`/assessment?movement=${movement.id}`, { viewTransition: true })
        }}>
          Continue to safety screening <ArrowRight size={16} aria-hidden="true" />
        </button>
      </dialog>
    </div>
  )
}

class RouteErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (this.state.failed) return <main className="route-fallback"><h2>Unable to open this screen.</h2><p>Reload to try again, or return to the movement library.</p><button className="button button-accent" onClick={() => window.location.reload()}>Reload</button><a href="/">Return home</a></main>
    return this.props.children
  }
}

function RouteEffects() {
  const { pathname, hash, search } = useLocation()
  const previousPath = useRef(pathname)

  useLayoutEffect(() => {
    const changed = previousPath.current !== pathname
    previousPath.current = pathname
    if (!hash) window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    if (!changed) return

    const main = document.querySelector<HTMLElement>('#site-content, #assessment-content')
    main?.focus({ preventScroll: true })

    // Native view transitions animate both route snapshots. Older browsers
    // get a single compositor-friendly entrance, without keeping a second
    // assessment mounted or starting a second camera.
    const supportsNativeTransition = typeof (document as Document & { startViewTransition?: unknown }).startViewTransition === 'function'
    if (supportsNativeTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const page = document.querySelector<HTMLElement>('.frontier-home, .p3-root')
    if (!page || typeof page.animate !== 'function') return
    const root = document.documentElement
    root.classList.add('frontier-pull-active')
    const animation = page.animate(
      [{ transform: pathname === '/assessment' ? 'translateX(100%)' : 'translateX(-100%)' }, { transform: 'translateX(0)' }],
      { duration: 520, easing: 'cubic-bezier(.22,.82,.22,1)' },
    )
    const clear = () => root.classList.remove('frontier-pull-active')
    animation.onfinish = clear
    animation.oncancel = clear
    return () => { animation.cancel(); clear() }
  }, [pathname, search, hash])
  return null
}

function SiteLayout() {
  const { pathname, search } = useLocation()
  return (
    <>
      <RouteErrorBoundary key={`${pathname}${search}`}>
        {pathname === '/assessment' ? <SessionBoundary><Outlet /></SessionBoundary> : <Outlet />}
      </RouteErrorBoundary>
      <RouteEffects />
    </>
  )
}

const router = createBrowserRouter([{
  element: <SiteLayout />,
  hydrateFallbackElement: <main className="route-fallback"><p role="status">Opening the field guide…</p></main>,
  errorElement: <main className="route-fallback"><h2>Unable to open this screen.</h2><p>Reload to retry the request.</p><a className="button button-accent" href="/">Return home</a></main>,
  children: [
    {
      path: '/assessment',
      lazy: async () => {
        const [{ RedDeadLiftApp }, { AccountRoute }] = await Promise.all([loadAssessment(), import('./AccountRoute')])
        return { Component: function AssessmentRoute() {
          const navigate = useNavigate()
          const { search } = useLocation()
          if (new URLSearchParams(search).get('account') === '1') {
            return <AccountRoute />
          }
          return <RedDeadLiftApp key={search} onGoHome={() => { void navigate('/', { viewTransition: true }) }} />
        } }
      },
    },
    { path: '*', element: <App /> },
  ],
}])

export default function Site() {
  return <RouterProvider router={router} />
}
