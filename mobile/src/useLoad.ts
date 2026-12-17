import { useEffect, useState } from 'react'

export type LoadState<T> = { status: 'loading' } | { status: 'done'; data: T } | { status: 'error' }

/**
 * Runs an async loader when the component mounts (and when `load` changes),
 * ignoring results that arrive after unmount. Pass a stable function: a
 * module-level one, or one wrapped in useCallback.
 */
export function useLoad<T>(load: () => Promise<T>): LoadState<T> {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    load().then(
      (data) => !cancelled && setState({ status: 'done', data }),
      () => !cancelled && setState({ status: 'error' }),
    )
    return () => {
      cancelled = true
    }
  }, [load])

  return state
}
