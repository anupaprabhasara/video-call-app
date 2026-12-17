// Invite link: https://call.anupa.lk/join/<token> (opened in the app) or a pasted link.
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { useCallback, useState } from 'react'
import { api, errorCode } from '../../api'
import { Button } from '../../components/Button'
import { Body, Card, Loading } from '../../components/Page'
import { useTheme } from '../../theme'
import { useLoad } from '../../useLoad'

type View = 'in-call' | 'ready' | 'used' | 'invalid' | 'unreachable'

export default function Join() {
  // Retrying re-mounts the content (new key), which checks the invite again.
  const [attempt, setAttempt] = useState(0)
  return <JoinContent key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function JoinContent({ onRetry }: { onRetry: () => void }) {
  const theme = useTheme()
  const { token = '' } = useLocalSearchParams<{ token: string }>()
  const [busy, setBusy] = useState(false)
  /** Set when joining fails, e.g. the link was used while this screen was open. */
  const [joinFailure, setJoinFailure] = useState<View | null>(null)

  const checkInvite = useCallback(async (): Promise<View> => {
    const session = await api.session()
    if (session.role) return 'in-call'
    const invite = await api.checkInvite(token)
    if (invite.valid) return 'ready'
    return invite.reason === 'capacity_full' ? 'used' : 'invalid'
  }, [token])
  const loaded = useLoad(checkInvite)

  async function join() {
    setBusy(true)
    try {
      await api.join(token)
      router.replace('/call')
    } catch (e) {
      const code = errorCode(e)
      setJoinFailure(
        code === 'capacity_full' ? 'used' : code === 'invalid_invite' ? 'invalid' : 'unreachable',
      )
      setBusy(false)
    }
  }

  const home = <Button theme={theme} title="Back to start" onPress={() => router.replace('/')} />

  if (loaded.status === 'loading') return <Loading />
  const view = joinFailure ?? (loaded.status === 'done' ? loaded.data : 'unreachable')

  switch (view) {
    case 'in-call':
      return <Redirect href="/call" />
    case 'ready':
      return (
        <Card title="You’re invited to a video call">
          <Body>Video Call will ask to use your camera and microphone.</Body>
          <Button
            theme={theme}
            primary
            title={busy ? 'Joining…' : 'Join call'}
            busy={busy}
            onPress={join}
          />
        </Card>
      )
    case 'used':
      return (
        <Card title="Capacity full">
          <Body>This invite link has already been used. Each link works only once.</Body>
          <Body hint>Ask the host to send you a new link.</Body>
          {home}
        </Card>
      )
    case 'invalid':
      return (
        <Card title="Invite link not valid">
          <Body>This link has expired or is no longer valid.</Body>
          <Body hint>Ask the host to send you a new link.</Body>
          {home}
        </Card>
      )
    case 'unreachable':
      return (
        <Card title="Can’t reach the server">
          <Body>Check your connection and try again.</Body>
          <Button theme={theme} primary title="Try again" onPress={onRetry} />
        </Card>
      )
  }
}
