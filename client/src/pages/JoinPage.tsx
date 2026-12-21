import { type FormEvent, useCallback, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { api, errorCode, newRequestId } from '../api.ts'
import { describeProblems } from '../call/media.ts'
import { usePreview } from '../call/usePreview.ts'
import { Card, Loading } from '../components/Card.tsx'
import { DeviceRow, DeviceSetupSheet } from '../components/MediaPreview.tsx'
import { NameField } from '../components/NameField.tsx'
import { nameProblem, normalizeDisplayName } from '../names.ts'
import type { InviteCheckResponse } from '../protocol.ts'
import { savedName, sessionToken } from '../session.ts'
import { useLoad } from '../useLoad.ts'

type View =
  | { kind: 'ready'; max: number }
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
  if (check.valid) return { kind: 'ready', max }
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

/** Landing page for an invite link: /join/:token */
export function JoinPage() {
  // Retrying re-mounts the content (new key), which checks the invite again.
  const [attempt, setAttempt] = useState(0)
  return <Join key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function Join({ onRetry }: { onRetry: () => void }) {
  const { token = '' } = useParams()
  // Read-only check: never takes a place, never asks for the camera.
  const check = useCallback(async (): Promise<View> => {
    const session = await api.session()
    return viewOf(await api.checkInvite(token), session.role !== null)
  }, [token])
  const loaded = useLoad(check)
  /** A join attempt failed: show that instead of the form. */
  const [failure, setFailure] = useState<View | null>(null)

  if (loaded.status === 'loading') return <Loading />
  const view = failure ?? (loaded.status === 'done' ? loaded.data : { kind: 'unreachable' as const })

  const back = (
    <Link className="button" to="/">
      Back to Home
    </Link>
  )

  switch (view.kind) {
    case 'ready':
      return <JoinForm token={token} max={view.max} onFailure={setFailure} />
    case 'same-call':
      return <Navigate to="/call" replace />
    case 'other-call':
      return (
        <Card title="You’re already in a call">
          <p>Leave your current call before joining another one. Your current call is still running.</p>
          <Link className="button primary" to="/call">
            Return to Call
          </Link>
        </Card>
      )
    case 'full':
      return (
        <Card title="This call is full">
          <p>Up to {view.max} people can join. You can try again when someone leaves.</p>
          <button type="button" className="button primary" onClick={onRetry}>
            Retry
          </button>
          {back}
        </Card>
      )
    case 'host-away':
      return (
        <Card title="Host is reconnecting">
          <p>New people can join once the host is back. This usually takes a few seconds.</p>
          <button type="button" className="button primary" onClick={onRetry}>
            Retry
          </button>
          {back}
        </Card>
      )
    case 'invalid':
      return (
        <Card title="Link not valid">
          <p>This link is no longer valid. Ask the host for a new link.</p>
          {back}
        </Card>
      )
    case 'outdated':
      return (
        <Card title="Update needed">
          <p>This page is out of date. Reload it to join the call.</p>
          <button type="button" className="button primary" onClick={() => location.reload()}>
            Reload
          </button>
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

function JoinForm({ token, max, onFailure }: { token: string; max: number; onFailure: (view: View) => void }) {
  const navigate = useNavigate()
  const preview = usePreview()
  const [name, setName] = useState(savedName.get)
  const [nameError, setNameError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [setupOpen, setSetupOpen] = useState(false)
  /** A device failed when joining: explained here, and pressing again joins without it. */
  const [deviceNote, setDeviceNote] = useState(false)
  const attempt = useRef<{ id: string; cancelled: boolean } | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const problem = nameProblem(name)
    setNameError(problem)
    if (problem) return document.getElementById('display-name')?.focus()
    setError(null)
    setBusy(true)
    const current = { id: newRequestId(), cancelled: false }
    attempt.current = current

    const ready = await preview.ensure()
    if (current.cancelled) return
    if (!ready) {
      setDeviceNote(true)
      setBusy(false)
      return
    }
    const displayName = normalizeDisplayName(name)!
    try {
      const auth = await api.join({ token, displayName, requestId: current.id, media: preview.joinMedia })
      if (current.cancelled) {
        void api.release(auth.token)
        return
      }
      sessionToken.set(auth.token)
      savedName.set(displayName)
      preview.handOff()
      void navigate('/call', { replace: true })
    } catch (e) {
      if (current.cancelled) return
      setBusy(false)
      const code = errorCode(e)
      if (code === 'invalid_name') return setNameError('Use letters, numbers or emoji.')
      const failure: View | null =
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
      if (failure) {
        preview.release()
        return onFailure(failure)
      }
      setError(
        code === 'too_many_attempts'
          ? 'Too many attempts. Please wait a few minutes.'
          : 'Can’t reach the server. Check your connection and try again.',
      )
    }
  }

  return (
    <Card title="Join Call">
      <form onSubmit={submit} className="form" noValidate>
        <NameField value={name} onChange={(v) => (setName(v), setNameError(null))} error={nameError} autoFocus={!name} />
        <DeviceRow preview={preview} onOpen={() => setSetupOpen(true)} />
        {deviceNote && preview.problems.length > 0 && !busy && (
          <p className="error" role="alert">
            {describeProblems(preview.problems)} Press Join Call again to join without it.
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
              {preview.pending ? 'Waiting for permission…' : 'Joining…'}
            </>
          ) : (
            'Join Call'
          )}
        </button>
        {busy && (
          <button
            type="button"
            className="link-button cancel"
            onClick={() => {
              if (attempt.current) attempt.current.cancelled = true
              if (preview.pending) preview.release()
              setBusy(false)
            }}
          >
            Cancel
          </button>
        )}
        <DeviceSetupSheet preview={preview} open={setupOpen} onClose={() => setSetupOpen(false)} />
      </form>
    </Card>
  )
}
