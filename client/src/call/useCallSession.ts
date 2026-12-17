import { useEffect, useState, useSyncExternalStore } from 'react'
import { CallSession, type CallState } from './CallSession.ts'

/**
 * Starts a call when the component mounts and tears it down on unmount.
 * CallSession can be restarted after destroy(), which is what React's
 * StrictMode does in development (mount, unmount, mount).
 */
export function useCallSession(): { session: CallSession; state: CallState } {
  const [session] = useState(() => new CallSession())

  useEffect(() => {
    void session.start()
    return () => session.destroy()
  }, [session])

  const state = useSyncExternalStore(session.subscribe, session.getState)
  return { session, state }
}
