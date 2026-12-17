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

  return (
    <Card title={message.title}>
      <p>{message.text}</p>
      <Link className="button" to="/">
        Back to start
      </Link>
    </Card>
  )
}
