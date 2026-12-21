import { type CSSProperties, type ReactNode, type SyntheticEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { api } from '../api.ts'
import type { CallState, Person } from '../call/CallSession.ts'
import { layoutCall, type Rect } from '../call/callLayout.ts'
import { describeProblem } from '../call/media.ts'
import { useCallSession } from '../call/useCallSession.ts'
import { useWakeLock } from '../call/useWakeLock.ts'
import { Card, Loading } from '../components/Card.tsx'
import { CornerDraggable } from '../components/CornerDraggable.tsx'
import {
  CameraIcon,
  FlipCameraIcon,
  HangUpIcon,
  InviteIcon,
  MicIcon,
  PeopleIcon,
} from '../components/Icons.tsx'
import { InvitePanel } from '../components/InvitePanel.tsx'
import { Sheet } from '../components/Sheet.tsx'
import { RemoteAudio, type TileStatus, VideoTile } from '../components/VideoTile.tsx'
import { useViewport } from '../hooks/useViewport.ts'
import { avatarHue, initials } from '../names.ts'
import type { MediaState } from '../protocol.ts'
import { useLoad } from '../useLoad.ts'

/** Controls fade out after this long during a call, like the iOS call screen. */
const CONTROLS_HIDE_MS = 4_000
const DOUBLE_TAP_MS = 300

/** Checks the session first, so people who are not in a call never get a camera prompt. */
export function CallPage() {
  const [attempt, setAttempt] = useState(0)
  return <CallGate key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function CallGate({ onRetry }: { onRetry: () => void }) {
  const session = useLoad(api.session)
  if (session.status === 'loading') return <Loading />
  if (session.status === 'error') {
    // Keep the session: the server may just be waking up or the network is down.
    return (
      <Card title="Can’t reach the server">
        <p>Check your connection. Your place in the call is kept for a short while.</p>
        <button type="button" className="button primary" onClick={onRetry}>
          Try again
        </button>
      </Card>
    )
  }
  const membership = session.data.membership
  if (!session.data.role || !membership) return <Navigate to="/" replace />
  return <Call media={membership.media} />
}

type SheetName = 'people' | 'invite' | 'end' | null

function Call({ media }: { media: MediaState }) {
  const { session, state } = useCallSession(media)
  const navigate = useNavigate()
  const viewport = useViewport()
  const [sheet, setSheet] = useState<SheetName>(null)
  const [leaving, setLeaving] = useState(false)
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  /** Tiles switched between fill and fit by a double tap. */
  const [fitToggled, setFitToggled] = useState<ReadonlySet<string>>(new Set())
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [controlsFocused, setControlsFocused] = useState(false)
  useWakeLock(!state.ended)

  useEffect(() => {
    if (!state.ended) return
    const params = new URLSearchParams({ reason: state.ended, role: state.role ?? '' })
    void navigate(`/ended?${params}`, { replace: true })
  }, [state.ended, state.role, navigate])

  const isHost = state.role === 'host'
  const self = state.people.find((p) => p.self) ?? null
  const others = state.people.filter((p) => !p.self)
  /** People with a tile: here or reconnecting. People still joining only appear in People. */
  const onStage = state.people.filter((p) => p.state !== 'joining')
  const joining = others.filter((p) => p.state === 'joining')
  const host = state.people.find((p) => p.role === 'host') ?? null
  const limits = state.limits

  // A pin lasts while that person is here and there are 3 or more people.
  const pin = pinnedId && onStage.length >= 3 && onStage.some((p) => p.id === pinnedId) ? pinnedId : null
  useEffect(() => {
    if (pinnedId && !onStage.some((p) => p.id === pinnedId)) setPinnedId(null)
  }, [pinnedId, onStage])

  // ---------------------------------------------------------------------
  // Controls: hidden during a call until a tap, mouse move or key press
  // ---------------------------------------------------------------------
  const autoHide =
    state.phase === 'live' && others.some((p) => p.link === 'connected') && sheet === null && !controlsFocused
  const [controlsShown, setControlsShown] = useState(true)
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const showControls = useCallback(() => {
    setControlsShown(true)
    clearTimeout(hideTimer.current)
    if (autoHide) hideTimer.current = setTimeout(() => setControlsShown(false), CONTROLS_HIDE_MS)
  }, [autoHide])
  useEffect(() => {
    showControls()
    window.addEventListener('keydown', showControls)
    return () => {
      clearTimeout(hideTimer.current)
      window.removeEventListener('keydown', showControls)
    }
  }, [showControls])
  const shown = controlsShown || !autoHide

  // Tap: show or hide the controls. Double tap a tile: fill or fit its video.
  const lastTap = useRef(0)
  function onStageTap(event: SyntheticEvent) {
    const target = event.target as Element
    if (target.closest('button, a, input, .pip')) return
    if (event.timeStamp - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = 0
      const id = target.closest<HTMLElement>('[data-tile-id]')?.dataset.tileId
      if (id) {
        setFitToggled((set) => {
          const next = new Set(set)
          if (!next.delete(id)) next.add(id)
          return next
        })
      }
      return
    }
    lastTap.current = event.timeStamp
    if (shown && autoHide) {
      clearTimeout(hideTimer.current)
      setControlsShown(false)
    } else {
      showControls()
    }
  }

  // ---------------------------------------------------------------------
  // Layout
  // ---------------------------------------------------------------------
  const { width, height, insets } = viewport
  const short = height <= 500
  const headerHeight = (short ? 44 : 56) + Math.max(insets.top, short ? 8 : 12)
  const controlsHeight = (short ? 58 : 80) + Math.max(insets.bottom, short ? 10 : 20)
  const gap = short ? 6 : 8
  const side = Math.max(insets.left, insets.right, short ? 8 : 12)
  const screen: Rect = { x: 0, y: 0, width, height }
  const area: Rect = {
    x: side,
    y: headerHeight,
    width: Math.max(0, width - side * 2),
    height: Math.max(0, height - headerHeight - controlsHeight - gap),
  }
  const selfId = self?.id ?? 'self'
  const ids = state.selfId ? onStage.map((p) => p.id) : [selfId]
  const layout = layoutCall({ ids, selfId, pinnedId: pin, screen, area, gap })

  const statusOf = (p: Person): TileStatus =>
    p.state === 'reconnecting' || p.link === 'reconnecting'
      ? 'reconnecting'
      : p.link === 'connecting'
        ? 'connecting'
        : p.videoStalled
          ? 'paused'
          : 'live'

  const selfTile = (rect: Rect | null, size: 'full' | 'grid' | 'thumb' | 'pip') => (
    <VideoTile
      key={selfId}
      id={selfId}
      stream={state.localStream}
      label="You"
      fullName={self?.label ?? 'You'}
      name={self?.name}
      host={isHost}
      self
      mirrored={state.facing === 'user'}
      micOff={!state.local.audio}
      cameraOff={!state.local.video}
      speaking={state.speaking.has(selfId)}
      fit={fitToggled.has(selfId) ? 'contain' : 'cover'}
      size={size}
      pinned={pin === selfId}
      onTogglePin={layout.mode === 'grid' || layout.mode === 'pinned' ? () => setPinnedId(pin === selfId ? null : selfId) : undefined}
      className={size === 'pip' ? 'tile-pip' : 'tile-placed'}
      style={rect ? rectStyle(rect) : undefined}
    />
  )

  async function leave() {
    if (leaving) return
    if (isHost && others.length > 0 && sheet !== 'end') {
      setSheet('end')
      return
    }
    setSheet(null)
    setLeaving(true)
    await session.leave()
  }

  const occupied = state.people.length

  return (
    <main
      className={`call mode-${layout.mode} ${shown ? '' : 'controls-hidden'}`}
      onPointerMove={(e) => e.pointerType === 'mouse' && showControls()}
      style={{ '--controls-height': `${controlsHeight}px`, '--header-height': `${headerHeight}px` } as CSSProperties}
    >
      <div className="stage" onClick={onStageTap}>
        <div className="tiles">
          {onStage.length === 0 || !state.selfId
            ? selfTile(screen, 'full')
            : onStage.map((p) => {
                const rect = layout.tiles[p.id]
                if (p.self) {
                  if (!rect) return null // pair mode: the floating self-view below
                  return selfTile(rect, layout.mode === 'solo' ? 'full' : layout.thumbnails.includes(p.id) ? 'thumb' : 'grid')
                }
                if (!rect) return null
                const size =
                  layout.mode === 'pair' ? 'full' : layout.thumbnails.includes(p.id) ? 'thumb' : 'grid'
                const stage = layout.mode === 'pair' || (layout.mode === 'pinned' && p.id === pin)
                const fit = stage !== fitToggled.has(p.id) ? 'contain' : 'cover'
                return (
                  <VideoTile
                    key={p.id}
                    id={p.id}
                    stream={p.videoStream}
                    label={p.label}
                    fullName={p.label}
                    name={p.name}
                    host={p.role === 'host'}
                    micOff={!p.media.audio}
                    cameraOff={!p.media.video}
                    status={statusOf(p)}
                    speaking={state.speaking.has(p.id)}
                    fit={fit}
                    size={size}
                    pinned={pin === p.id}
                    onTogglePin={layout.mode === 'pair' ? undefined : () => setPinnedId(pin === p.id ? null : p.id)}
                    className="tile-placed"
                    style={rectStyle(rect)}
                  />
                )
              })}
        </div>

        {layout.mode === 'pair' && state.selfId && (
          <CornerDraggable label="Your video">{selfTile(null, 'pip')}</CornerDraggable>
        )}

        {layout.mode === 'solo' && state.phase === 'live' && (
          <div className="waiting">
            <div className="waiting-card">
              <p className="waiting-title">Waiting for others</p>
              {isHost ? (
                <>
                  <p className="hint">Share the link in a group chat. Up to {limits?.maxParticipants ?? 6} people can join.</p>
                  <button type="button" className="button primary" onClick={() => setSheet('invite')}>
                    <InviteIcon /> Invite People
                  </button>
                </>
              ) : (
                <p className="hint">Others will appear here when they join.</p>
              )}
            </div>
          </div>
        )}
      </div>

      <header className="call-header">
        <button
          type="button"
          className="pill"
          onClick={() => setSheet('people')}
          aria-haspopup="dialog"
          aria-label={`People: ${occupied} in this call`}
          disabled={!state.selfId}
        >
          <PeopleIcon />
          <span aria-hidden="true">{occupied || 1}</span>
        </button>
        {isHost && (
          <button type="button" className="pill" onClick={() => setSheet('invite')} aria-haspopup="dialog">
            <InviteIcon /> Invite
          </button>
        )}
      </header>

      <StatusBanners
        state={state}
        joining={joining}
        hostReconnecting={!isHost && host?.state === 'reconnecting'}
        onRetryMedia={() => void session.retryMedia()}
        onDismissMedia={() => session.dismissMediaProblem()}
      >
        <Announcer state={state} />
      </StatusBanners>

      {/* Each other person's sound, exactly once, whatever their tile is doing. */}
      <div hidden>
        {others.map(
          (p) => p.audioStream && <RemoteAudio key={p.id} stream={p.audioStream} onBlocked={() => setAudioBlocked(true)} />,
        )}
      </div>
      {audioBlocked && (
        <button
          type="button"
          className="button unblock"
          onClick={() => {
            for (const audio of document.querySelectorAll<HTMLAudioElement>('audio[data-remote-audio]')) {
              void audio.play().catch(() => {})
            }
            setAudioBlocked(false)
          }}
        >
          Tap to turn on sound
        </button>
      )}

      <nav
        className="controls"
        aria-label="Call controls"
        onFocus={() => setControlsFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setControlsFocused(false)
        }}
      >
        <button
          type="button"
          className={`control ${state.local.audio ? '' : 'off'}`}
          onClick={() => void session.toggleAudio()}
          disabled={state.phase === 'starting'}
          aria-pressed={!state.local.audio}
          aria-label="Mute"
          title={state.local.audio ? 'Mute' : 'Unmute'}
        >
          <MicIcon off={!state.local.audio} />
        </button>
        <button
          type="button"
          className={`control ${state.local.video ? '' : 'off'}`}
          onClick={() => void session.toggleVideo()}
          disabled={state.phase === 'starting'}
          aria-pressed={!state.local.video}
          aria-label="Camera off"
          title={state.local.video ? 'Turn camera off' : 'Turn camera on'}
        >
          <CameraIcon off={!state.local.video} />
        </button>
        {state.canFlip && (
          <button
            type="button"
            className="control"
            onClick={() => void session.flipCamera()}
            disabled={!state.local.video}
            aria-label="Switch camera"
            title="Switch camera"
          >
            <FlipCameraIcon />
          </button>
        )}
        <button
          type="button"
          className="control leave"
          onClick={() => void leave()}
          disabled={leaving}
          aria-label={isHost ? 'End call' : 'Leave call'}
          title={isHost ? 'End call' : 'Leave'}
        >
          <HangUpIcon />
        </button>
      </nav>

      <Sheet open={sheet === 'people'} onClose={() => setSheet(null)} title={`People (${occupied})`}>
        <PeopleList
          people={state.people}
          speaking={state.speaking}
          pin={pin}
          canPin={onStage.length >= 3}
          onPin={(id) => {
            setPinnedId(pin === id ? null : id)
            setSheet(null)
          }}
        />
        {isHost && (
          <button type="button" className="button" onClick={() => setSheet('invite')}>
            <InviteIcon /> Invite People
          </button>
        )}
      </Sheet>

      {isHost && (
        <Sheet open={sheet === 'invite'} onClose={() => setSheet(null)} title="Invite People" anchor="center">
          <InvitePanel occupied={occupied} max={limits?.maxParticipants ?? 6} />
        </Sheet>
      )}

      <Sheet open={sheet === 'end'} onClose={() => setSheet(null)} title="End call for everyone?" anchor="center" role="alertdialog">
        <p className="hint">Everyone in this call will be disconnected. Other calls are not affected.</p>
        <div className="confirm-actions">
          <button type="button" className="button" onClick={() => setSheet(null)} autoFocus>
            Cancel
          </button>
          <button type="button" className="button destructive" onClick={() => void leave()} disabled={leaving}>
            End Call
          </button>
        </div>
      </Sheet>
    </main>
  )
}

function rectStyle(rect: Rect): CSSProperties {
  return { transform: `translate(${rect.x}px, ${rect.y}px)`, width: rect.width, height: rect.height }
}

function PeopleList({
  people,
  speaking,
  pin,
  canPin,
  onPin,
}: {
  people: Person[]
  speaking: ReadonlySet<string>
  pin: string | null
  canPin: boolean
  onPin: (id: string) => void
}) {
  return (
    <ul className="people-list">
      {people.map((p) => {
        const status =
          p.state === 'joining' ? 'Joining…' : p.state === 'reconnecting' || p.link === 'reconnecting' ? 'Reconnecting…' : null
        return (
          <li key={p.id}>
            <span className="avatar small" style={{ '--hue': avatarHue(p.id) } as CSSProperties} aria-hidden="true">
              {initials(p.name)}
            </span>
            <span className="person">
              <span className="person-name">
                {p.label}
                {p.self && <span className="you"> (You)</span>}
                {p.role === 'host' && <span className="host-badge">Host</span>}
              </span>
              {(status || speaking.has(p.id)) && (
                <span className="person-status">{status ?? 'Speaking'}</span>
              )}
            </span>
            <span className="person-media">
              <span className={p.media.audio ? '' : 'off'} role="img" aria-label={p.media.audio ? 'Microphone on' : 'Muted'}>
                <MicIcon off={!p.media.audio} />
              </span>
              <span className={p.media.video ? '' : 'off'} role="img" aria-label={p.media.video ? 'Camera on' : 'Camera off'}>
                <CameraIcon off={!p.media.video} />
              </span>
            </span>
            {canPin && p.state !== 'joining' && (
              <button type="button" className="button small" onClick={() => onPin(p.id)} aria-pressed={pin === p.id}>
                {pin === p.id ? 'Unpin' : 'Pin'}
                <span className="sr-only"> {p.label}</span>
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function StatusBanners({
  state,
  joining,
  hostReconnecting,
  onRetryMedia,
  onDismissMedia,
  children,
}: {
  state: CallState
  joining: Person[]
  hostReconnecting: boolean
  onRetryMedia: () => void
  onDismissMedia: () => void
  children: ReactNode
}) {
  let text: string | null = null
  if (state.phase === 'starting') text = 'Starting your camera…'
  else if (state.phase === 'connecting') text = 'Joining the call…'
  else if (state.phase === 'reconnecting') text = 'Connection lost. Reconnecting…'
  else if (hostReconnecting) text = 'Host is reconnecting…'
  else if (joining.length === 1) text = `${joining[0].label} is joining…`
  else if (joining.length > 1) text = `${joining.length} people are joining…`

  return (
    <div className="banners">
      {text && (
        <div className="banner" role="status">
          <span className="spinner small" aria-hidden="true" />
          {text}
        </div>
      )}
      {state.degraded > 0 && state.phase === 'live' && (
        <div className="banner subtle" role="status">
          {state.degraded === 2
            ? 'Weak connection: your video is paused for some people so they can still hear you.'
            : 'Weak connection: video quality is reduced to keep audio clear.'}
        </div>
      )}
      {state.mediaProblem && (
        <div className="banner problem" role="alert">
          <span>{describeProblem(state.mediaProblem)}</span>
          <span className="banner-actions">
            <button type="button" className="link-button" onClick={onRetryMedia}>
              Try again
            </button>
            <button type="button" className="link-button" onClick={onDismissMedia}>
              Dismiss
            </button>
          </span>
        </div>
      )}
      {children}
    </div>
  )
}

/** Brief "Alex joined" / "Alex left" notices, also read out by screen readers. */
function Announcer({ state }: { state: CallState }) {
  const [visible, setVisible] = useState<{ id: number; text: string } | null>(null)
  useEffect(() => {
    if (!state.announcement) return
    setVisible(state.announcement)
    const timer = setTimeout(() => setVisible(null), 3_000)
    return () => clearTimeout(timer)
  }, [state.announcement])
  return (
    <div className="announcer" role="status" aria-live="polite">
      {visible && (
        <div key={visible.id} className="toast">
          {visible.text}
        </div>
      )}
    </div>
  )
}
