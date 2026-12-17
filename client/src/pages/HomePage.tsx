import { type FormEvent, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { api, ApiRequestError } from '../api.ts'
import { Card, Loading } from '../components/Card.tsx'
import { useLoad } from '../useLoad.ts'

/** Landing page: host login when the site is free, "capacity full" otherwise. */
export function HomePage() {
  // Retrying re-mounts the content (new key), which fetches the session again.
  const [attempt, setAttempt] = useState(0)
  return <Home key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function Home({ onRetry }: { onRetry: () => void }) {
  const session = useLoad(api.session)
  // Someone else logged in between loading the page and submitting the form.
  const [lostRace, setLostRace] = useState(false)

  if (session.status === 'loading') return <Loading />
  if (session.status === 'error') {
    return (
      <Card title="Can’t reach the server">
        <p>Check your connection and try again.</p>
        <button type="button" className="button primary" onClick={onRetry}>
          Try again
        </button>
      </Card>
    )
  }
  if (session.data.role) return <Navigate to="/call" replace />
  if (!session.data.hostSlotFree || lostRace) return <CapacityFull onRetry={onRetry} />
  return <LoginForm onCapacityFull={() => setLostRace(true)} />
}

function CapacityFull({ onRetry }: { onRetry: () => void }) {
  return (
    <Card title="Capacity full">
      <p>Someone is already using this site, and only one call can run at a time.</p>
      <p className="hint">If you were invited, open the invite link you received.</p>
      <button type="button" className="button" onClick={onRetry}>
        Check again
      </button>
    </Card>
  )
}

function LoginForm({ onCapacityFull }: { onCapacityFull: () => void }) {
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.login(password)
      void navigate('/call')
    } catch (e) {
      const code = e instanceof ApiRequestError ? e.code : 'unknown'
      if (code === 'capacity_full') return onCapacityFull()
      setError(
        code === 'invalid_password'
          ? 'Wrong password.'
          : code === 'too_many_attempts'
            ? 'Too many attempts. Please wait a few minutes.'
            : 'Something went wrong. Please try again.',
      )
      setBusy(false)
    }
  }

  return (
    <Card title="Video Call">
      <p>Log in to start a call, then invite one person with a link.</p>
      <form onSubmit={submit} className="form">
        <label htmlFor="password">Password</label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value)
            setError(null)
          }}
          required
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="button primary" disabled={busy || !password}>
          {busy ? 'Logging in…' : 'Log in'}
        </button>
      </form>
    </Card>
  )
}
