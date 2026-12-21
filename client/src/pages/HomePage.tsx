import { type FormEvent, type KeyboardEvent, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { api, errorCode, newRequestId } from '../api.ts'
import { describeProblems } from '../call/media.ts'
import { usePreview } from '../call/usePreview.ts'
import { Card, Loading } from '../components/Card.tsx'
import { DeviceRow, DeviceSetupSheet } from '../components/MediaPreview.tsx'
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
  /** Host and guest are two separate views; switching keeps what was typed in each. */
  const [view, setView] = useState<'host' | 'join'>('host')
  const inviteButton = useRef<HTMLButtonElement>(null)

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

  function backToHost() {
    setView('host')
    requestAnimationFrame(() => inviteButton.current?.focus())
  }

  return (
    <Card title={view === 'host' ? 'Video Call' : 'Join a Call'}>
      {/* Kept mounted while the guest view shows, so the name and password stay. */}
      <div hidden={view !== 'host'}>
        {full ? (
          <div className="form">
            <p role="status" className="lead">
              All {numberWord(max)} calls are in use, so a new call can’t start right now. You can still join a call
              with an invite link.
            </p>
            <button type="button" className="button primary" onClick={onRetry}>
              Check Again
            </button>
          </div>
        ) : (
          <StartForm onRoomsFull={() => setRoomsFull(true)} />
        )}
        <p className="hint invite-entry">
          <button ref={inviteButton} type="button" className="link-button" onClick={() => setView('join')}>
            Have an invite link?
          </button>
        </p>
      </div>
      {view === 'join' && <InviteLinkEntry onBack={backToHost} />}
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
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [setupOpen, setSetupOpen] = useState(false)
  /** A device failed when starting: explained here, and pressing again starts without it. */
  const [deviceNote, setDeviceNote] = useState(false)
  /** One ID per attempt: a retry of the same attempt never starts a second call. */
  const attempt = useRef<{ id: string; cancelled: boolean } | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const problem = nameProblem(name)
    setNameError(problem)
    if (problem) return document.getElementById('display-name')?.focus()
    if (!password) {
      setPasswordError('Enter the host password.')
      return passwordRef.current?.focus()
    }
    setError(null)
    setBusy(true)
    const current = { id: newRequestId(), cancelled: false }
    attempt.current = current

    // Devices first (only what is switched on): nothing is reserved while the browser asks.
    const ready = await preview.ensure()
    if (current.cancelled) return
    if (!ready) {
      setDeviceNote(true)
      setBusy(false)
      return
    }
    const displayName = normalizeDisplayName(name)!
    try {
      const auth = await api.login({ password, displayName, requestId: current.id, media: preview.joinMedia })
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
      if (code === 'invalid_password') {
        setPasswordError('Wrong password.')
        return passwordRef.current?.focus()
      }
      setError(
        code === 'too_many_attempts'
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
    // A permission request still open: whatever it opens later is stopped, not left running.
    if (preview.pending) preview.release()
    setBusy(false)
  }

  return (
    <form onSubmit={submit} className="form" noValidate>
      <p className="lead">Start a private call, then share one link with up to five people.</p>
      <NameField value={name} onChange={(v) => (setName(v), setNameError(null))} error={nameError} />
      <label htmlFor="password">Host password</label>
      <input
        ref={passwordRef}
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
          setPasswordError(null)
          setError(null)
        }}
        aria-invalid={passwordError ? true : undefined}
        aria-describedby={passwordError ? 'password-error' : undefined}
        required
      />
      {passwordError && (
        <p id="password-error" className="error" role="alert">
          {passwordError}
        </p>
      )}

      <DeviceRow preview={preview} onOpen={() => setSetupOpen(true)} />
      {deviceNote && preview.problems.length > 0 && !busy && (
        <p className="error" role="alert">
          {describeProblems(preview.problems)} Press Start Call again to start without it.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <button type="submit" className="button primary" aria-disabled={busy || undefined}>
        {busy ? (
          <>
            <span className="spinner small light" aria-hidden="true" />{' '}
            {preview.pending ? 'Waiting for permission…' : 'Starting call…'}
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
      <DeviceSetupSheet preview={preview} open={setupOpen} onClose={() => setSetupOpen(false)} />
    </form>
  )
}

/** Guests: paste the invite link (or its token) if it did not open by itself. */
function InviteLinkEntry({ onBack }: { onBack: () => void }) {
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const [error, setError] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  function go(event: FormEvent) {
    event.preventDefault()
    const value = text.trim()
    const match = /\/join\/([^/?#\s]+)/.exec(value)
    const token = match ? decodeURIComponent(match[1]) : value
    if (!/^[\w-]{8,200}$/.test(token)) {
      setError(true)
      inputRef.current?.focus()
      return
    }
    void navigate(`/join/${encodeURIComponent(token)}`)
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onBack()
    }
  }

  return (
    // noValidate: one consistent inline message instead of the browser's own URL popup.
    <form className="form invite-entry" onSubmit={go} onKeyDown={onKeyDown} noValidate>
      <p className="lead">Paste the link your host sent you.</p>
      <label htmlFor="invite-link">Invite link</label>
      <input
        ref={inputRef}
        id="invite-link"
        type="url"
        inputMode="url"
        autoComplete="off"
        placeholder="https://…/join/…"
        value={text}
        onChange={(e) => (setText(e.target.value), setError(false))}
        aria-invalid={error || undefined}
        aria-describedby={error ? 'invite-link-error' : undefined}
        autoFocus
      />
      {error && (
        <p id="invite-link-error" className="error" role="alert">
          Paste the full invite link from your host.
        </p>
      )}
      <button type="submit" className="button primary">
        Open Invite
      </button>
      <button type="button" className="link-button cancel" onClick={onBack}>
        Start a call instead
      </button>
    </form>
  )
}
