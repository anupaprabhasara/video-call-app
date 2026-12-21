import { useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import { CopyIcon, ShareIcon } from './Icons.tsx'

interface Invite {
  url: string
  expiresAt: number
}

/** The system share sheet (iOS, Android, some desktops): Messages, Mail, WhatsApp, ... */
const canShare = typeof navigator.share === 'function'

/**
 * Host only: the call's reusable invite link. Opening, copying or sharing it
 * never changes it; only "Replace link" does (after a confirmation), and that
 * never removes anyone already in the call.
 */
export function InvitePanel({ occupied, max }: { occupied: number; max: number }) {
  const [invite, setInvite] = useState<Invite | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [replaced, setReplaced] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const inputRef = useRef<HTMLInputElement>(null)
  const full = occupied >= max

  async function load(replace: boolean) {
    setBusy(true)
    setError(null)
    setCopied(false)
    try {
      const { token, expiresAt } = await api.invite(replace)
      setInvite({ url: `${location.origin}/join/${token}`, expiresAt })
      setNow(Date.now())
      setReplaced(replace)
    } catch {
      setError('Could not get the invite link. Check your connection and try again.')
    } finally {
      setBusy(false)
      setConfirmReplace(false)
    }
  }

  // The current link (created on first open, the same one afterwards).
  useEffect(() => {
    void load(false)
  }, [])

  // Re-render every few seconds so the link shows as expired on time.
  useEffect(() => {
    if (!invite) return
    const timer = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(timer)
  }, [invite])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2_000)
    return () => clearTimeout(timer)
  }, [copied])

  const expired = invite !== null && now >= invite.expiresAt

  async function copy() {
    if (!invite) return
    try {
      await navigator.clipboard.writeText(invite.url)
      setCopied(true)
    } catch {
      // Clipboard unavailable (e.g. insecure context): select it for manual copying.
      inputRef.current?.focus()
      inputRef.current?.select()
      setError('Copying is not available here. The link is selected: copy it from the field.')
    }
  }

  async function share() {
    if (!invite) return
    try {
      await navigator.share({ title: 'Join my video call', url: invite.url })
    } catch (e) {
      // Closing the share sheet is not an error; anything else falls back to copying.
      if ((e as DOMException).name !== 'AbortError') await copy()
    }
  }

  const expiresAt = invite
    ? new Date(invite.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : ''

  return (
    <div className="invite-panel">
      <p className={`occupancy ${full ? 'full' : ''}`}>
        <strong>
          {occupied} of {max}
        </strong>{' '}
        {full ? '· Call full' : `· ${max - occupied} ${max - occupied === 1 ? 'place' : 'places'} left`}
      </p>

      {!invite && !error && <p className="hint">Getting the link…</p>}

      {invite && expired && (
        <>
          <p className="hint">This link has expired. Create a new one to invite more people.</p>
          <button type="button" className="button primary" onClick={() => void load(false)} disabled={busy}>
            {busy ? 'Creating…' : 'Create New Link'}
          </button>
        </>
      )}

      {invite && !expired && (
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
              <button type="button" className={`button ${canShare ? '' : 'primary'}`} onClick={copy}>
                <CopyIcon /> {copied ? 'Copied' : 'Copy Link'}
              </button>
              {canShare && (
                <button type="button" className="button primary" onClick={share}>
                  <ShareIcon /> Share
                </button>
              )}
            </div>
          </div>
          <p className="hint" role="status">
            {copied
              ? 'Link copied.'
              : replaced
                ? 'New link ready. The previous link no longer works.'
                : full
                  ? 'The call is full. The link works again when someone leaves.'
                  : `Anyone with this link can join while there is space. Works until ${expiresAt}.`}
          </p>
        </>
      )}

      {invite && (
        <div className="invite-replace">
          {confirmReplace ? (
            <div className="confirm" role="alertdialog" aria-label="Replace the invite link?">
              <p>Replace the link? The current link stops working. People already in the call stay.</p>
              <div className="confirm-actions">
                <button type="button" className="button" onClick={() => setConfirmReplace(false)}>
                  Cancel
                </button>
                <button type="button" className="button destructive" onClick={() => void load(true)} disabled={busy}>
                  {busy ? 'Replacing…' : 'Replace Link'}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="link-button" onClick={() => setConfirmReplace(true)} disabled={busy}>
              Replace Link…
            </button>
          )}
        </div>
      )}

      {error && (
        <p className="error" role="alert">
          {error}{' '}
          {!invite && (
            <button type="button" className="link-button" onClick={() => void load(false)}>
              Try again
            </button>
          )}
        </p>
      )}
    </div>
  )
}
