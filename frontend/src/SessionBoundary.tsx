import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { invalidateSession, invalidationEvent, type Invalidation } from './services/sessionInvalidation'
import './session-boundary.css'

const messages: Record<Invalidation, string> = {
  stop: 'You ended this session on this device.',
  consent: 'Consent changed. Review your choices before continuing.',
  symptoms: 'Symptoms changed. Stop exercising and review your symptoms.',
  revision: 'Your safety information changed. Previous guidance has expired.',
  expiry: 'Your sign-in expired. Sign in again before using account guidance.',
  restore: 'This page was restored. Previous guidance has expired.',
}

export function SessionBoundary({ children }: { children: ReactNode }) {
  const [reason, setReason] = useState<Invalidation | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (reason) {
      heading.current?.focus()
      return
    }
    const end = (event: Event) => {
      const value = (event as CustomEvent<unknown>).detail
      if (typeof value !== 'string' || !Object.hasOwn(messages, value)) return
      window.dispatchEvent(new Event('safemove:voice-stop'))
      // Unmount the capture, chat and practice owners before a late promise
      // can deliver text or start playback. Their cleanup aborts in-flight work.
      flushSync(() => setReason(value as Invalidation))
    }
    const hide = (event: PageTransitionEvent) => {
      if (event.persisted) invalidateSession('restore')
      else window.dispatchEvent(new Event('safemove:voice-stop'))
    }
    window.addEventListener(invalidationEvent, end)
    window.addEventListener('pagehide', hide)
    return () => {
      window.removeEventListener(invalidationEvent, end)
      window.removeEventListener('pagehide', hide)
    }
  }, [reason])

  if (reason) return (
    <main id="assessment-content" className="session-ended">
      <h1 ref={heading} tabIndex={-1}>Session ended</h1>
      <p role="alert">{messages[reason]} Follow any safety restrictions you received.</p>
      <p>Previous coaching and practice options have been cleared. Saved account records are unchanged.</p>
      <a href="/assessment">Return to assessment overview</a>
      <a href="/">Home</a>
    </main>
  )

  return <>
    {children}
    <div className="session-end">
      <button type="button" onClick={() => invalidateSession('stop')}>End session in this tab</button>
      <span>Discards unsaved capture and guidance. You stay signed in.</span>
    </div>
  </>
}
