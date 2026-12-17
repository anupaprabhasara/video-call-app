import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

const STORAGE_KEY = 'vc_pip_corner'
const CORNERS: Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
/** Movement below this is a tap, not a drag. */
const DRAG_THRESHOLD_PX = 6

function savedCorner(): Corner {
  try {
    const value = localStorage.getItem(STORAGE_KEY) as Corner | null
    return value && CORNERS.includes(value) ? value : 'bottom-right'
  } catch {
    return 'bottom-right'
  }
}

/**
 * Floating box (our self-view) that can be dragged anywhere and snaps to the
 * nearest corner when released, like the iOS picture-in-picture window.
 * Arrow keys move it between corners. The chosen corner is remembered.
 */
export function CornerDraggable({ label, children }: { label: string; children: ReactNode }) {
  const [corner, setCorner] = useState(savedCorner)
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  /** Where the box was on screen just before it changed corner, to animate from there. */
  const snapFrom = useRef<DOMRect | null>(null)

  /** Slides the box from `from` to wherever its corner places it now. */
  function animateFrom(from: DOMRect) {
    const el = ref.current
    if (!el) return
    el.style.transition = 'none'
    el.style.transform = ''
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.style.transition = ''
      return
    }
    const to = el.getBoundingClientRect()
    el.style.transform = `translate(${from.left - to.left}px, ${from.top - to.top}px)`
    void el.offsetWidth // apply the start position before animating
    el.style.transition = 'transform 0.45s cubic-bezier(0.34, 1.3, 0.64, 1)'
    el.style.transform = ''
    el.addEventListener('transitionend', () => (el.style.transition = ''), { once: true })
  }

  useLayoutEffect(() => {
    if (snapFrom.current) animateFrom(snapFrom.current)
    snapFrom.current = null
  }, [corner])

  function moveTo(next: Corner) {
    const el = ref.current
    if (!el) return
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Not remembered, still moved.
    }
    if (next === corner) {
      animateFrom(el.getBoundingClientRect()) // released in its own quadrant: slide back
    } else {
      snapFrom.current = el.getBoundingClientRect()
      setCorner(next)
    }
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, moved: false }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    const el = ref.current
    if (!start || !el) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
    start.moved = true
    el.style.transition = 'none'
    el.style.transform = `translate(${dx}px, ${dy}px)`
  }

  function onPointerUp() {
    const start = drag.current
    const el = ref.current
    if (!start?.moved || !el) {
      drag.current = null
      return
    }
    // Snap to the corner of the screen quarter the box's center is in.
    const box = el.getBoundingClientRect()
    const right = box.left + box.width / 2 > window.innerWidth / 2
    const bottom = box.top + box.height / 2 > window.innerHeight / 2
    moveTo(`${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}`)
    // Keep `moved` until the click that follows, so it does not count as a tap.
    setTimeout(() => (drag.current = null))
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const [vertical, horizontal] = corner.split('-')
    const next = {
      ArrowUp: `top-${horizontal}`,
      ArrowDown: `bottom-${horizontal}`,
      ArrowLeft: `${vertical}-left`,
      ArrowRight: `${vertical}-right`,
    }[event.key] as Corner | undefined
    if (!next) return
    event.preventDefault()
    if (next !== corner) moveTo(next)
  }

  return (
    // A drag handle for pointer users, an arrow-key target for keyboard users.
    <div
      ref={ref}
      className={`pip pip-${corner}`}
      tabIndex={0}
      role="group"
      aria-label={`${label}. Use the arrow keys to move it to another corner.`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onClickCapture={(event) => {
        // The click at the end of a drag must not toggle the call controls.
        if (drag.current?.moved) event.stopPropagation()
      }}
    >
      {children}
    </div>
  )
}
