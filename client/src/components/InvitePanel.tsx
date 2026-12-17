import { useEffect, useRef, useState } from 'react'
import { api, ApiRequestError } from '../api.ts'
import { CopyIcon, ShareIcon } from './Icons.tsx'

interface Invite {
  url: string
  expiresAt: number
}

/** The system share sheet (iOS, Android, some desktops): Messages, Mail, WhatsApp, ... */
const canShare = typeof navigator.share === 'function'

/** Host only: create a single-use invite link and copy it. */
export function InvitePanel() {
  const [invite, setInvite] = useState<Invite | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const inputRef = useRef<HTMLInputElement>(null)

  // Re-render every few seconds so the link shows as expired on time.
  useEffect(() => {
    if (!invite) return
    const timer = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(timer)
  }, [invite])

  const expired = invite !== null && now >= invite.expiresAt

  async function createInvite() {
    setBusy(true)
    setError(null)
    setCopied(false)
    try {
      const { token, expiresAt } = await api.createInvite()
      setInvite({ url: `${location.origin}/join/${token}`, expiresAt })
      setNow(Date.now())
    } catch (e) {
      setError(
        e instanceof ApiRequestError && e.code === 'capacity_full'
          ? 'Your guest is already joining.'
          : 'Could not create an invite link. Please try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    if (!invite) return
    try {
      await navigator.clipboard.writeText(invite.url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2_000)
    } catch {
      // Clipboard unavailable (e.g. insecure context): select it for manual copying.
      inputRef.current?.select()
    }
  }

  async function share() {
    if (!invite) return
    try {
      await navigator.share({ title: 'Video call invite', url: invite.url })
    } catch (e) {
      // Closing the share sheet is not an error; anything else falls back to copying.
      if ((e as DOMException).name !== 'AbortError') await copy()
    }
  }

  return (
    <div className="invite-panel">
      <h2>Invite someone</h2>
      {!invite || expired ? (
        <>
          <p className="hint">
            {expired
              ? 'That link has expired. Create a new one.'
              : 'Create a link and send it to the person you want to call. It works once.'}
          </p>
          <button type="button" className="button primary" onClick={createInvite} disabled={busy}>
            {busy ? 'Creating…' : expired ? 'Create a new link' : 'Create invite link'}
          </button>
        </>
      ) : (
        <>
          <div className="invite-link">
            <input
              ref={inputRef}
              readOnly
              value={invite.url}
              aria-label="Invite link"
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="invite-actions">
              {canShare && (
                <button type="button" className="button primary" onClick={share}>
                  <ShareIcon /> Share
                </button>
              )}
              <button
                type="button"
                className={`button ${canShare ? '' : 'primary'}`}
                onClick={copy}
              >
                <CopyIcon /> {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
          <p className="hint">
            Single use · expires at{' '}
            {new Date(invite.expiresAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            ·{' '}
            <button type="button" className="link-button" onClick={createInvite} disabled={busy}>
              new link
            </button>
          </p>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
