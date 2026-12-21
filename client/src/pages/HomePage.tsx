import { type FormEvent, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { api, errorCode, newRequestId } from '../api.ts'
import { usePreview } from '../call/usePreview.ts'
import { Card, Loading } from '../components/Card.tsx'
import { ChevronIcon } from '../components/Icons.tsx'
import { MediaPreview } from '../components/MediaPreview.tsx'
import { NameField } from '../components/NameField.tsx'
import { nameProblem, normalizeDisplayName } from '../names.ts'
import { savedName, sessionToken } from '../session.ts'
import { useLoad } from '../useLoad.ts'

/** Start screen: a host starts a new private call; guests can paste an invite link. */
export function HomePage() {
  // Retrying re-mounts the content (new key), which fetches the session again.
  const [attempt, setAttempt] = useState(0)
  return <Home key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function Home({ onRetry }: { onRetry: () => void }) {
  const session = useLoad(api.session)
  // Every call filled up between loading the page and submitting the form.
  const [roomsFull, setRoomsFull] = useState(false)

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
  const max = session.data.limits?.maxRooms ?? 3
  const full = roomsFull || !session.data.newCallAvailable

  return (
    <Card title="Video Call">
      {full ? (
        <>
          <p role="status">All {numberWord(max)} calls are in use. Try again shortly.</p>
          <button type="button" className="button primary" onClick={onRetry}>
            Check Again
          </button>
        </>
      ) : (
        <StartForm onRoomsFull={() => setRoomsFull(true)} />
      )}
      <InviteLinkEntry />
    </Card>
  )
}

const numberWord = (n: number) => ['zero', 'one', 'two', 'three', 'four', 'five'][n] ?? String(n)

function StartForm({ onRoomsFull }: { onRoomsFull: () => void }) {
  const navigate = useNavigate()
  const preview = usePreview()
  const [name, setName] = useState(savedName.get)
  const [password, setPassword] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showDevices, setShowDevices] = useState(false)
  /** One ID per attempt: a retry of the same attempt never starts a second call. */
  const attempt = useRef<{ id: string; cancelled: boolean } | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const problem = nameProblem(name)
    setNameError(problem)
    if (problem) return
    setError(null)
    setBusy(true)
    const current = { id: newRequestId(), cancelled: false }
    attempt.current = current

    // Devices first (only what is switched on): nothing is reserved while the browser asks.
    if (!(await preview.ensure())) {
      setShowDevices(true)
      setBusy(false)
      return
    }
    if (current.cancelled) return
    const displayName = normalizeDisplayName(name)!
    try {
      const auth = await api.login({ password, displayName, requestId: current.id, media: preview.choice })
      if (current.cancelled) {
        // Cancelled while the server was answering: give the call back at once.
        void api.release(auth.token)
        return
      }
      sessionToken.set(auth.token)
      savedName.set(displayName)
      preview.handOff()
      void navigate('/call')
    } catch (e) {
      if (current.cancelled) return
      const code = errorCode(e)
      setBusy(false)
      if (code === 'rooms_full') return onRoomsFull()
      if (code === 'invalid_name') return setNameError('Use letters, numbers or emoji.')
      setError(
        code === 'invalid_password'
          ? 'Wrong password.'
          : code === 'too_many_attempts'
            ? 'Too many attempts. Please wait a few minutes.'
            : code === 'network_error'
              ? 'Can’t reach the server. Check your connection and try again.'
              : code === 'upgrade_required'
                ? 'This page is out of date. Reload it to continue.'
                : 'Something went wrong. Please try again.',
      )
    }
  }

  function cancel() {
    if (attempt.current) attempt.current.cancelled = true
    setBusy(false)
  }

  return (
    <form onSubmit={submit} className="form" noValidate>
      <p className="lead">Start a private call, then share one link with up to five people.</p>
      <NameField value={name} onChange={(v) => (setName(v), setNameError(null))} error={nameError} />
      <label htmlFor="password">Host password</label>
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

      <button
        type="button"
        className="disclosure"
        aria-expanded={showDevices}
        aria-controls="device-preview"
        onClick={() => setShowDevices((v) => !v)}
      >
        <span>
          Camera and mic
          <span className="disclosure-value">
            {preview.choice.audio ? 'Mic on' : 'Muted'} · {preview.choice.video ? 'Camera on' : 'Camera off'}
          </span>
        </span>
        <ChevronIcon open={showDevices} />
      </button>
      <div id="device-preview" hidden={!showDevices}>
        {showDevices && <MediaPreview preview={preview} name={name} />}
      </div>

      <button type="submit" className="button primary" disabled={busy || !password}>
        {busy ? (
          <>
            <span className="spinner small light" aria-hidden="true" /> Starting call…
          </>
        ) : (
          'Start Call'
        )}
      </button>
      {busy && (
        <button type="button" className="link-button cancel" onClick={cancel}>
          Cancel
        </button>
      )}
    </form>
  )
}

/** Guests: paste the invite link (or its token) if it did not open by itself. */
function InviteLinkEntry() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState(false)

  function go(event: FormEvent) {
    event.preventDefault()
    const value = text.trim()
    const match = /\/join\/([^/?#\s]+)/.exec(value)
    const token = match ? decodeURIComponent(match[1]) : value
    if (!/^[\w-]{8,200}$/.test(token)) return setError(true)
    void navigate(`/join/${encodeURIComponent(token)}`)
  }

  if (!open) {
    return (
      <p className="hint invite-entry">
        <button type="button" className="link-button" onClick={() => setOpen(true)}>
          Have an invite link?
        </button>
      </p>
    )
  }
  return (
    <form className="form invite-entry" onSubmit={go}>
      <label htmlFor="invite-link">Invite link</label>
      <input
        id="invite-link"
        type="url"
        inputMode="url"
        placeholder="https://…/join/…"
        value={text}
        onChange={(e) => (setText(e.target.value), setError(false))}
        aria-invalid={error || undefined}
        autoFocus
      />
      {error && (
        <p className="error" role="alert">
          That doesn’t look like an invite link.
        </p>
      )}
      <button type="submit" className="button" disabled={!text.trim()}>
        Open Invite
      </button>
    </form>
  )
}
