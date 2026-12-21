// The call screen: everyone's video laid out for the number of people (the
// same geometry as the web app, see callLayout.ts), a floating self-view when
// there are two of you, a header with People and Invite, and a glass control
// bar that hides itself during the call.
// Loaded only when a call opens (see app/call.tsx): it needs the native WebRTC module.
import { useKeepAwake } from 'expo-keep-awake'
import { router } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  ActivityIndicator,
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
import { Banner } from '../components/Banner'
import { Button } from '../components/Button'
import { type Corner, CornerDraggable, savedCorner } from '../components/CornerDraggable'
import { Glass } from '../components/Glass'
import {
  CameraIcon,
  FlipCameraIcon,
  HangUpIcon,
  InviteIcon,
  MicIcon,
  PeopleIcon,
} from '../components/Icons'
import { InvitePanel } from '../components/InvitePanel'
import { Sheet } from '../components/Sheet'
import { STATUS_TEXT, type TileSize, type TileStatus, VideoTile } from '../components/VideoTile'
import { avatarColor, initials } from '../names'
import type { MediaState } from '../protocol'
import { darkTheme as theme, type } from '../theme'
import type { CallState, Person } from './CallSession'
import { layoutCall, type Rect } from './callLayout'
import { describeProblems } from './media'
import { useCallSession } from './useCallSession'

/** Controls fade out after this long during a call, like the iOS call screen. */
const CONTROLS_HIDE_MS = 4_000
const DOUBLE_TAP_MS = 300
const CONTROL_SIZE = 60
const BAR_PADDING = 10

type SheetName = 'people' | 'invite' | null

/** One person's state, in the same words on their tile and in People. */
function statusOf(p: Person): TileStatus {
  if (p.state === 'reconnecting') return 'reconnecting'
  if (p.link === 'failed') return 'failed'
  if (p.link === 'reconnecting') return 'reconnecting'
  if (p.link === 'connecting') return 'connecting'
  return p.videoStalled ? 'paused' : 'live'
}

export default function CallView({ media }: { media: MediaState }) {
  useKeepAwake()
  const { session, state } = useCallSession(media)
  const insets = useSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const [leaving, setLeaving] = useState(false)
  const [sheet, setSheet] = useState<SheetName>(null)
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  /** Tiles switched between fill and fit by a double tap. */
  const [fitToggled, setFitToggled] = useState<ReadonlySet<string>>(new Set())
  /** Where our floating self-view rests, so the other person's name keeps clear of it. */
  const [pipCorner, setPipCorner] = useState<Corner>(savedCorner)

  useEffect(() => {
    if (!state.ended) return
    router.replace({ pathname: '/ended', params: { reason: state.ended, role: state.role ?? '' } })
  }, [state.ended, state.role])

  const isHost = state.role === 'host'
  const self = state.people.find((p) => p.self) ?? null
  const others = state.people.filter((p) => !p.self)
  /** People with a tile: here or reconnecting. People still joining only appear in People. */
  const onStage = state.people.filter((p) => p.state !== 'joining')
  const joining = others.filter((p) => p.state === 'joining')
  const host = state.people.find((p) => p.role === 'host') ?? null
  const max = state.limits?.maxParticipants ?? 6
  const occupied = state.people.length

  // A pin lasts while that person is here and there are 3 or more people.
  // (Someone who leaves and comes back has a new ID, so a stale pin never returns.)
  const pin = pinnedId && onStage.length >= 3 && onStage.some((p) => p.id === pinnedId) ? pinnedId : null
  const solo = state.phase === 'live' && onStage.length <= 1

  // ---------------------------------------------------------------------
  // Controls: hidden during a call until a tap
  // ---------------------------------------------------------------------
  const autoHide =
    state.phase === 'live' &&
    others.some((p) => p.link === 'connected') &&
    sheet === null &&
    state.mediaProblems.length === 0 &&
    !state.switchingCamera
  const [hidden, setHidden] = useState(false)
  const [activity, setActivity] = useState(0)
  const shown = !autoHide || !hidden
  const showControls = useCallback(() => {
    setHidden(false)
    setActivity((n) => n + 1)
  }, [])
  useEffect(() => {
    if (!shown || !autoHide) return
    const timer = setTimeout(() => setHidden(true), CONTROLS_HIDE_MS)
    return () => clearTimeout(timer)
  }, [shown, autoHide, activity])
  const [fade] = useState(() => new Animated.Value(1))
  useEffect(() => {
    Animated.timing(fade, {
      toValue: shown ? 1 : 0,
      duration: shown ? 200 : 300,
      useNativeDriver: true,
    }).start()
  }, [shown, fade])

  // Tap: show or hide the controls. Double tap a tile: fill or fit its video.
  const lastTap = useRef({ at: 0, id: '' })
  const onTileTap = useCallback(
    (id: string, at: number) => {
      if (at - lastTap.current.at < DOUBLE_TAP_MS && lastTap.current.id === id) {
        lastTap.current = { at: 0, id: '' }
        setFitToggled((set) => {
          const next = new Set(set)
          if (!next.delete(id)) next.add(id)
          return next
        })
        return
      }
      lastTap.current = { at, id }
      if (shown && autoHide) setHidden(true)
      else showControls()
    },
    [shown, autoHide, showControls],
  )

  // ---------------------------------------------------------------------
  // Leaving
  // ---------------------------------------------------------------------
  const othersCount = others.length
  const leave = useCallback(() => {
    if (leaving) return
    const go = () => {
      setLeaving(true)
      void session.leave()
    }
    if (isHost && othersCount > 0) {
      Alert.alert('End call for everyone?', 'Everyone in this call will be disconnected. Other calls are not affected.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'End Call', style: 'destructive', onPress: go },
      ])
    } else {
      go()
    }
  }, [leaving, isHost, othersCount, session])

  // Android back button: close a sheet, or ask to leave, rather than drop out of the call.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sheet) setSheet(null)
      else leave()
      return true
    })
    return () => subscription.remove()
  }, [leave, sheet])

  // ---------------------------------------------------------------------
  // Layout
  // ---------------------------------------------------------------------
  const short = height <= 500
  const headerHeight = (short ? 44 : 56) + Math.max(insets.top, short ? 8 : 12)
  const barHeight = CONTROL_SIZE + BAR_PADDING * 2
  const bottomGap = Math.max(insets.bottom, short ? 10 : 20)
  const controlsHeight = barHeight + bottomGap
  const gap = short ? 6 : 8
  const side = Math.max(insets.left, insets.right, short ? 8 : 12)
  const screen: Rect = { x: 0, y: 0, width, height }
  const area: Rect = {
    x: side,
    y: headerHeight,
    width: Math.max(0, width - side * 2),
    height: Math.max(0, height - headerHeight - controlsHeight - gap),
  }
  const selfId = self?.id ?? 'self'
  const ids = state.selfId ? onStage.map((p) => p.id) : [selfId]
  const layout = layoutCall({ ids, selfId, pinnedId: pin, screen, area, gap })

  // Two people: our own camera floats in a corner, 3:4 (4:3 in landscape).
  const landscape = width > height
  const pipShort = Math.round(Math.min(Math.max(Math.min(width, height) * 0.27, 92), 180))
  const pipLong = Math.round((pipShort * 4) / 3)
  const pipBounds = {
    width,
    height,
    top: headerHeight,
    bottom: bottomGap + (shown ? barHeight + 12 : 0),
    left: Math.max(insets.left, 12),
    right: Math.max(insets.right, 12),
  }

  // The other person's name in a two-person call: above the control bar
  // (or the home indicator), and beside our self-view when it rests below.
  const pipWidth = landscape ? pipLong : pipShort
  const besidePip = pipWidth + pipBounds.left + 12
  const pairLabel = {
    left: layout.mode === 'pair' && pipCorner === 'bottom-left' ? besidePip : side + 4,
    right: layout.mode === 'pair' && pipCorner === 'bottom-right' ? besidePip : side + 4,
    bottom: shown ? controlsHeight + 8 : bottomGap + 4,
  }

  // Pin is offered in the same layouts on the tiles and in People.
  const canPin = layout.mode === 'grid' || layout.mode === 'pinned'
  const tile = (p: Person | null, rect: Rect | null, size: TileSize) => {
    const id = p?.id ?? selfId
    const isSelf = !p || p.self
    const stage = layout.mode === 'pair' || (layout.mode === 'pinned' && id === pin)
    // Others' videos on the big stage show the whole picture; grid tiles fill.
    const fill = isSelf ? !fitToggled.has(id) : stage === fitToggled.has(id)
    return (
      <Placed key={id} id={id} rect={rect} onTap={onTileTap}>
        <VideoTile
          id={id}
          style={StyleSheet.absoluteFill}
          stream={isSelf ? state.localStream : p.videoStream}
          label={isSelf ? 'You' : p.label}
          name={(isSelf ? self?.name : p.name) ?? 'You'}
          host={isSelf ? isHost : p.role === 'host'}
          self={isSelf}
          mirror={isSelf && state.facing === 'user'}
          micOff={isSelf ? !state.local.audio : !p.media.audio}
          cameraOff={isSelf ? !state.local.video : !p.media.video}
          status={isSelf ? 'live' : statusOf(p)}
          onRetry={isSelf ? undefined : () => session.retryConnection(p.id)}
          labelInsets={size === 'full' && !isSelf ? pairLabel : undefined}
          statusTop={size === 'full' ? headerHeight + 8 : undefined}
          speaking={state.speaking.has(id)}
          fill={fill}
          size={size}
          overlay={size === 'pip'}
          pinned={pin === id}
          onTogglePin={canPin ? () => setPinnedId(pin === id ? null : id) : undefined}
        />
      </Placed>
    )
  }

  return (
    <View style={styles.root}>
      <StatusBar style="light" hidden={!shown} animated />

      {/* Every tile under one parent with a stable key, so videos never restart on layout changes. */}
      <View style={StyleSheet.absoluteFill}>
        {onStage.length === 0 || !state.selfId
          ? tile(null, screen, 'full')
          : onStage.map((p) => {
              const rect = layout.tiles[p.id]
              if (!rect) return null // pair mode: our floating self-view below
              const size: TileSize =
                layout.mode === 'solo' || layout.mode === 'pair'
                  ? 'full'
                  : layout.thumbnails.includes(p.id)
                    ? 'thumb'
                    : 'grid'
              return tile(p, rect, size)
            })}
      </View>

      {layout.mode === 'pair' && state.selfId && (
        <CornerDraggable
          bounds={pipBounds}
          width={landscape ? pipLong : pipShort}
          height={landscape ? pipShort : pipLong}
          label="Your video"
          onCornerChange={setPipCorner}
        >
          {tile(self, null, 'pip')}
        </CornerDraggable>
      )}

      {layout.mode === 'solo' && state.phase === 'live' && (
        // Below the middle, so our own picture (or initials) stays in view above it.
        <View style={[styles.waiting, { paddingBottom: controlsHeight + 16 }]} pointerEvents="box-none">
          <Glass theme={theme} style={styles.card}>
            <Text style={[type.title, styles.cardTitle]} accessibilityRole="header">
              Waiting for others
            </Text>
            {isHost ? (
              <>
                <Text style={styles.cardText}>Share the link in a group chat or a message.</Text>
                <Button
                  theme={theme}
                  primary
                  title={max - occupied === 1 ? 'Invite 1 more person' : `Invite up to ${Math.max(max - occupied, 1)} more people`}
                  icon={<InviteIcon color="#fff" />}
                  onPress={() => setSheet('invite')}
                />
              </>
            ) : (
              <Text style={styles.cardText}>Others will appear here when they join.</Text>
            )}
          </Glass>
        </View>
      )}

      <Animated.View
        pointerEvents={shown ? 'box-none' : 'none'}
        style={[styles.header, { paddingTop: Math.max(insets.top, short ? 8 : 12), paddingLeft: side, paddingRight: side, opacity: fade }]}
      >
        <Pill
          label={`People: ${occupied || 1} in this call`}
          onPress={() => setSheet('people')}
          disabled={!state.selfId}
          icon={<PeopleIcon color="#fff" />}
          text={String(occupied || 1)}
        />
        {/* Alone, the waiting card has the one Invite button. */}
        {isHost && !solo && (
          <Pill label="Invite" onPress={() => setSheet('invite')} icon={<InviteIcon color="#fff" />} text="Invite" />
        )}
      </Animated.View>

      <StatusBanners
        state={state}
        joining={joining}
        hostReconnecting={!isHost && host?.state === 'reconnecting'}
        top={headerHeight}
        onRetryMedia={() => void session.retryMedia()}
        onDismissMedia={() => session.dismissMediaProblem()}
        showProblems={sheet === null}
      />

      <Animated.View
        pointerEvents={shown ? 'box-none' : 'none'}
        accessibilityElementsHidden={!shown}
        importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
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
            label="Microphone"
            hint={state.local.audio ? 'Mutes your microphone.' : 'Unmutes your microphone.'}
            on={state.local.audio}
            off={!state.local.audio}
            disabled={state.phase === 'starting'}
            onPress={() => {
              showControls()
              void session.toggleAudio()
            }}
          >
            <MicIcon off={!state.local.audio} color={state.local.audio ? '#fff' : '#000'} size={26} />
          </Control>
          <Control
            label="Camera"
            hint={state.local.video ? 'Turns your camera off.' : 'Turns your camera on.'}
            on={state.local.video}
            off={!state.local.video}
            disabled={state.phase === 'starting'}
            onPress={() => {
              showControls()
              void session.toggleVideo()
            }}
          >
            <CameraIcon off={!state.local.video} color={state.local.video ? '#fff' : '#000'} size={26} />
          </Control>
          {state.canFlip && (
            <Control
              label={state.switchingCamera ? 'Switching camera' : 'Switch camera'}
              hint={
                !state.local.video
                  ? 'Turn your camera on to switch cameras.'
                  : `Switches to your ${state.facing === 'user' ? 'back' : 'front'} camera.`
              }
              busy={state.switchingCamera}
              disabled={!state.local.video || state.switchingCamera}
              onPress={() => {
                showControls()
                void session.flipCamera()
              }}
            >
              {state.switchingCamera ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <FlipCameraIcon color="#fff" size={26} />
              )}
            </Control>
          )}
          <Control label={isHost ? 'End call' : 'Leave call'} leave disabled={leaving} onPress={leave}>
            <HangUpIcon color="#fff" size={32} />
          </Control>
        </Glass>
      </Animated.View>

      <Sheet open={sheet === 'people'} onClose={() => setSheet(null)} title={`People (${occupied})`}>
        <PeopleList
          people={state.people}
          speaking={state.speaking}
          pin={pin}
          canPin={canPin}
          statusOf={statusOf}
          onRetry={(id) => session.retryConnection(id)}
          onPin={(id) => {
            setPinnedId(pin === id ? null : id)
            setSheet(null)
          }}
        />
        {isHost && (
          <Button theme={theme} title="Invite People" icon={<InviteIcon color={theme.blue} />} onPress={() => setSheet('invite')} />
        )}
      </Sheet>

      {isHost && (
        <Sheet open={sheet === 'invite'} onClose={() => setSheet(null)} title="Invite People" anchor="center">
          <InvitePanel occupied={occupied} max={max} />
        </Sheet>
      )}
    </View>
  )
}

/** A tile's place on screen (left/top: Android video follows layout, not transforms). */
function Placed({
  id,
  rect,
  onTap,
  children,
}: {
  id: string
  rect: Rect | null
  onTap: (id: string, at: number) => void
  children: ReactNode
}) {
  return (
    <Pressable
      onPress={(event) => onTap(id, event.nativeEvent.timestamp)}
      accessibilityHint="Double tap to fill or fit the video."
      style={
        rect
          ? { position: 'absolute', left: rect.x, top: rect.y, width: rect.width, height: rect.height }
          : StyleSheet.absoluteFill
      }
    >
      {children}
    </Pressable>
  )
}

function Pill({
  label,
  text,
  icon,
  onPress,
  disabled,
}: {
  label: string
  text: string
  icon: ReactNode
  onPress: () => void
  disabled?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [pressed && { opacity: 0.7 }]}
    >
      <Glass theme={theme} style={styles.pill}>
        {icon}
        <Text style={styles.pillText}>{text}</Text>
      </Glass>
    </Pressable>
  )
}

/**
 * A round control. With `on`, it is a switch (Microphone, Camera): screen
 * readers say "on" or "off" instead of an ambiguous "selected".
 */
function Control({
  label,
  hint,
  on,
  off,
  busy,
  leave,
  disabled,
  onPress,
  children,
}: {
  label: string
  hint?: string
  on?: boolean
  off?: boolean
  busy?: boolean
  leave?: boolean
  disabled?: boolean
  onPress: () => void
  children: ReactNode
}) {
  const isSwitch = on !== undefined
  return (
    <Pressable
      accessibilityRole={isSwitch ? 'switch' : 'button'}
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={isSwitch ? { disabled, checked: on } : { disabled, busy }}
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

function PeopleList({
  people,
  speaking,
  pin,
  canPin,
  statusOf,
  onRetry,
  onPin,
}: {
  people: Person[]
  speaking: ReadonlySet<string>
  pin: string | null
  canPin: boolean
  statusOf: (p: Person) => TileStatus
  onRetry: (id: string) => void
  onPin: (id: string) => void
}) {
  return (
    <View style={styles.people}>
      {people.map((p) => {
        // The same words as on their tile.
        const tileStatus = p.self || p.state === 'joining' ? 'live' : statusOf(p)
        const failed = tileStatus === 'failed'
        const status =
          p.state === 'joining'
            ? 'Joining…'
            : tileStatus !== 'live' && tileStatus !== 'paused'
              ? STATUS_TEXT[tileStatus]
              : speaking.has(p.id)
                ? 'Speaking'
                : null
        return (
          <View key={p.id} style={styles.person}>
            <View style={[styles.personAvatar, { backgroundColor: avatarColor(p.id) }]}>
              <Text style={styles.personInitials}>{initials(p.name)}</Text>
            </View>
            <View style={styles.personText}>
              <View style={styles.personNameRow}>
                <Text style={styles.personName} numberOfLines={1}>
                  {p.label}
                  {p.self && <Text style={styles.you}> (You)</Text>}
                </Text>
                {p.role === 'host' && (
                  <View style={styles.hostBadge}>
                    <Text style={styles.hostText}>HOST</Text>
                  </View>
                )}
              </View>
              {status && <Text style={[styles.personStatus, failed && { color: theme.red }]}>{status}</Text>}
            </View>
            <View style={styles.personMedia}>
              <View accessible accessibilityLabel={p.media.audio ? 'Microphone on' : 'Muted'}>
                <MicIcon off={!p.media.audio} color={p.media.audio ? theme.label2 : theme.red} size={18} />
              </View>
              <View accessible accessibilityLabel={p.media.video ? 'Camera on' : 'Camera off'}>
                <CameraIcon off={!p.media.video} color={p.media.video ? theme.label2 : theme.red} size={18} />
              </View>
            </View>
            {failed && (
              <Pressable
                onPress={() => onRetry(p.id)}
                accessibilityRole="button"
                accessibilityLabel={`Retry connection to ${p.label}`}
                style={({ pressed }) => [styles.pinButton, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.pinText}>Retry</Text>
              </Pressable>
            )}
            {canPin && p.state !== 'joining' && (
              <Pressable
                onPress={() => onPin(p.id)}
                accessibilityRole="button"
                accessibilityLabel={`${pin === p.id ? 'Unpin' : 'Pin'} ${p.label}`}
                accessibilityState={{ selected: pin === p.id }}
                style={({ pressed }) => [styles.pinButton, pressed && { opacity: 0.7 }]}
                hitSlop={6}
              >
                <Text style={styles.pinText}>{pin === p.id ? 'Unpin' : 'Pin'}</Text>
              </Pressable>
            )}
          </View>
        )
      })}
    </View>
  )
}

function StatusBanners({
  state,
  joining,
  hostReconnecting,
  top,
  onRetryMedia,
  onDismissMedia,
  showProblems,
}: {
  state: CallState
  joining: Person[]
  hostReconnecting: boolean
  top: number
  onRetryMedia: () => void
  onDismissMedia: () => void
  /** Not while a sheet covers the screen (it would sit under it). */
  showProblems: boolean
}) {
  let text: string | null = null
  if (state.phase === 'starting') text = 'Starting your camera…'
  else if (state.phase === 'connecting') text = 'Joining the call…'
  else if (state.phase === 'reconnecting') text = 'Connection lost. Reconnecting…'
  else if (hostReconnecting) text = 'Host is reconnecting…'
  else if (joining.length === 1) text = `${joining[0].label} is joining…`
  else if (joining.length > 1) text = `${joining.length} people are joining…`
  else if (state.switchingCamera) text = 'Switching camera…'

  // Brief "Alex joined" / "Alex left" notices, also read out by screen readers.
  const [dismissed, setDismissed] = useState(0)
  const announcement = state.announcement
  const notice = announcement && announcement.id !== dismissed ? announcement : null
  useEffect(() => {
    if (!announcement) return
    AccessibilityInfo.announceForAccessibility(announcement.text)
    const timer = setTimeout(() => setDismissed(announcement.id), 3_000)
    return () => clearTimeout(timer)
  }, [announcement])

  const problems = showProblems ? state.mediaProblems : []
  const denied = problems.some((p) => p.kind === 'denied')
  const retryable = problems.some((p) => p.kind !== 'denied')
  return (
    <View style={[styles.banners, { top }]} pointerEvents="box-none">
      {text && <Banner text={text} busy />}
      {state.degraded > 0 && state.phase === 'live' && (
        <Banner
          text={
            state.degraded === 2
              ? 'Weak connection: your video is paused for some people so they can still hear you.'
              : 'Weak connection: video quality is reduced to keep audio clear.'
          }
        />
      )}
      {problems.length > 0 && (
        <Glass theme={theme} style={styles.problem}>
          <Text style={styles.problemText} accessibilityRole="alert">
            {describeProblems(problems)}
          </Text>
          <View style={styles.problemActions}>
            {denied && (
              <ProblemAction label="Open Settings" onPress={() => void Linking.openSettings()} />
            )}
            {retryable && (
              <ProblemAction label={problems.length > 1 && !denied ? 'Try Both Again' : 'Try Again'} onPress={onRetryMedia} />
            )}
            <ProblemAction label="Dismiss" onPress={onDismissMedia} />
          </View>
        </Glass>
      )}
      {notice && <Banner key={notice.id} text={notice.text} />}
    </View>
  )
}

function ProblemAction({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.problemButton, pressed && { opacity: 0.7 }]}
    >
      <Text style={styles.problemAction}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  header: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  pillText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  banners: { position: 'absolute', left: 12, right: 12, alignItems: 'center', gap: 8 },
  problem: { borderRadius: 18, paddingHorizontal: 16, paddingVertical: 12, gap: 8, maxWidth: 480 },
  problemText: { color: theme.label, fontSize: 15, textAlign: 'center' },
  problemActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 8 },
  problemButton: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center' },
  problemAction: { color: theme.blue, fontSize: 15, fontWeight: '600' },
  waiting: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'flex-end',
    alignItems: 'center',
    padding: 20,
  },
  card: { width: '100%', maxWidth: 400, borderRadius: 30, padding: 22, gap: 14 },
  cardTitle: { color: theme.label, textAlign: 'center' },
  cardText: { ...type.subhead, color: theme.label2, textAlign: 'center' },
  controlsWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  controls: { flexDirection: 'row', gap: 14, padding: BAR_PADDING, borderRadius: 999 },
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
  people: { gap: 4 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  personAvatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  personInitials: { color: '#fff', fontSize: 15, fontWeight: '600' },
  personText: { flex: 1, minWidth: 0 },
  personNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  personName: { color: theme.label, fontSize: 16, fontWeight: '600', flexShrink: 1 },
  you: { color: theme.label2, fontWeight: '400' },
  personStatus: { color: theme.label2, fontSize: 13 },
  personMedia: { flexDirection: 'row', gap: 8 },
  pinButton: {
    minWidth: 60,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.fill,
  },
  pinText: { color: theme.blue, fontSize: 14, fontWeight: '600' },
  hostBadge: { backgroundColor: 'rgba(255,255,255,0.85)', borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1 },
  hostText: { color: '#000', fontSize: 10, fontWeight: '700', letterSpacing: 0.4 },
})
