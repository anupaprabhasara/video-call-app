import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

const STORAGE_KEY = 'vc_pip_corner'
const CORNERS: Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
/** Movement below this is a tap, not a drag. */
const DRAG_THRESHOLD_PX = 6
/** While dragging, the box always stays at least this far inside the screen. */
const EDGE_PX = 8

interface Drag {
  pointerId: number
  startX: number
  startY: number
  /** Offset the box already had when grabbed (e.g. caught mid-snap). */
  baseX: number
  baseY: number
  /** Allowed offsets, so the box can never leave the screen. */
  minX: number
  maxX: number
  minY: number
  maxY: number
  moved: boolean
}

export function savedCorner(): Corner {
  try {
    const value = localStorage.getItem(STORAGE_KEY) as Corner | null
    return value && CORNERS.includes(value) ? value : 'bottom-right'
  } catch {
    return 'bottom-right'
  }
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

/**
 * Floating box (our self-view) that can be dragged around and snaps to the
 * nearest corner when released, like the iOS picture-in-picture window.
 * Arrow keys move it between corners. The chosen corner is remembered.
 *
 * Its resting place is always a corner set by CSS; dragging only adds a
 * temporary transform, which is clamped to the screen and removed whenever
 * the drag ends for any reason (release, cancel, lost capture, app switch,
 * rotation), so the box cannot get stranded off-screen.
 */
export function CornerDraggable({
  label,
  children,
  onCornerChange,
}: {
  label: string
  children: ReactNode
  /** The corner it rests in, so captions underneath can make room for it. */
  onCornerChange?: (corner: Corner) => void
}) {
  const [corner, setCorner] = useState(savedCorner)
  useEffect(() => onCornerChange?.(corner), [corner, onCornerChange])
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  /** A drag just ended: swallow the click that follows so it is not a tap. */
  const justDragged = useRef(false)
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
    const dx = from.left - to.left
    const dy = from.top - to.top
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
      el.style.transition = ''
      return
    }
    el.style.transform = `translate(${dx}px, ${dy}px)`
    void el.offsetWidth // apply the start position before animating
    el.style.transition = 'transform 0.4s cubic-bezier(0.32, 0.72, 0, 1)'
    el.style.transform = ''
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
      animateFrom(el.getBoundingClientRect()) // released in its own quarter: slide back
    } else {
      snapFrom.current = el.getBoundingClientRect()
      setCorner(next)
    }
  }

  /** Ends the current drag (if any) and snaps to the corner of the screen quarter it is in. */
  function finishDrag() {
    const current = drag.current
    const el = ref.current
    drag.current = null
    if (!current || !el) return
    if (current.moved) {
      justDragged.current = true
      setTimeout(() => (justDragged.current = false), 0)
    }
    const box = el.getBoundingClientRect()
    const right = box.left + box.width / 2 > window.innerWidth / 2
    const bottom = box.top + box.height / 2 > window.innerHeight / 2
    moveTo(`${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}`)
  }

  // A drag can end without a pointerup reaching us: the app is switched, the
  // window loses focus, the phone rotates, or the OS takes over the touch.
  // Always land in a corner then.
  useEffect(() => {
    const end = () => finishDrag()
    window.addEventListener('blur', end)
    window.addEventListener('resize', end)
    document.addEventListener('visibilitychange', end)
    return () => {
      window.removeEventListener('blur', end)
      window.removeEventListener('resize', end)
      document.removeEventListener('visibilitychange', end)
    }
  })

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const el = ref.current
    // Only the first finger / the main mouse button drives the drag.
    if (!el || drag.current || !event.isPrimary || event.button !== 0) return
    el.setPointerCapture(event.pointerId)

    // Freeze the box where it is right now, even if it is still sliding.
    const { m41: baseX, m42: baseY } = new DOMMatrixReadOnly(getComputedStyle(el).transform)
    el.style.transition = 'none'
    el.style.transform = `translate(${baseX}px, ${baseY}px)`
    const box = el.getBoundingClientRect()

    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX,
      baseY,
      minX: baseX + EDGE_PX - box.left,
      maxX: baseX + window.innerWidth - EDGE_PX - box.right,
      minY: baseY + EDGE_PX - box.top,
      maxY: baseY + window.innerHeight - EDGE_PX - box.bottom,
      moved: false,
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    const el = ref.current
    if (!current || !el || event.pointerId !== current.pointerId) return
    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
    current.moved = true
    const x = clamp(current.baseX + dx, current.minX, current.maxX)
    const y = clamp(current.baseY + dy, current.minY, current.maxY)
    el.style.transform = `translate(${x}px, ${y}px)`
  }

  function onPointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId === drag.current?.pointerId) finishDrag()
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
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={onPointerEnd}
      onKeyDown={onKeyDown}
      onTransitionEnd={(event) => {
        // Hand transitions back to the stylesheet once the snap has finished.
        if (event.target === event.currentTarget && event.propertyName === 'transform') {
          event.currentTarget.style.transition = ''
        }
      }}
      onClickCapture={(event) => {
        // The click at the end of a drag must not toggle the call controls.
        if (justDragged.current) event.stopPropagation()
      }}
    >
      {children}
    </div>
  )
}
