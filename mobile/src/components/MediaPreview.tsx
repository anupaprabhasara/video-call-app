// Your own camera before joining, with mic and camera choices. Only you see it.
// Nothing is requested until a button press (unless access was granted
// before), and only the devices you chose are asked for.
// Imports react-native-webrtc: render only where it is available.
import { useState } from 'react'
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import { RTCView } from 'react-native-webrtc'
import { describeProblems, type MediaProblem } from '../call/media'
import type { Preview } from '../call/usePreview'
import { type Theme, type } from '../theme'
import { Button } from './Button'
import { CameraIcon, FlipCameraIcon, MicIcon } from './Icons'

/** What a device switch says: the choice, and what happened when it was asked for. */
function deviceState(on: boolean, open: boolean, problem: MediaProblem | undefined, busy: boolean, off: string) {
  if (!on) return off
  if (problem) {
    switch (problem.kind) {
      case 'denied':
        return 'Blocked'
      case 'missing':
        return 'Not found'
      case 'busy':
        return 'In use'
      case 'failed':
        return 'Unavailable'
    }
  }
  if (busy && !open) return 'Waiting…'
  return 'On'
}

export function MediaPreview({ theme, preview }: { theme: Theme; preview: Preview }) {
  const { choice, stream, problems, busy, active, facing } = preview
  const [flipFailed, setFlipFailed] = useState(false)
  const denied = problems.some((p) => p.kind === 'denied')
  const micProblem = problems.find((p) => p.device === 'microphone')
  const cameraProblem = problems.find((p) => p.device === 'camera')
  const showVideo = stream !== null && choice.video
  // Only what was chosen is asked for, and the button says so.
  const action = choice.audio && choice.video ? 'Start Preview' : choice.video ? 'Preview Camera' : 'Check Microphone'
  const note = !choice.audio && !choice.video
    ? 'You’ll join muted with your camera off. Nothing is requested.'
    : 'Only you can see this. Nothing is shared until you join.'

  const flip = async () => {
    setFlipFailed(false)
    setFlipFailed(!(await preview.flip()))
  }

  return (
    <View style={styles.preview}>
      <View style={styles.video}>
        {showVideo ? (
          <RTCView streamURL={stream.toURL()} objectFit="cover" mirror={facing === 'user'} style={StyleSheet.absoluteFill} />
        ) : (
          <View style={styles.empty}>
            {(choice.video || choice.audio) && !active && problems.length === 0 ? (
              <Button
                theme={theme}
                title={busy ? 'Waiting for permission…' : action}
                busy={busy}
                onPress={() => void preview.start()}
              />
            ) : (
              <Text style={styles.emptyText}>
                {!choice.video
                  ? 'Camera is off'
                  : cameraProblem
                    ? 'Camera unavailable'
                    : busy
                      ? 'Starting camera…'
                      : choice.audio && active
                        ? 'Microphone ready'
                        : ''}
              </Text>
            )}
          </View>
        )}
        {preview.switching && (
          <View style={styles.switching} pointerEvents="none">
            <ActivityIndicator color="#fff" />
            <Text style={styles.switchingText}>Switching camera…</Text>
          </View>
        )}
      </View>
      <Text style={[styles.note, { color: theme.label2 }]}>{note}</Text>
      <View style={styles.chips}>
        <Chip
          theme={theme}
          on={choice.audio}
          label="Microphone"
          state={deviceState(choice.audio, active, micProblem, busy, 'Muted')}
          disabled={busy}
          onPress={() => void preview.toggle('audio')}
          icon={<MicIcon off={!choice.audio} color={choice.audio ? theme.label : '#000'} size={18} />}
        />
        <Chip
          theme={theme}
          on={choice.video}
          label="Camera"
          state={deviceState(choice.video, showVideo, cameraProblem, busy, 'Off')}
          disabled={busy}
          onPress={() => void preview.toggle('video')}
          icon={<CameraIcon off={!choice.video} color={choice.video ? theme.label : '#000'} size={18} />}
        />
      </View>
      {preview.canFlip && showVideo && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={preview.switching ? 'Switching camera' : 'Switch camera'}
          accessibilityHint={`Switches to your ${facing === 'user' ? 'back' : 'front'} camera.`}
          accessibilityState={{ busy: preview.switching, disabled: preview.switching }}
          disabled={preview.switching}
          onPress={() => void flip()}
          style={({ pressed }) => [styles.flip, { backgroundColor: theme.fill2 }, pressed && { opacity: 0.7 }]}
        >
          <FlipCameraIcon color={theme.label} size={18} />
          <Text style={[styles.chipText, { color: theme.label }]}>
            Switch camera · {facing === 'user' ? 'Front' : 'Back'}
          </Text>
        </Pressable>
      )}
      {flipFailed && (
        <Text style={[type.subhead, styles.center, { color: theme.label2 }]} accessibilityRole="alert">
          Couldn’t switch camera. Still using the {facing === 'user' ? 'front' : 'back'} camera.
        </Text>
      )}
      {problems.length > 0 && (
        <View style={styles.problems} accessibilityRole="alert">
          <Text style={[type.subhead, styles.center, { color: theme.red }]}>{describeProblems(problems)}</Text>
          <Text style={[type.subhead, styles.center, { color: theme.label2 }]}>
            You can still join without {problems.length > 1 ? 'them' : 'it'}.
          </Text>
          {denied && <Button theme={theme} title="Open Settings" onPress={() => void Linking.openSettings()} />}
          {problems.some((p) => p.kind !== 'denied') && (
            <Button theme={theme} title="Try Again" busy={busy} onPress={() => void preview.start()} />
          )}
        </View>
      )}
    </View>
  )
}

/** A device switch: its name, and its state underneath ("On", "Muted", "Blocked", ...). */
function Chip({
  theme,
  on,
  label,
  state,
  icon,
  disabled,
  onPress,
}: {
  theme: Theme
  on: boolean
  label: string
  state: string
  icon: React.ReactNode
  disabled?: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled }}
      accessibilityLabel={label}
      accessibilityValue={{ text: state }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        { backgroundColor: on ? theme.fill2 : '#fff' },
        pressed && { opacity: 0.7 },
      ]}
    >
      {icon}
      <View style={styles.chipLabels}>
        <Text style={[styles.chipText, { color: on ? theme.label : '#000' }]} numberOfLines={1}>
          {label}
        </Text>
        <Text style={[styles.chipState, { color: on ? theme.label2 : 'rgba(0,0,0,0.6)' }]} numberOfLines={1}>
          {state}
        </Text>
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  preview: { gap: 12, alignSelf: 'stretch' },
  // 16:9 like the call; maxHeight keeps Join Call within reach on a phone in landscape.
  video: {
    aspectRatio: 16 / 9,
    maxHeight: 220,
    alignSelf: 'center',
    width: '100%',
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#1c1c1e',
  },
  empty: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 16 },
  emptyText: { color: 'rgba(235,235,245,0.62)', fontSize: 15 },
  switching: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  switchingText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  note: { fontSize: 13, textAlign: 'center' },
  chips: { flexDirection: 'row', gap: 10, justifyContent: 'center' },
  chip: {
    flex: 1,
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 14,
  },
  chipLabels: { flexShrink: 1 },
  chipText: { fontSize: 15, fontWeight: '600' },
  chipState: { fontSize: 12 },
  flip: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 16,
    alignSelf: 'center',
  },
  problems: { gap: 8 },
  center: { textAlign: 'center' },
})
