import { Link, useSearchParams } from 'react-router'
import type { EndReason } from '../call/CallSession.ts'
import { Card } from '../components/Card.tsx'

const MESSAGES: Record<EndReason, { title: string; text: string }> = {
  left: { title: 'You left the call', text: 'Thanks for calling.' },
  'host-ended': { title: 'The call has ended', text: 'The host ended the call for everyone.' },
  'host-timeout': {
    title: 'The call has ended',
    text: 'The host lost their connection and did not come back in time.',
  },
  replaced: {
    title: 'This call moved to another tab',
    text: 'The call is now running in another tab or window. You can close this one.',
  },
  removed: {
    title: 'You’re no longer in this call',
    text: 'Your connection was gone for too long, or the server restarted.',
  },
  unsupported: {
    title: 'Update needed',
    text: 'This page is out of date. Reload it, then start or join the call again.',
  },
}

export function EndedPage() {
  const [params] = useSearchParams()
  const reason = (params.get('reason') as EndReason) ?? 'removed'
  const message = MESSAGES[reason] ?? MESSAGES.removed
  const isGuest = params.get('role') === 'guest'

  return (
    <Card title={message.title}>
      <p>{message.text}</p>
      {reason !== 'replaced' && reason !== 'left' && (
        <p className="hint">
          {isGuest ? 'To join again, ask the host for a new link.' : 'You can start a new call from the home screen.'}
        </p>
      )}
      <Link className="button primary" to="/">
        Back to Home
      </Link>
    </Card>
  )
}
