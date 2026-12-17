import { useEffect, useState, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { CallSession, type CallState } from './CallSession'

/** Starts a call when the screen mounts and tears it down when it unmounts. */
export function useCallSession(): { session: CallSession; state: CallState } {
  const [session] = useState(() => new CallSession())

  useEffect(() => {
    void session.start()
    // Back from the background: reconnect signaling right away.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') session.resume()
    })
    return () => {
      subscription.remove()
      session.destroy()
    }
  }, [session])

  const state = useSyncExternalStore(session.subscribe, session.getState)
  return { session, state }
}
