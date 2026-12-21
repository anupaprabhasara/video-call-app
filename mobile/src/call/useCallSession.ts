import { useEffect, useState, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import type { MediaState } from '../protocol'
import { CallSession, type CallState } from './CallSession'

/** Starts a call when the screen mounts and tears it down when it unmounts. */
export function useCallSession(media: MediaState): { session: CallSession; state: CallState } {
  const [session] = useState(() => new CallSession())
  // The choice made before joining (or kept by the server); read once.
  const [initial] = useState(media)

  useEffect(() => {
    void session.start(initial)
    // Back from the background: reconnect signaling right away.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') session.resume()
    })
    return () => {
      subscription.remove()
      session.destroy()
    }
  }, [session, initial])

  const state = useSyncExternalStore(session.subscribe, session.getState)
  return { session, state }
}
