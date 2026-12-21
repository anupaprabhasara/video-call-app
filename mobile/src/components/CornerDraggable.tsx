// Floating box (our self-view) that can be dragged around and springs to the
// nearest corner when released, like the iOS picture-in-picture window.
// The position is always clamped to the safe area, so it can never be lost
// off screen, and it re-snaps when the screen rotates or the bounds change.
import * as Haptics from 'expo-haptics'
import * as SecureStore from 'expo-secure-store'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Animated, PanResponder, StyleSheet } from 'react-native'

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

const STORAGE_KEY = 'vc_pip_corner'
const CORNERS: Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
/** Movement below this is a tap, not a drag. */
const DRAG_THRESHOLD = 4
/** How far ahead a flick carries the box when picking its corner (ms of travel). */
const FLICK_MS = 180

const CORNER_LABEL: Record<Corner, string> = {
  'top-left': 'Move to top left',
  'top-right': 'Move to top right',
  'bottom-left': 'Move to bottom left',
  'bottom-right': 'Move to bottom right',
}

export interface Bounds {
  /** The area the box lives in (the screen). */
  width: number
  height: number
  /** Distance the box keeps from each edge when resting in a corner. */
  top: number
  bottom: number
  left: number
  right: number
}

export function savedCorner(): Corner {
  try {
    const value = SecureStore.getItem(STORAGE_KEY) as Corner | null
    return value && CORNERS.includes(value) ? value : 'bottom-right'
  } catch {
    return 'bottom-right'
  }
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max))

export function CornerDraggable({
  bounds,
  width,
  height,
  label,
  onCornerChange,
  children,
}: {
  bounds: Bounds
  width: number
  height: number
  label: string
  /** The corner it rests in, so captions underneath can make room for it. */
  onCornerChange?: (corner: Corner) => void
  children: ReactNode
}) {
  const [corner, setCorner] = useState(savedCorner)
  useEffect(() => onCornerChange?.(corner), [corner, onCornerChange])
  const limits = useMemo(
    () => ({
      minX: bounds.left,
      maxX: bounds.width - width - bounds.right,
      minY: bounds.top,
      maxY: bounds.height - height - bounds.bottom,
    }),
    [bounds, width, height],
  )

  const target = (c: Corner) => ({
    x: c.endsWith('left') ? limits.minX : Math.max(limits.minX, limits.maxX),
    y: c.startsWith('top') ? limits.minY : Math.max(limits.minY, limits.maxY),
  })

  const [position] = useState(() => new Animated.ValueXY(target(corner)))
  const dragging = useRef(false)
  // The latest values for the gesture handlers, which are created once.
  const latest = useRef({ limits, corner, target })
  useLayoutEffect(() => {
    latest.current = { limits, corner, target }
  })

  function snapTo(next: Corner) {
    Animated.spring(position, {
      toValue: latest.current.target(next),
      useNativeDriver: false,
      damping: 22,
      stiffness: 220,
      mass: 0.9,
    }).start()
    if (next !== latest.current.corner) {
      setCorner(next)
      try {
        SecureStore.setItem(STORAGE_KEY, next)
      } catch {
        // Not remembered: fine.
      }
    }
  }

  // Rotation, a resize or the controls moving: go back to the corner.
  useEffect(() => {
    if (!dragging.current) snapTo(corner)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limits])

  // Created once. The handlers read the refs only while a finger moves, never during render.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => {
    let startX = 0
    let startY = 0

    const finish = (dx: number, dy: number, vx: number, vy: number) => {
      if (!dragging.current) return
      dragging.current = false
      const { limits: l } = latest.current
      // Where a flick would carry it, then the corner of that screen quarter.
      const x = clamp(startX + dx + vx * FLICK_MS, l.minX, l.maxX)
      const y = clamp(startY + dy + vy * FLICK_MS, l.minY, l.maxY)
      const right = x > (l.minX + l.maxX) / 2
      const bottom = y > (l.minY + l.maxY) / 2
      const next: Corner = `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}`
      if (next !== latest.current.corner) void Haptics.selectionAsync().catch(() => {})
      snapTo(next)
    }

    return PanResponder.create({
      // Claim every touch, so a tap on the self-view does not reach the video behind it.
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        // Caught mid-snap: carry on from where it is now.
        position.stopAnimation((value) => {
          startX = value.x
          startY = value.y
        })
        dragging.current = false
      },
      onPanResponderMove: (_, g) => {
        if (!dragging.current && Math.hypot(g.dx, g.dy) < DRAG_THRESHOLD) return
        dragging.current = true
        const { limits: l } = latest.current
        position.setValue({
          x: clamp(startX + g.dx, l.minX, l.maxX),
          y: clamp(startY + g.dy, l.minY, l.maxY),
        })
      },
      onPanResponderRelease: (_, g) => finish(g.dx, g.dy, g.vx, g.vy),
      // Interrupted (a system gesture, an alert): land in a corner anyway.
      onPanResponderTerminate: (_, g) => finish(g.dx, g.dy, 0, 0),
      onPanResponderTerminationRequest: () => false,
    })
  })

  return (
    <Animated.View
      {...responder.panHandlers}
      accessible
      accessibilityLabel={label}
      accessibilityHint="Drag to move it to another corner."
      accessibilityActions={CORNERS.filter((c) => c !== corner).map((c) => ({
        name: c,
        label: CORNER_LABEL[c],
      }))}
      onAccessibilityAction={(event) => snapTo(event.nativeEvent.actionName as Corner)}
      style={[
        styles.box,
        // left/top rather than a transform: Android draws camera video on a
        // SurfaceView, which follows layout position but not view transforms.
        { width, height, ...position.getLayout() },
      ]}
    >
      {children}
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  box: {
    position: 'absolute',
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#1c1c1e',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.25)',
    elevation: 8,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
  },
})
