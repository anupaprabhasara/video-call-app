import { type CSSProperties, type MouseEvent, useEffect, useRef, useState } from 'react'
import { avatarHue, initials } from '../names.ts'
import { CameraIcon, MicIcon, PinIcon, SpeakingIcon } from './Icons.tsx'

/**
 * Just the picture. Always muted: sound is played once per person by
 * RemoteAudio, so moving or hiding a tile never interrupts or doubles audio.
 */
export function VideoSurface({
  stream,
  mirrored = false,
  fit = 'cover',
  onPicture,
  onBlocked,
}: {
  stream: MediaStream | null
  mirrored?: boolean
  fit?: 'cover' | 'contain'
  /** Told whether a frame is on screen yet (black until the first one arrives). */
  onPicture?: (showing: boolean) => void
  /** The browser refused to play (e.g. power saving): a tap must start it. */
  onBlocked?: () => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const report = useRef(onPicture)
  report.current = onPicture
  const blocked = useRef(onBlocked)
  blocked.current = onBlocked

  useEffect(() => {
    const video = ref.current
    if (!video) return
    const update = () => report.current?.(video.readyState >= 2 && video.videoWidth > 0)
    const events = ['loadeddata', 'resize', 'playing', 'emptied'] as const
    for (const name of events) video.addEventListener(name, update)
    update()
    return () => {
      for (const name of events) video.removeEventListener(name, update)
    }
  }, [])

  useEffect(() => {
    const video = ref.current
    if (!video || video.srcObject === stream) return
    video.srcObject = stream
    report.current?.(false)
    // Muted video may autoplay almost everywhere; when it may not, ask for a tap.
    if (stream) {
      video.play().catch((error: DOMException) => {
        if (error.name === 'NotAllowedError') blocked.current?.()
      })
    }
  }, [stream])

  // Phones pause video when the browser goes to the background; resume on return.
  useEffect(() => {
    const resume = () => {
      const video = ref.current
      if (document.visibilityState === 'visible' && video?.srcObject && video.paused) {
        video.play().catch(() => {})
      }
    }
    document.addEventListener('visibilitychange', resume)
    return () => document.removeEventListener('visibilitychange', resume)
  }, [])

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      data-remote-video={onBlocked ? '' : undefined}
      className={`${mirrored ? 'mirrored' : ''} fit-${fit}`}
      aria-hidden="true"
    />
  )
}

/**
 * What we receive from this person (not what they chose to send: that is
 * micOff/cameraOff). `failed`: automatic retries are used up.
 */
export type TileStatus = 'live' | 'connecting' | 'reconnecting' | 'failed' | 'paused'

export interface VideoTileProps {
  id: string
  stream: MediaStream | null
  /** "You" for yourself, otherwise the person's label ("Alex (2)"). */
  label: string
  /** Full name, for the tooltip and screen readers. */
  fullName: string
  /** Name the initials come from (without the "(2)"). */
  name?: string
  host?: boolean
  self?: boolean
  mirrored?: boolean
  micOff?: boolean
  cameraOff?: boolean
  status?: TileStatus
  speaking?: boolean
  fit?: 'cover' | 'contain'
  /** thumb: pinned-mode strip; pip: the floating self-view; full: edge to edge. */
  size?: 'full' | 'grid' | 'thumb' | 'pip'
  pinned?: boolean
  onTogglePin?: () => void
  /** "Retry connection", offered when the status is `failed`. */
  onRetry?: () => void
  onVideoBlocked?: () => void
  className?: string
  style?: CSSProperties
  onDoubleClick?: (event: MouseEvent) => void
}

export const STATUS_TEXT: Record<Exclude<TileStatus, 'live'>, string> = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  failed: 'Can’t connect',
  paused: 'Video paused',
}

export function VideoTile({
  id,
  stream,
  label,
  fullName,
  name,
  host = false,
  self = false,
  mirrored = false,
  micOff = false,
  cameraOff = false,
  status = 'live',
  speaking = false,
  fit = 'cover',
  size = 'grid',
  pinned = false,
  onTogglePin,
  onRetry,
  onVideoBlocked,
  className = '',
  style,
  onDoubleClick,
}: VideoTileProps) {
  const [picture, setPicture] = useState(false)
  const hasVideo = stream !== null && stream.getVideoTracks().length > 0 && !cameraOff && status !== 'paused'
  const description = [
    self ? `You (${fullName})` : fullName,
    host && 'host',
    micOff && 'muted',
    cameraOff && 'camera off',
    status !== 'live' && STATUS_TEXT[status].replace('…', ''),
    speaking && 'speaking',
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <div
      className={`tile tile-${size} ${speaking ? 'speaking' : ''} ${status !== 'live' ? `status-${status}` : ''} ${className}`}
      style={style}
      role="group"
      aria-label={description}
      data-tile-id={id}
      data-self={self || undefined}
      onDoubleClick={onDoubleClick}
    >
      {/* Kept mounted while the camera is off, so turning it back on shows instantly. */}
      <div className="tile-video" hidden={!hasVideo}>
        <VideoSurface stream={stream} mirrored={mirrored} fit={fit} onPicture={setPicture} onBlocked={onVideoBlocked} />
      </div>
      {/* Until the first frame arrives the avatar stands in, rather than a black box. */}
      {(!hasVideo || !picture) && (
        <div className="tile-placeholder" aria-hidden="true">
          <span className="avatar" style={{ '--hue': avatarHue(id) } as CSSProperties}>
            {initials(name ?? fullName)}
          </span>
          {size !== 'thumb' && size !== 'pip' && cameraOff && status === 'live' && <p>Camera off</p>}
        </div>
      )}
      {status !== 'live' && status !== 'failed' && (
        <div className="tile-status" aria-hidden="true">
          {status !== 'paused' && <span className="spinner small" />}
          {STATUS_TEXT[status]}
        </div>
      )}
      {status === 'failed' && (
        // Centered, under the avatar: clear of the name, the pin and a floating self-view.
        <div className="tile-failed">
          <span aria-hidden="true">{STATUS_TEXT.failed}</span>
          {onRetry && (
            <button
              type="button"
              className="button small"
              onClick={(event) => {
                event.stopPropagation()
                onRetry()
              }}
              aria-label={`Retry connection to ${fullName}`}
            >
              Retry
            </button>
          )}
        </div>
      )}
      <div className="tile-label" title={fullName} aria-hidden="true">
        {speaking && !micOff && <SpeakingIcon />}
        {micOff && (
          <span className="muted-badge">
            <MicIcon off />
          </span>
        )}
        {cameraOff && size === 'full' && (
          <span className="muted-badge">
            <CameraIcon off />
          </span>
        )}
        <span className="tile-name">{label}</span>
        {host && <span className="host-badge">Host</span>}
      </div>
      {/* The same people can be pinned here as in the People sheet. */}
      {onTogglePin && (
        <button
          type="button"
          className={`tile-pin ${pinned ? 'on' : ''}`}
          onClick={(event) => {
            event.stopPropagation()
            onTogglePin()
          }}
          aria-pressed={pinned}
          aria-label={pinned ? `Unpin ${fullName}` : `Pin ${fullName}`}
          title={pinned ? 'Unpin' : 'Pin'}
        >
          <PinIcon off={pinned} />
        </button>
      )}
    </div>
  )
}

/** Plays one person's audio, exactly once. Reports when the browser blocks autoplay. */
export function RemoteAudio({ stream, onBlocked }: { stream: MediaStream; onBlocked: () => void }) {
  const ref = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const audio = ref.current
    if (!audio) return
    audio.srcObject = stream
    audio.play().catch((error: DOMException) => {
      if (error.name === 'NotAllowedError') onBlocked()
    })
  }, [stream, onBlocked])
  return <audio ref={ref} autoPlay data-remote-audio />
}
