// One person in the call: their video, or their initials when there is no
// picture, with name, Host badge, mic state, connection state and a speaking
// outline (plus a bar icon, so it does not rely on color alone). A link that
// could not connect says so on the tile, with Retry.
import { Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native'
import { type MediaStream, RTCView } from 'react-native-webrtc'
import { avatarColor, initials } from '../names'
import { darkTheme as theme } from '../theme'
import { MicIcon, PinIcon, SpeakingIcon } from './Icons'

export type TileStatus = 'live' | 'connecting' | 'reconnecting' | 'failed' | 'paused'
export type TileSize = 'full' | 'grid' | 'thumb' | 'pip'

/** The same words on the tile and in People. */
export const STATUS_TEXT: Record<Exclude<TileStatus, 'live'>, string> = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  failed: 'Can’t connect',
  paused: 'Video paused',
}

/** Room the caption keeps from the tile's edges (a full-screen tile: control bar, self-view, safe area). */
export interface LabelInsets {
  left: number
  right: number
  bottom: number
}

export function VideoTile({
  id,
  stream,
  label,
  name,
  host,
  self,
  mirror,
  micOff,
  cameraOff,
  status = 'live',
  speaking,
  fill = true,
  size = 'grid',
  pinned,
  onTogglePin,
  onRetry,
  overlay,
  labelInsets,
  statusTop,
  style,
}: {
  id: string
  stream: MediaStream | null
  /** "You" for yourself, otherwise the person's label ("Alex (2)"). */
  label: string
  /** Name the initials come from (without the "(2)"). */
  name: string
  host?: boolean
  self?: boolean
  mirror?: boolean
  micOff?: boolean
  cameraOff?: boolean
  status?: TileStatus
  speaking?: boolean
  /** Crop to fill the tile instead of showing the whole picture. */
  fill?: boolean
  size?: TileSize
  pinned?: boolean
  onTogglePin?: () => void
  /** "Retry connection", offered while `status` is `failed`. */
  onRetry?: () => void
  /** Drawn above another video (the floating self-view). */
  overlay?: boolean
  labelInsets?: LabelInsets
  /** Where the status pill sits (below the call header on a full-screen tile). */
  statusTop?: number
  style?: ViewStyle
}) {
  const small = size === 'thumb' || size === 'pip'
  const showVideo = stream !== null && !cameraOff && status !== 'paused' && stream.getVideoTracks().length > 0
  const description = [
    self ? 'You' : label,
    host && 'host',
    micOff && 'muted',
    cameraOff && 'camera off',
    status !== 'live' && STATUS_TEXT[status].replace('…', ''),
    speaking && 'speaking',
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <View
      style={[styles.tile, size === 'full' ? styles.full : small ? styles.small : styles.grid, style]}
      accessible
      accessibilityLabel={description}
    >
      {showVideo ? (
        <RTCView
          streamURL={stream.toURL()}
          objectFit={fill ? 'cover' : 'contain'}
          mirror={mirror}
          zOrder={overlay ? 1 : 0}
          style={[StyleSheet.absoluteFill, status !== 'live' && styles.dimmed]}
        />
      ) : (
        <View style={styles.placeholder}>
          <View style={[styles.avatar, small && styles.avatarSmall, { backgroundColor: avatarColor(id) }]}>
            <Text style={[styles.initials, small && styles.initialsSmall]} numberOfLines={1}>
              {initials(name)}
            </Text>
          </View>
          {!small && cameraOff && status === 'live' && <Text style={styles.caption}>Camera off</Text>}
        </View>
      )}
      {speaking && <View pointerEvents="none" style={[styles.speaking, size === 'full' && styles.speakingFull]} />}
      {status === 'failed' && !small ? (
        <View style={styles.failed} pointerEvents="box-none">
          <Text style={styles.failedText}>{STATUS_TEXT.failed}</Text>
          {onRetry && (
            <Pressable
              onPress={onRetry}
              accessibilityRole="button"
              accessibilityLabel={`Retry connection to ${label}`}
              style={({ pressed }) => [styles.retry, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          )}
        </View>
      ) : status !== 'live' && (
        <View style={[styles.status, small && styles.statusSmall, statusTop !== undefined && { top: statusTop }]} pointerEvents="none">
          <Text style={[styles.statusText, small && styles.labelTextSmall]}>{STATUS_TEXT[status]}</Text>
        </View>
      )}
      <View style={[styles.label, small && styles.labelSmall, labelInsets]} pointerEvents="none">
        {speaking && !micOff && <SpeakingIcon color={theme.green} size={small ? 11 : 13} />}
        {micOff && <MicIcon off color="#fff" size={small ? 12 : 14} />}
        <Text style={[styles.labelText, small && styles.labelTextSmall]} numberOfLines={1}>
          {label}
        </Text>
        {host && !small && (
          <View style={styles.hostBadge}>
            <Text style={styles.hostText}>HOST</Text>
          </View>
        )}
      </View>
      {onTogglePin && !small && (
        <Pressable
          onPress={onTogglePin}
          accessibilityRole="button"
          accessibilityLabel={pinned ? `Unpin ${label}` : `Pin ${label}`}
          accessibilityState={{ selected: pinned }}
          style={styles.pin}
        >
          <PinIcon off={pinned} color="#fff" />
        </Pressable>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  tile: { backgroundColor: '#1c1c1e', overflow: 'hidden' },
  full: { borderRadius: 0, backgroundColor: '#000' },
  grid: { borderRadius: 20 },
  small: { borderRadius: 14 },
  dimmed: { opacity: 0.55 },
  placeholder: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', gap: 10 },
  avatar: { width: 88, height: 88, borderRadius: 44, alignItems: 'center', justifyContent: 'center' },
  avatarSmall: { width: 44, height: 44, borderRadius: 22 },
  initials: { color: '#fff', fontSize: 34, fontWeight: '600' },
  initialsSmall: { fontSize: 17 },
  caption: { color: theme.label2, fontSize: 15 },
  speaking: { ...StyleSheet.absoluteFill, borderWidth: 3, borderColor: theme.green, borderRadius: 20 },
  speakingFull: { borderRadius: 0 },
  status: {
    position: 'absolute',
    top: 10,
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  statusSmall: { top: 5, paddingHorizontal: 8, paddingVertical: 2 },
  statusText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  failed: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 12,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  failedText: { color: '#fff', fontSize: 15, fontWeight: '600', textAlign: 'center' },
  retry: {
    minWidth: 88,
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.9)',
  },
  retryText: { color: '#000', fontSize: 15, fontWeight: '600' },
  label: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  labelSmall: { left: 6, right: 6, bottom: 6 },
  labelText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
    textShadowColor: 'rgba(0,0,0,0.75)',
    textShadowRadius: 4,
  },
  labelTextSmall: { fontSize: 11 },
  hostBadge: { backgroundColor: 'rgba(255,255,255,0.85)', borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1 },
  hostText: { color: '#000', fontSize: 10, fontWeight: '700', letterSpacing: 0.4 },
  pin: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
})
