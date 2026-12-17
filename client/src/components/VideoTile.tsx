import { useEffect, useRef, useState } from 'react'
import { CameraIcon, MicIcon } from './Icons.tsx'

interface VideoTileProps {
  stream: MediaStream | null
  label: string
  /** Our own preview: muted (no echo) and mirrored like a mirror. */
  self?: boolean
  cameraOff?: boolean
  micOff?: boolean
  className?: string
}

export function VideoTile({
  stream,
  label,
  self = false,
  cameraOff = false,
  micOff = false,
  className = '',
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [blocked, setBlocked] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.srcObject = stream
    if (!stream) return
    // Browsers may block playback with sound until the user interacts (e.g. after a refresh).
    video.play().then(
      () => setBlocked(false),
      (error: DOMException) => setBlocked(error.name === 'NotAllowedError'),
    )
  }, [stream])

  const showVideo = stream !== null && !cameraOff

  return (
    <div className={`tile ${className}`}>
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- live camera feed, no captions exist */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={self}
        className={self ? 'mirrored' : undefined}
        hidden={!showVideo}
        data-testid={self ? 'local-video' : 'remote-video'}
      />
      {!showVideo && (
        <div className="tile-placeholder">
          <span className="avatar" aria-hidden="true">
            {label.slice(0, 1).toUpperCase()}
          </span>
          {cameraOff && <p>Camera is off</p>}
        </div>
      )}
      <div className="tile-label">
        {micOff && (
          <span className="muted-badge" title="Microphone off">
            <MicIcon off />
          </span>
        )}
        {cameraOff && stream && (
          <span className="muted-badge" title="Camera off">
            <CameraIcon off />
          </span>
        )}
        {label}
      </div>
      {blocked && (
        <button
          type="button"
          className="button unblock"
          onClick={() => {
            void videoRef.current?.play().then(() => setBlocked(false))
          }}
        >
          Click to turn on sound
        </button>
      )}
    </div>
  )
}
