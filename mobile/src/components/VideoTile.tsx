// One person's video, or their initial when there is no picture.
import { StyleSheet, Text, View, type ViewStyle } from 'react-native'
import { type MediaStream, RTCView } from 'react-native-webrtc'
import { darkTheme as theme } from '../theme'
import { MicIcon } from './Icons'

export function VideoTile({
  stream,
  label,
  cameraOff,
  micOff,
  fill,
  mirror,
  overlay,
  compact,
  style,
}: {
  stream: MediaStream | null
  label: string
  cameraOff?: boolean
  micOff?: boolean
  /** Crop to fill the tile instead of showing the whole picture. */
  fill?: boolean
  mirror?: boolean
  /** Drawn above another video (the self-view over the remote one). */
  overlay?: boolean
  compact?: boolean
  style?: ViewStyle
}) {
  const showVideo = stream !== null && !cameraOff && stream.getVideoTracks().length > 0
  return (
    <View style={[styles.tile, style]}>
      {showVideo ? (
        <RTCView
          streamURL={stream.toURL()}
          objectFit={fill ? 'cover' : 'contain'}
          mirror={mirror}
          zOrder={overlay ? 1 : 0}
          style={StyleSheet.absoluteFill}
        />
      ) : (
        stream && (
          <View style={styles.placeholder}>
            <View style={[styles.avatar, compact && styles.avatarSmall]}>
              <Text style={[styles.initial, compact && styles.initialSmall]}>
                {label.charAt(0).toUpperCase()}
              </Text>
            </View>
            {!compact && <Text style={styles.caption}>Camera off</Text>}
          </View>
        )
      )}
      {stream && (
        <View style={[styles.label, compact && styles.labelSmall]}>
          {micOff && <MicIcon off color="#fff" size={compact ? 12 : 14} />}
          <Text style={[styles.labelText, compact && styles.labelTextSmall]}>{label}</Text>
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  tile: { backgroundColor: '#000', overflow: 'hidden' },
  placeholder: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1c1c1e',
    gap: 12,
  },
  avatar: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: theme.fill2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarSmall: { width: 48, height: 48, borderRadius: 24 },
  initial: { color: '#fff', fontSize: 40, fontWeight: '600' },
  initialSmall: { fontSize: 20 },
  caption: { color: theme.label2, fontSize: 15 },
  label: {
    position: 'absolute',
    left: 12,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  labelSmall: { left: 6, bottom: 6, paddingHorizontal: 7, paddingVertical: 2 },
  labelText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  labelTextSmall: { fontSize: 11 },
})
