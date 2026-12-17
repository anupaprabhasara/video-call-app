import { useEffect, useRef, useState } from 'react'
import { CameraIcon, MicIcon } from './Icons.tsx'

interface VideoTileProps {
  stream: MediaStream | null
  label: string
  /** Our own preview: muted, so we do not hear ourselves. */
  self?: boolean
  /** Flip horizontally, like a mirror (front camera only). */
  mirrored?: boolean
  cameraOff?: boolean
  micOff?: boolean
  className?: string
}

export function VideoTile({
  stream,
  label,
  self = false,
  mirrored = false,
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

  // Phones pause video when the browser goes to the background; resume on return.
  useEffect(() => {
    const resume = () => {
      const video = videoRef.current
      if (document.visibilityState === 'visible' && video?.srcObject && video.paused) {
        video.play().catch(() => {})
      }
    }
    document.addEventListener('visibilitychange', resume)
    return () => document.removeEventListener('visibilitychange', resume)
  }, [])

  const showVideo = stream !== null && !cameraOff

  return (
    <div className={`tile ${className}`}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={self}
        className={mirrored ? 'mirrored' : undefined}
        hidden={!showVideo}
      />
      {!showVideo && (
        <div className="tile-placeholder">
          <span className="avatar" aria-hidden="true">
            {label.slice(0, 1).toUpperCase()}
          </span>
          {cameraOff && <p>Camera is off</p>}
        </div>
      )}
      {/* No name tag before anyone is there */}
      {stream && (
        <div className="tile-label">
          {micOff && (
            <span className="muted-badge" title="Microphone off">
              <MicIcon off />
            </span>
          )}
          {cameraOff && (
            <span className="muted-badge" title="Camera off">
              <CameraIcon off />
            </span>
          )}
          {label}
        </div>
      )}
      {blocked && (
        <button
          type="button"
          className="button unblock"
          onClick={() => {
            void videoRef.current?.play().then(() => setBlocked(false))
          }}
        >
          Tap to turn on sound
        </button>
      )}
    </div>
  )
}
