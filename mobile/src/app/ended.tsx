import { router, useLocalSearchParams } from 'expo-router'
import type { EndReason } from '../call/CallSession'
import { Button } from '../components/Button'
import { Body, Card } from '../components/Page'
import { useTheme } from '../theme'

const MESSAGES: Record<EndReason, { title: string; text: string }> = {
  left: { title: 'You left the call', text: 'Thanks for calling.' },
  'host-ended': { title: 'The call has ended', text: 'The host ended the call for everyone.' },
  'host-timeout': {
    title: 'The call has ended',
    text: 'The host lost their connection and did not come back in time.',
  },
  replaced: {
    title: 'Call opened elsewhere',
    text: 'This call is now running on another device or in a browser.',
  },
  removed: {
    title: 'You’re no longer in this call',
    text: 'Your connection was gone for too long, or the call has ended.',
  },
  unsupported: {
    title: 'Update needed',
    text: 'This version of the app can’t join calls anymore. Update it to continue.',
  },
}

export default function Ended() {
  const theme = useTheme()
  const { reason, role } = useLocalSearchParams<{ reason?: string; role?: string }>()
  const message = MESSAGES[reason as EndReason] ?? MESSAGES.removed

  return (
    <Card title={message.title}>
      <Body>{message.text}</Body>
      {role === 'guest' && reason !== 'replaced' && <Body hint>To join again, ask the host for the link.</Body>}
      <Button theme={theme} title="Back to Home" onPress={() => router.replace('/')} />
    </Card>
  )
}
