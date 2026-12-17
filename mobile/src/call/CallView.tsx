// The call screen's content: the other person full screen, our self-view in a draggable corner
// box, and a floating glass control bar that hides itself during the call.
// Loaded only when a call opens (see app/call.tsx), because it needs the native WebRTC module.
import { useKeepAwake } from 'expo-keep-awake'
import { router } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Animated,
  BackHandler,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { CallState } from './CallSession'
import { useCallSession } from './useCallSession'
import { Banner } from '../components/Banner'
import { Button } from '../components/Button'
import { CornerDraggable } from '../components/CornerDraggable'
import { Glass } from '../components/Glass'
import { CameraIcon, FlipCameraIcon, HangUpIcon, MicIcon } from '../components/Icons'
import { InvitePanel } from '../components/InvitePanel'
import { VideoTile } from '../components/VideoTile'
import { darkTheme as theme, type } from '../theme'

/** Controls fade out after this long during a connected call, like the iOS call screen. */
const CONTROLS_HIDE_MS = 4_000
const DOUBLE_TAP_MS = 300
const CONTROL_SIZE = 60
const BAR_PADDING = 10

export default function CallView() {
  useKeepAwake()
  const { session, state } = useCallSession()
  const insets = useSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    if (!state.ended) return
    router.replace({ pathname: '/ended', params: { reason: state.ended, role: state.role ?? '' } })
  }, [state.ended, state.role])

  // Controls hide themselves while the call is connected, so the video fills
  // the screen; a tap brings them back.
  const autoHide = state.status === 'connected' && !state.mediaError
  const [hidden, setHidden] = useState(false)
  /** Bumped on every touch of the controls, to restart the hide timer. */
  const [activity, setActivity] = useState(0)
  const controlsShown = !autoHide || !hidden
  const showControls = useCallback(() => {
    setHidden(false)
    setActivity((n) => n + 1)
  }, [])
  useEffect(() => {
    if (!controlsShown || !autoHide) return
    const timer = setTimeout(() => setHidden(true), CONTROLS_HIDE_MS)
    return () => clearTimeout(timer)
  }, [controlsShown, autoHide, activity])
  const [fade] = useState(() => new Animated.Value(1))
  useEffect(() => {
    Animated.timing(fade, {
      toValue: controlsShown ? 1 : 0,
      duration: controlsShown ? 200 : 300,
      useNativeDriver: true,
    }).start()
  }, [controlsShown, fade])

  // Tap: show or hide the controls. Double tap: fill the screen with the video, or fit all of it.
  const [fill, setFill] = useState(false)
  const lastTap = useRef(0)
  function onStageTap() {
    const now = Date.now()
    if (now - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = 0
      setFill((value) => !value)
      return
    }
    lastTap.current = now
    if (controlsShown && autoHide) {
      setHidden(true)
    } else {
      showControls()
    }
  }

  const isHost = state.role === 'host'
  const peerName = isHost ? 'Guest' : 'Host'
  const peerPresent =
    state.status === 'peer-joining' ||
    state.status === 'connecting' ||
    state.status === 'connected' ||
    state.status === 'peer-reconnecting'

  const leave = useCallback(() => {
    if (leaving) return
    const go = () => {
      setLeaving(true)
      void session.leave()
    }
    if (isHost && peerPresent) {
      Alert.alert('End the call?', 'This ends it for your guest too.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'End call', style: 'destructive', onPress: go },
      ])
    } else {
      go()
    }
  }, [leaving, isHost, peerPresent, session])

  // Android back button: ask to leave rather than drop out of the call screen.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      leave()
      return true
    })
    return () => subscription.remove()
  }, [leave])

  // Self-view: a 3:4 box (4:3 in landscape), scaled to the screen.
  const landscape = width > height
  const pipShort = Math.round(Math.min(Math.max(Math.min(width, height) * 0.27, 92), 180))
  const pipLong = Math.round((pipShort * 4) / 3)
  const pipWidth = landscape ? pipLong : pipShort
  const pipHeight = landscape ? pipShort : pipLong
  const barHeight = CONTROL_SIZE + BAR_PADDING * 2
  const bottomGap = Math.max(insets.bottom, 20)
  const pipBounds = {
    width,
    height,
    top: insets.top + (landscape ? 12 : 64),
    bottom: bottomGap + (controlsShown ? barHeight + 12 : 0),
    left: Math.max(insets.left, 12),
    right: Math.max(insets.right, 12),
  }

  return (
    <View style={styles.root}>
      <StatusBar style="light" hidden={!controlsShown} animated />

      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onStageTap}
        accessibilityLabel={`${peerName}’s video`}
        accessibilityHint="Double tap with one finger to fill or fit the screen."
      >
        <VideoTile
          style={StyleSheet.absoluteFill}
          stream={state.remoteStream}
          label={peerName}
          fill={fill}
          cameraOff={state.remoteStream !== null && !state.peer.video}
          micOff={state.remoteStream !== null && !state.peer.audio}
        />
      </Pressable>

      <StatusOverlay
        state={state}
        peerName={peerName}
        top={insets.top + 12}
        onRetry={() => void session.start()}
      />

      {state.localStream && (
        <CornerDraggable bounds={pipBounds} width={pipWidth} height={pipHeight} label="Your video">
          <VideoTile
            style={StyleSheet.absoluteFill}
            stream={state.localStream}
            label="You"
            fill
            overlay
            compact
            mirror={state.facing === 'user'}
            cameraOff={!state.local.video}
            micOff={!state.local.audio}
          />
        </CornerDraggable>
      )}

      <Animated.View
        pointerEvents={controlsShown ? 'box-none' : 'none'}
        accessibilityElementsHidden={!controlsShown}
        importantForAccessibility={controlsShown ? 'auto' : 'no-hide-descendants'}
        style={[
          styles.controlsWrap,
          {
            bottom: bottomGap,
            opacity: fade,
            transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }],
          },
        ]}
      >
        <Glass theme={theme} style={styles.controls}>
          <Control
            label={state.local.audio ? 'Mute' : 'Unmute'}
            off={!state.local.audio}
            disabled={!state.localStream}
            onPress={() => {
              showControls()
              session.toggleAudio()
            }}
          >
            <MicIcon off={!state.local.audio} color={state.local.audio ? '#fff' : '#000'} size={26} />
          </Control>
          <Control
            label={state.local.video ? 'Turn camera off' : 'Turn camera on'}
            off={!state.local.video}
            disabled={!state.localStream?.getVideoTracks().length}
            onPress={() => {
              showControls()
              session.toggleVideo()
            }}
          >
            <CameraIcon
              off={!state.local.video}
              color={state.local.video ? '#fff' : '#000'}
              size={26}
            />
          </Control>
          {state.canFlip && (
            <Control
              label="Switch camera"
              disabled={!state.local.video}
              onPress={() => {
                showControls()
                void session.flipCamera()
              }}
            >
              <FlipCameraIcon color="#fff" size={26} />
            </Control>
          )}
          <Control label={isHost ? 'End call' : 'Leave'} leave disabled={leaving} onPress={leave}>
            <HangUpIcon color="#fff" size={32} />
          </Control>
        </Glass>
      </Animated.View>
    </View>
  )
}

function Control({
  label,
  off,
  leave,
  disabled,
  onPress,
  children,
}: {
  label: string
  off?: boolean
  leave?: boolean
  disabled?: boolean
  onPress: () => void
  children: ReactNode
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: off }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.control,
        off && styles.controlOff,
        leave && { backgroundColor: theme.red },
        pressed && styles.controlPressed,
        disabled && styles.controlDisabled,
      ]}
    >
      {children}
    </Pressable>
  )
}

function StatusOverlay({
  state,
  peerName,
  top,
  onRetry,
}: {
  state: CallState
  peerName: string
  top: number
  onRetry: () => void
}) {
  if (state.mediaError) {
    return (
      <CenterCard>
        <Text style={[type.title, styles.cardTitle]} accessibilityRole="header">
          Camera or microphone problem
        </Text>
        <Text style={styles.cardText} accessibilityRole="alert">
          {state.mediaError.message}
        </Text>
        {state.mediaError.permission && (
          <Button theme={theme} primary title="Open Settings" onPress={() => void Linking.openSettings()} />
        )}
        <Button theme={theme} primary={!state.mediaError.permission} title="Try again" onPress={onRetry} />
      </CenterCard>
    )
  }

  const banner = (text: string) => (
    <View style={[styles.bannerWrap, { top }]} pointerEvents="none">
      <Banner text={text} busy />
    </View>
  )

  switch (state.status) {
    case 'starting':
      return banner('Starting your camera…')
    case 'waiting':
      return state.role === 'host' ? (
        <CenterCard>
          <InvitePanel />
        </CenterCard>
      ) : (
        banner('Waiting for the host…')
      )
    case 'peer-joining':
      return banner(`${peerName} is joining…`)
    case 'connecting':
      return banner(`Connecting to ${peerName.toLowerCase()}…`)
    case 'peer-reconnecting':
      return banner(`${peerName} lost connection. Waiting for them to come back…`)
    case 'reconnecting':
      return banner('Connection lost. Reconnecting…')
    case 'connected':
      return null
  }
}

function CenterCard({ children }: { children: ReactNode }) {
  return (
    <View style={styles.center} pointerEvents="box-none">
      <Glass theme={theme} style={styles.card}>
        {children}
      </Glass>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  bannerWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  center: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    paddingBottom: 120,
  },
  card: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 30,
    padding: 22,
    gap: 14,
  },
  cardTitle: { color: theme.label, textAlign: 'center' },
  cardText: { ...type.subhead, color: theme.label2, textAlign: 'center' },
  controlsWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  controls: {
    flexDirection: 'row',
    gap: 14,
    padding: BAR_PADDING,
    borderRadius: 999,
  },
  control: {
    width: CONTROL_SIZE,
    height: CONTROL_SIZE,
    borderRadius: CONTROL_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  controlOff: { backgroundColor: '#fff' },
  controlPressed: { transform: [{ scale: 0.9 }] },
  controlDisabled: { opacity: 0.4 },
})
