import { useEffect, useState } from 'react'

export interface Viewport {
  width: number
  height: number
  /** Safe-area insets (notch, home indicator), from CSS env(). */
  insets: { top: number; right: number; bottom: number; left: number }
}

function measure(probe: HTMLElement | null): Viewport {
  const style = probe ? getComputedStyle(probe) : null
  const px = (value: string | undefined) => Number.parseFloat(value ?? '0') || 0
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    insets: {
      top: px(style?.paddingTop),
      right: px(style?.paddingRight),
      bottom: px(style?.paddingBottom),
      left: px(style?.paddingLeft),
    },
  }
}

/** Window size and safe areas, updated on resize and rotation. */
export function useViewport(): Viewport {
  const [viewport, setViewport] = useState(() => measure(null))

  useEffect(() => {
    const probe = document.createElement('div')
    probe.style.cssText =
      'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'
    document.body.append(probe)
    const update = () => setViewport(measure(probe))
    update()
    window.addEventListener('resize', update)
    window.visualViewport?.addEventListener('resize', update)
    return () => {
      window.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('resize', update)
      probe.remove()
    }
  }, [])

  return viewport
}
