import { useEffect } from 'react'

/**
 * Keeps the screen on while `active` (phones would otherwise dim and lock
 * mid-call). The browser drops the lock when the page is hidden, so it is
 * requested again whenever the page becomes visible. Unsupported browsers:
 * nothing happens.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let cancelled = false

    const acquire = () => {
      if (document.visibilityState !== 'visible') return
      navigator.wakeLock.request('screen').then(
        (sentinel) => {
          if (cancelled) void sentinel.release()
          else lock = sentinel
        },
        () => {}, // e.g. Low Power Mode: not worth bothering the user about
      )
    }

    acquire()
    document.addEventListener('visibilitychange', acquire)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', acquire)
      void lock?.release()
    }
  }, [active])
}
