// Invite link: https://…/join/<token> (opened in the app) or a pasted link.
// The check is read-only: it never takes a place and never asks for the camera.
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { lazy, Suspense, useCallback, useState } from 'react'
import { ActivityIndicator } from 'react-native'
import { api, type ErrorCode } from '../../api'
import { webrtcAvailable } from '../../call/webrtcAvailable'
import { Button } from '../../components/Button'
import { Body, Card, Loading } from '../../components/Page'
import type { InviteCheckResponse } from '../../protocol'
import { useTheme } from '../../theme'
import { useLoad } from '../../useLoad'

// Loaded on demand: its camera preview needs react-native-webrtc (missing in Expo Go).
const JoinForm = lazy(() => import('../../screens/JoinForm'))

type View =
  | { kind: 'ready' }
  | { kind: 'same-call' }
  | { kind: 'other-call' }
  | { kind: 'full'; max: number }
  | { kind: 'host-away' }
  | { kind: 'invalid' }
  | { kind: 'outdated' }
  | { kind: 'unreachable' }

function viewOf(check: InviteCheckResponse, inCall: boolean): View {
  const max = check.limits?.maxParticipants ?? 6
  if (inCall) return check.sameRoom ? { kind: 'same-call' } : { kind: 'other-call' }
  if (check.valid) return { kind: 'ready' }
  switch (check.reason) {
    case 'room_full':
      return { kind: 'full', max }
    case 'host_reconnecting':
      return { kind: 'host-away' }
    case 'upgrade_required':
      return { kind: 'outdated' }
    default:
      return { kind: 'invalid' }
  }
}

export default function Join() {
  // Retrying re-mounts the content (new key), which checks the invite again.
  const [attempt, setAttempt] = useState(0)
  return <JoinContent key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function JoinContent({ onRetry }: { onRetry: () => void }) {
  const theme = useTheme()
  const { token = '' } = useLocalSearchParams<{ token: string }>()
  const check = useCallback(async (): Promise<View> => {
    const session = await api.session()
    return viewOf(await api.checkInvite(token), session.role !== null)
  }, [token])
  const loaded = useLoad(check)
  /** A join attempt failed: show that instead of the form. */
  const [failure, setFailure] = useState<View | null>(null)

  if (loaded.status === 'loading') return <Loading />
  const view = failure ?? (loaded.status === 'done' ? loaded.data : { kind: 'unreachable' as const })
  const max = loaded.status === 'done' && loaded.data.kind === 'full' ? loaded.data.max : 6
  const back = <Button theme={theme} title="Back to Home" onPress={() => router.replace('/')} />

  const failed = (code: ErrorCode): boolean => {
    const next: View | null =
      code === 'room_full'
        ? { kind: 'full', max }
        : code === 'invalid_invite'
          ? { kind: 'invalid' }
          : code === 'host_reconnecting'
            ? { kind: 'host-away' }
            : code === 'already_in_call'
              ? { kind: 'other-call' }
              : code === 'upgrade_required'
                ? { kind: 'outdated' }
                : null
    if (next) setFailure(next)
    return next !== null
  }

  switch (view.kind) {
    case 'ready':
      return (
        <Card title="Join Call">
          {webrtcAvailable ? (
            <Suspense fallback={<ActivityIndicator color={theme.label2} />}>
              <JoinForm theme={theme} token={token} onFailure={failed} />
            </Suspense>
          ) : (
            <Body>Calls need the installed app. Expo Go can’t make video calls.</Body>
          )}
        </Card>
      )
    case 'same-call':
      return <Redirect href="/call" />
    case 'other-call':
      return (
        <Card title="You’re already in a call">
          <Body>Leave your current call before joining another one. Your current call is still running.</Body>
          <Button theme={theme} primary title="Return to Call" onPress={() => router.replace('/call')} />
        </Card>
      )
    case 'full':
      return (
        <Card title="This call is full">
          <Body>Up to {view.max} people can join. You can try again when someone leaves.</Body>
          <Button theme={theme} primary title="Retry" onPress={onRetry} />
          {back}
        </Card>
      )
    case 'host-away':
      return (
        <Card title="Host is reconnecting">
          <Body>New people can join once the host is back. This usually takes a few seconds.</Body>
          <Button theme={theme} primary title="Retry" onPress={onRetry} />
          {back}
        </Card>
      )
    case 'invalid':
      return (
        <Card title="Link not valid">
          <Body>This link is no longer valid. Ask the host for a new link.</Body>
          {back}
        </Card>
      )
    case 'outdated':
      return (
        <Card title="Update needed">
          <Body>This version of the app is out of date. Update it to join the call.</Body>
          {back}
        </Card>
      )
    case 'unreachable':
      return (
        <Card title="Can’t reach the server">
          <Body>Check your connection and try again.</Body>
          <Button theme={theme} primary title="Try Again" onPress={onRetry} />
        </Card>
      )
  }
}
