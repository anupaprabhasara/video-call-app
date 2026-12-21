import { useEffect, useState, useSyncExternalStore } from 'react'
import type { MediaState } from '../protocol.ts'
import { CallSession, type CallState } from './CallSession.ts'

/**
 * Starts a call when the component mounts and tears it down on unmount.
 * Starting waits one tick, so React StrictMode's mount–unmount–mount in
 * development starts the call (and opens the camera) only once.
 */
export function useCallSession(media: MediaState): { session: CallSession; state: CallState } {
  const [session] = useState(() => new CallSession())
  const [initialMedia] = useState(media)

  useEffect(() => {
    const timer = setTimeout(() => void session.start(initialMedia))
    return () => {
      clearTimeout(timer)
      session.destroy()
    }
  }, [session, initialMedia])

  const state = useSyncExternalStore(session.subscribe, session.getState)
  return { session, state }
}
