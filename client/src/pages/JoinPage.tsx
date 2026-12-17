import { useCallback, useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { api, ApiRequestError } from '../api.ts'
import { Card, Loading } from '../components/Card.tsx'
import { useLoad } from '../useLoad.ts'

type View = 'in-call' | 'ready' | 'used' | 'invalid' | 'unreachable'

/** Landing page for an invite link: /join/:token */
export function JoinPage() {
  // Retrying re-mounts the content (new key), which checks the invite again.
  const [attempt, setAttempt] = useState(0)
  return <Join key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function Join({ onRetry }: { onRetry: () => void }) {
  const { token = '' } = useParams()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  /** Set when joining fails, e.g. the link was used while this page was open. */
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
      void navigate('/call', { replace: true })
    } catch (e) {
      const code = e instanceof ApiRequestError ? e.code : 'unknown'
      setJoinFailure(
        code === 'capacity_full' ? 'used' : code === 'invalid_invite' ? 'invalid' : 'unreachable',
      )
      setBusy(false)
    }
  }

  if (loaded.status === 'loading') return <Loading />
  const view = joinFailure ?? (loaded.status === 'done' ? loaded.data : 'unreachable')

  switch (view) {
    case 'in-call':
      return <Navigate to="/call" replace />
    case 'ready':
      return (
        <Card title="You’re invited to a video call">
          <p>Your browser will ask to use your camera and microphone.</p>
          <button type="button" className="button primary" onClick={join} disabled={busy}>
            {busy ? 'Joining…' : 'Join call'}
          </button>
        </Card>
      )
    case 'used':
      return (
        <Card title="Capacity full">
          <p>This invite link has already been used. Each link works only once.</p>
          <p className="hint">Ask the host to send you a new link.</p>
        </Card>
      )
    case 'invalid':
      return (
        <Card title="Invite link not valid">
          <p>This link has expired or is no longer valid.</p>
          <p className="hint">Ask the host to send you a new link.</p>
        </Card>
      )
    case 'unreachable':
      return (
        <Card title="Can’t reach the server">
          <p>Check your connection and try again.</p>
          <button type="button" className="button primary" onClick={onRetry}>
            Try again
          </button>
        </Card>
      )
  }
}
