import { type SyntheticEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { api } from '../api.ts'
import type { CallState } from '../call/CallSession.ts'
import { useCallSession } from '../call/useCallSession.ts'
import { useWakeLock } from '../call/useWakeLock.ts'
import { Loading } from '../components/Card.tsx'
import { CornerDraggable } from '../components/CornerDraggable.tsx'
import { CameraIcon, FlipCameraIcon, HangUpIcon, MicIcon } from '../components/Icons.tsx'
import { InvitePanel } from '../components/InvitePanel.tsx'
import { VideoTile } from '../components/VideoTile.tsx'
import { useLoad } from '../useLoad.ts'

/** Controls fade out after this long during a connected call, like the iOS call screen. */
const CONTROLS_HIDE_MS = 4_000

/** Checks the session first, so people who are not in the call never get a camera prompt. */
export function CallPage() {
  const session = useLoad(api.session)
  if (session.status === 'loading') return <Loading />
  if (session.status === 'error' || !session.data.role) return <Navigate to="/" replace />
  return <Call />
}

function Call() {
  const { session, state } = useCallSession()
  const navigate = useNavigate()
  const [leaving, setLeaving] = useState(false)
  useWakeLock(!state.ended)

  useEffect(() => {
    if (!state.ended) return
    const params = new URLSearchParams({ reason: state.ended, role: state.role ?? '' })
    void navigate(`/ended?${params}`, { replace: true })
  }, [state.ended, state.role, navigate])

  // Controls hide themselves while the call is connected, so the video fills
  // the screen; a tap, mouse move or key press brings them back.
  const autoHide = state.status === 'connected' && !state.mediaError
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

  // Double tap: fill the screen with the other person's video, or fit all of it.
  const [fill, setFill] = useState(false)
  const lastTap = useRef(0)

  function onStageTap(event: SyntheticEvent) {
    if ((event.target as Element).closest('button, a, input')) return
    if (event.timeStamp - lastTap.current < 300) {
      lastTap.current = 0
      setFill((value) => !value)
      return
    }
    lastTap.current = event.timeStamp
    if (controlsShown && autoHide) {
      clearTimeout(hideTimer.current)
      setControlsShown(false)
    } else {
      showControls()
    }
  }

  const isHost = state.role === 'host'
  const peerName = isHost ? 'Guest' : 'Host'
  const peerPresent =
    state.status === 'peer-joining' ||
    state.status === 'connecting' ||
    state.status === 'connected' ||
    state.status === 'peer-reconnecting'

  async function leave() {
    if (
      isHost &&
      peerPresent &&
      !window.confirm('Leave the call? This ends it for your guest too.')
    ) {
      return
    }
    setLeaving(true)
    await session.leave()
  }

  return (
    <main
      className={`call ${controlsShown ? '' : 'controls-hidden'}`}
      onPointerMove={(e) => e.pointerType === 'mouse' && showControls()}
      onFocus={showControls}
    >
      {/* Tap the video: show or hide the controls. Double tap: fill or fit the video. */}
      <div className="stage" onClick={onStageTap}>
        <VideoTile
          className={`tile-remote ${fill ? 'fill' : ''}`}
          stream={state.remoteStream}
          label={peerName}
          cameraOff={state.remoteStream !== null && !state.peer.video}
          micOff={state.remoteStream !== null && !state.peer.audio}
        />

        <StatusOverlay state={state} peerName={peerName} onRetry={() => void session.start()} />

        {state.localStream && (
          <CornerDraggable label="Your video">
            <VideoTile
              self
              mirrored={state.facing === 'user'}
              className="tile-pip"
              stream={state.localStream}
              label="You"
              cameraOff={!state.local.video}
              micOff={!state.local.audio}
            />
          </CornerDraggable>
        )}
      </div>

      <nav className="controls" aria-label="Call controls">
        <button
          type="button"
          className={`control ${state.local.audio ? '' : 'off'}`}
          onClick={() => session.toggleAudio()}
          disabled={!state.localStream}
          aria-pressed={!state.local.audio}
          title={state.local.audio ? 'Mute' : 'Unmute'}
        >
          <MicIcon off={!state.local.audio} />
          <span className="sr-only">Mute</span>
        </button>
        <button
          type="button"
          className={`control ${state.local.video ? '' : 'off'}`}
          onClick={() => session.toggleVideo()}
          disabled={!state.localStream?.getVideoTracks().length}
          aria-pressed={!state.local.video}
          title={state.local.video ? 'Turn camera off' : 'Turn camera on'}
        >
          <CameraIcon off={!state.local.video} />
          <span className="sr-only">Camera off</span>
        </button>
        {state.canFlip && (
          <button
            type="button"
            className="control"
            onClick={() => void session.flipCamera()}
            disabled={!state.local.video}
            title="Switch camera"
          >
            <FlipCameraIcon />
            <span className="sr-only">Switch camera</span>
          </button>
        )}
        <button
          type="button"
          className="control leave"
          onClick={leave}
          disabled={leaving}
          title={isHost ? 'End call' : 'Leave'}
        >
          <HangUpIcon />
          <span className="sr-only">{isHost ? 'End call' : 'Leave'}</span>
        </button>
      </nav>
    </main>
  )
}

function StatusOverlay({
  state,
  peerName,
  onRetry,
}: {
  state: CallState
  peerName: string
  onRetry: () => void
}) {
  if (state.mediaError) {
    return (
      <div className="overlay">
        <div className="overlay-card">
          <h2>Camera or microphone problem</h2>
          <p role="alert">{state.mediaError}</p>
          <button type="button" className="button primary" onClick={onRetry}>
            Try again
          </button>
        </div>
      </div>
    )
  }

  switch (state.status) {
    case 'starting':
      return <Banner text="Starting your camera…" busy />
    case 'waiting':
      return state.role === 'host' ? (
        <div className="overlay">
          <div className="overlay-card">
            <InvitePanel />
          </div>
        </div>
      ) : (
        <Banner text="Waiting for the host…" busy />
      )
    case 'peer-joining':
      return <Banner text={`${peerName} is joining…`} busy />
    case 'connecting':
      return <Banner text={`Connecting to ${peerName.toLowerCase()}…`} busy />
    case 'peer-reconnecting':
      return <Banner text={`${peerName} lost connection. Waiting for them to come back…`} busy />
    case 'reconnecting':
      return <Banner text="Connection lost. Reconnecting…" busy />
    case 'connected':
      return null
  }
}

function Banner({ text, busy }: { text: string; busy?: boolean }) {
  return (
    <div className="banner" role="status">
      {busy && <span className="spinner small" aria-hidden="true" />}
      {text}
    </div>
  )
}
