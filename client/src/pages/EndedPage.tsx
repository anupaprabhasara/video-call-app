import { Link, useSearchParams } from 'react-router'
import type { EndReason } from '../call/CallSession.ts'
import { Card } from '../components/Card.tsx'

const MESSAGES: Record<EndReason, { title: string; text: string }> = {
  left: { title: 'You left the call', text: 'Thanks for calling.' },
  'host-ended': { title: 'The call has ended', text: 'The host ended the call.' },
  replaced: {
    title: 'Call opened in another tab',
    text: 'This call is now running in another tab or window.',
  },
  removed: {
    title: 'You’re no longer in this call',
    text: 'Your connection was gone for too long, or the call has ended.',
  },
}

export function EndedPage() {
  const [params] = useSearchParams()
  const message = MESSAGES[params.get('reason') as EndReason] ?? MESSAGES.removed
  // The start page is the host's login: guests have nothing to do there.
  const isGuest = params.get('role') === 'guest'

  return (
    <Card title={message.title}>
      <p>{message.text}</p>
      {isGuest ? (
        <p className="hint">You can close this page. To call again, ask the host for a new link.</p>
      ) : (
        <Link className="button" to="/">
          Back to start
        </Link>
      )}
    </Card>
  )
}
