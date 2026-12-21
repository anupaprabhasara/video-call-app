// Your own camera before joining, with mic and camera choices. Only you see it.
// Imports react-native-webrtc: render only where it is available.
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import { RTCView } from 'react-native-webrtc'
import { describeProblem } from '../call/media'
import type { Preview } from '../call/usePreview'
import { type Theme, type } from '../theme'
import { Button } from './Button'
import { CameraIcon, MicIcon } from './Icons'

export function MediaPreview({ theme, preview }: { theme: Theme; preview: Preview }) {
  const { choice, stream, problems, busy, active } = preview
  const denied = problems.some((p) => p.kind === 'denied')
  return (
    <View style={styles.preview}>
      <View style={styles.video}>
        {stream && choice.video ? (
          <RTCView streamURL={stream.toURL()} objectFit="cover" mirror style={StyleSheet.absoluteFill} />
        ) : (
          <View style={styles.empty}>
            {choice.video && !active ? (
              <Button
                theme={theme}
                title={busy ? 'Opening…' : 'Preview Camera and Mic'}
                busy={busy}
                onPress={() => void preview.start()}
              />
            ) : (
              <Text style={styles.emptyText}>{choice.video ? 'Starting camera…' : 'Camera is off'}</Text>
            )}
          </View>
        )}
        <View style={styles.note} pointerEvents="none">
          <Text style={styles.noteText}>Only you can see this</Text>
        </View>
      </View>
      <View style={styles.chips}>
        <Chip
          theme={theme}
          on={choice.audio}
          label={choice.audio ? 'Mic on' : 'Muted'}
          disabled={busy}
          onPress={() => void preview.toggle('audio')}
          icon={<MicIcon off={!choice.audio} color={choice.audio ? theme.label : '#000'} size={18} />}
        />
        <Chip
          theme={theme}
          on={choice.video}
          label={choice.video ? 'Camera on' : 'Camera off'}
          disabled={busy}
          onPress={() => void preview.toggle('video')}
          icon={<CameraIcon off={!choice.video} color={choice.video ? theme.label : '#000'} size={18} />}
        />
      </View>
      {problems.length > 0 && (
        <View style={styles.problems} accessibilityRole="alert">
          {problems.map((p) => (
            <Text key={p.device} style={[type.subhead, styles.center, { color: theme.red }]}>
              {describeProblem(p)}
            </Text>
          ))}
          <Text style={[type.subhead, styles.center, { color: theme.label2 }]}>You can still join without it.</Text>
          {denied ? (
            <Button theme={theme} title="Open Settings" onPress={() => void Linking.openSettings()} />
          ) : (
            <Button theme={theme} title="Try Again" busy={busy} onPress={() => void preview.start()} />
          )}
        </View>
      )}
    </View>
  )
}

function Chip({
  theme,
  on,
  label,
  icon,
  disabled,
  onPress,
}: {
  theme: Theme
  on: boolean
  label: string
  icon: React.ReactNode
  disabled?: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        { backgroundColor: on ? theme.fill2 : '#fff' },
        pressed && { opacity: 0.7 },
      ]}
    >
      {icon}
      <Text style={[styles.chipText, { color: on ? theme.label : '#000' }]}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  preview: { gap: 12, alignSelf: 'stretch' },
  // maxHeight keeps Join Call within reach on a phone in landscape.
  video: {
    aspectRatio: 4 / 3,
    maxHeight: 260,
    alignSelf: 'center',
    width: '100%',
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#1c1c1e',
  },
  empty: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 16 },
  emptyText: { color: 'rgba(235,235,245,0.62)', fontSize: 15 },
  note: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  noteText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  chips: { flexDirection: 'row', gap: 10, justifyContent: 'center' },
  chip: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 14,
  },
  chipText: { fontSize: 15, fontWeight: '600' },
  problems: { gap: 8 },
  center: { textAlign: 'center' },
})
