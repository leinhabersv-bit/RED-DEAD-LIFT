import { useEffect } from 'react'
import { ArrowLeft, Dumbbell } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { AccountAssessment } from './features/assessment/AccountAssessment'
import { registerVoiceListener } from './features/voice/voicePlayer'
import { getConfiguredAuthService } from './services/auth'

// This entry has no assessment draft. A new intake loads the saved profile
// from the server and must obtain its own camera consent and safety decision.
export function AccountRoute() {
  const navigate = useNavigate()
  const auth = getConfiguredAuthService()
  const start = () => { void navigate('/assessment?start=1') }

  useEffect(() => {
    const stop = registerVoiceListener()
    let owner: string | undefined
    const unsubscribe = auth.onAuthStateChange(state => {
      const next = state.status === 'authenticated' ? state.userId : undefined
      if (owner && owner !== next) window.dispatchEvent(new Event('safemove:voice-stop'))
      owner = next
    })
    return () => { unsubscribe(); stop() }
  }, [auth])

  return (
    <div className="p3-root">
      <a className="skip-link" href="#assessment-content">Skip to account</a>
      <header className="p3-topbar">
        <div className="p3-wrap p3-topbar-inner">
          <Link className="p3-brand" to="/">
            <span className="p3-brand-badge"><Dumbbell size={21} aria-hidden="true" /></span>
            <span className="p3-brand-text">Red Dead <span>Lift</span></span>
          </Link>
          <Link className="p3-home-link" to="/"><ArrowLeft size={16} aria-hidden="true" /> Home</Link>
        </div>
      </header>
      <main id="assessment-content" className="p3-wrap p3-stage-main" tabIndex={-1}>
        <AccountAssessment
          getToken={auth.currentToken}
          onBack={() => { void navigate('/assessment') }}
          onContinue={start}
          onSafetyDecision={start}
          onProfileSaved={() => {}}
        />
      </main>
    </div>
  )
}
