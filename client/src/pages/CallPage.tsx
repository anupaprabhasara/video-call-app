import { useEffect, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { api } from '../api.ts'
import type { CallState } from '../call/CallSession.ts'
import { useCallSession } from '../call/useCallSession.ts'
import { Loading } from '../components/Card.tsx'
import { CameraIcon, HangUpIcon, MicIcon } from '../components/Icons.tsx'
import { InvitePanel } from '../components/InvitePanel.tsx'
import { VideoTile } from '../components/VideoTile.tsx'
import { useLoad } from '../useLoad.ts'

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

  useEffect(() => {
    if (state.ended) void navigate(`/ended?reason=${state.ended}`, { replace: true })
  }, [state.ended, navigate])

  const isHost = state.role === 'host'
  const peerName = isHost ? 'Guest' : 'Host'
  const peerPresent =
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
    <main className="call">
      <div className="stage">
        <VideoTile
          className="tile-remote"
          stream={state.remoteStream}
          label={peerName}
          cameraOff={state.remoteStream !== null && !state.peer.video}
          micOff={state.remoteStream !== null && !state.peer.audio}
        />

        <StatusOverlay state={state} peerName={peerName} onRetry={() => void session.start()} />

        {state.localStream && (
          <VideoTile
            self
            className="tile-pip"
            stream={state.localStream}
            label="You"
            cameraOff={!state.local.video}
            micOff={!state.local.audio}
          />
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
          <span className="sr-only">{state.local.audio ? 'Mute' : 'Unmute'}</span>
        </button>
        <button
          type="button"
          className={`control ${state.local.video ? '' : 'off'}`}
          onClick={() => session.toggleVideo()}
          disabled={!state.localStream?.getVideoTracks().length}
          aria-pressed={!state.local.video}
          title={state.local.video ? 'Stop video' : 'Start video'}
        >
          <CameraIcon off={!state.local.video} />
          <span className="sr-only">{state.local.video ? 'Stop video' : 'Start video'}</span>
        </button>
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
