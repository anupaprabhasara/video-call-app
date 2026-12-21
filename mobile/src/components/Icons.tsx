// The web app's stroke icons, drawn with react-native-svg.
import type { ReactNode } from 'react'
import Svg, { Circle, Path, Rect } from 'react-native-svg'

function Icon({
  size = 24,
  color,
  filled,
  children,
}: {
  size?: number
  color: string
  filled?: boolean
  children: ReactNode
}) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? color : 'none'}
      stroke={filled ? 'none' : color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </Svg>
  )
}

interface IconProps {
  color: string
  size?: number
}

export function MicIcon({ off, ...props }: IconProps & { off?: boolean }) {
  return (
    <Icon {...props}>
      <Rect x="9" y="2" width="6" height="12" rx="3" />
      <Path d="M19 10v1a7 7 0 0 1-14 0v-1" />
      <Path d="M12 18v4" />
      {off && <Path d="M3 3l18 18" />}
    </Icon>
  )
}

export function CameraIcon({ off, ...props }: IconProps & { off?: boolean }) {
  return (
    <Icon {...props}>
      <Rect x="2" y="6" width="14" height="12" rx="2" />
      <Path d="M16 10.5l5-3v9l-5-3" />
      {off && <Path d="M3 3l18 18" />}
    </Icon>
  )
}

/** Two arrows going round: switch between front and back camera. */
export function FlipCameraIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <Path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <Path d="M4 4v4h4" />
      <Path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <Path d="M20 20v-4h-4" />
      <Circle cx="12" cy="12" r="2.5" />
    </Icon>
  )
}

/** A phone handset lying down: hang up. */
export function HangUpIcon(props: IconProps) {
  return (
    <Icon {...props} filled>
      <Path d="M2.3 12.4c5.4-4.5 14-4.5 19.4 0 .6.5.7 1.5.1 2.1l-1.6 1.7c-.5.5-1.3.6-1.9.2l-2.3-1.5c-.5-.3-.7-.8-.6-1.4l.3-1.6c-2.4-.9-5-.9-7.4 0l.3 1.6c.1.6-.1 1.1-.6 1.4l-2.3 1.5c-.6.4-1.4.3-1.9-.2l-1.6-1.7c-.6-.6-.5-1.6.1-2.1z" />
    </Icon>
  )
}

export function ShareIcon(props: IconProps) {
  return (
    <Icon size={18} {...props}>
      <Path d="M12 3v12" />
      <Path d="M8 7l4-4 4 4" />
      <Path d="M8 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-2" />
    </Icon>
  )
}

export function CopyIcon(props: IconProps) {
  return (
    <Icon size={18} {...props}>
      <Rect x="9" y="9" width="12" height="12" rx="2" />
      <Path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </Icon>
  )
}

/** The app's camera glyph (white on the blue app icon). */
export function CameraGlyph({ size = 34, color = '#fff' }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Rect x="1.5" y="6" width="14" height="12" rx="3.2" />
      <Path d="M17 10.3l4.3-2.7c.5-.3 1.2.1 1.2.7v7.4c0 .6-.7 1-1.2.7L17 13.7z" />
    </Svg>
  )
}

/** Two heads: the people in this call. */
export function PeopleIcon(props: IconProps) {
  return (
    <Icon size={18} {...props}>
      <Circle cx="9" cy="8" r="3.5" />
      <Path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
      <Path d="M16 4.6a3.5 3.5 0 0 1 0 6.8" />
      <Path d="M18.5 14.3A6.5 6.5 0 0 1 21.5 20" />
    </Icon>
  )
}

/** A head with a plus: invite people. */
export function InviteIcon(props: IconProps) {
  return (
    <Icon size={18} {...props}>
      <Circle cx="10" cy="8" r="3.5" />
      <Path d="M3.5 20a6.5 6.5 0 0 1 11.6-4" />
      <Path d="M19 14v6M16 17h6" />
    </Icon>
  )
}

/** A push pin: keep this person on the main stage. */
export function PinIcon({ off, ...props }: IconProps & { off?: boolean }) {
  return (
    <Icon size={16} {...props}>
      <Path d="M9 4h6l-1 5 3 3v2H7v-2l3-3z" />
      <Path d="M12 14v6" />
      {off && <Path d="M4 4l16 16" />}
    </Icon>
  )
}

/** Three bars: this person is speaking (a cue that does not rely on color). */
export function SpeakingIcon({ color, size = 14 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 14 14" fill={color}>
      <Rect x="1" y="4" width="3" height="6" rx="1.5" />
      <Rect x="5.5" y="1.5" width="3" height="11" rx="1.5" />
      <Rect x="10" y="4" width="3" height="6" rx="1.5" />
    </Svg>
  )
}

export function ChevronIcon({ open, ...props }: IconProps & { open?: boolean }) {
  return (
    <Icon size={16} {...props}>
      <Path d={open ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
    </Icon>
  )
}
