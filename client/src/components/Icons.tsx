// Small inline icons (stroke style), so no icon library is needed.
import type { SVGProps } from 'react'

function Icon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    />
  )
}

export function MicIcon({ off }: { off?: boolean }) {
  return (
    <Icon>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
      <path d="M12 18v4" />
      {off && <path d="M3 3l18 18" />}
    </Icon>
  )
}

export function CameraIcon({ off }: { off?: boolean }) {
  return (
    <Icon>
      <rect x="2" y="6" width="14" height="12" rx="2" />
      <path d="M16 10.5l5-3v9l-5-3" />
      {off && <path d="M3 3l18 18" />}
    </Icon>
  )
}

/** Two arrows going round: switch between front and back camera. */
export function FlipCameraIcon() {
  return (
    <Icon>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <path d="M20 20v-4h-4" />
      <circle cx="12" cy="12" r="2.5" />
    </Icon>
  )
}

/** A phone handset lying down: hang up. */
export function HangUpIcon() {
  return (
    <Icon fill="currentColor" stroke="none">
      <path d="M2.3 12.4c5.4-4.5 14-4.5 19.4 0 .6.5.7 1.5.1 2.1l-1.6 1.7c-.5.5-1.3.6-1.9.2l-2.3-1.5c-.5-.3-.7-.8-.6-1.4l.3-1.6c-2.4-.9-5-.9-7.4 0l.3 1.6c.1.6-.1 1.1-.6 1.4l-2.3 1.5c-.6.4-1.4.3-1.9-.2l-1.6-1.7c-.6-.6-.5-1.6.1-2.1z" />
    </Icon>
  )
}

export function ShareIcon() {
  return (
    <Icon width="18" height="18">
      <path d="M12 3v12" />
      <path d="M8 7l4-4 4 4" />
      <path d="M8 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-2" />
    </Icon>
  )
}

/** The app's icon: a white camera on a blue rounded square. */
export function AppGlyph() {
  return (
    <span className="app-glyph" aria-hidden="true">
      <svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor">
        <rect x="1.5" y="6" width="14" height="12" rx="3.2" />
        <path d="M17 10.3l4.3-2.7c.5-.3 1.2.1 1.2.7v7.4c0 .6-.7 1-1.2.7L17 13.7z" />
      </svg>
    </span>
  )
}

export function CopyIcon() {
  return (
    <Icon width="18" height="18">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </Icon>
  )
}
