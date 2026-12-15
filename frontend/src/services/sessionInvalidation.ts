// A signal can only revoke local access. Never carry a token, record or permission.
export const invalidationEvent = 'safemove:session-invalidated'
export type Invalidation = 'stop' | 'consent' | 'symptoms' | 'revision' | 'expiry' | 'restore'

let pending = new AbortController()

export function guidanceSignal() {
  return pending.signal
}

export function cancelPendingGuidance() {
  const previous = pending
  pending = new AbortController()
  previous.abort()
}

export function invalidateSession(reason: Invalidation) {
  cancelPendingGuidance()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(invalidationEvent, { detail: reason }))
  }
}
