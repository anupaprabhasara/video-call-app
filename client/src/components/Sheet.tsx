import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef } from 'react'
import { CloseIcon } from './Icons.tsx'

/**
 * Modal panel on a native <dialog>: focus stays inside (Tab and Shift+Tab
 * wrap), the call behind it is inert, Escape, the Close button and a tap
 * outside close it, and focus returns to whatever opened it (or `returnFocus`).
 * A bottom sheet on phones, a compact panel on wider screens.
 */
export function Sheet({
  open,
  onClose,
  title,
  children,
  anchor = 'start',
  role = 'dialog',
  closeButton = true,
  returnFocus,
  className = '',
  footer,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  /** Wide screens: `start` sits under the call header, `center` in the middle. */
  anchor?: 'start' | 'center'
  role?: 'dialog' | 'alertdialog'
  /** Confirmations have their own Cancel button. */
  closeButton?: boolean
  /** Where focus goes on close, when not back to the opener (e.g. it went away). */
  returnFocus?: () => HTMLElement | null
  className?: string
  /** Actions that stay in view (above the home indicator) while the content scrolls. */
  footer?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const returnTo = useRef<HTMLElement | null>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      returnTo.current = document.activeElement as HTMLElement | null
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  return (
    <dialog
      ref={ref}
      className={`sheet sheet-${anchor} ${className}`}
      role={role}
      aria-labelledby={titleId}
      onClose={() => {
        const target = returnFocus?.() ?? returnTo.current
        // The opener may have gone (another sheet replaced this one): leave focus to that one.
        if (target?.isConnected && !document.querySelector('dialog[open]')) target.focus()
        if (open) onClose()
      }}
      onKeyDown={keepFocusInside}
      onClick={(event) => {
        // A click on the backdrop (outside the panel) lands on the dialog itself.
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="sheet-body">
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="sheet-header">
          <h2 id={titleId}>{title}</h2>
          {closeButton && (
            <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
              <CloseIcon />
            </button>
          )}
        </div>
        <div className="sheet-content">{open && children}</div>
        {footer && open && <div className="sheet-footer">{footer}</div>}
      </div>
    </dialog>
  )
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])'

/** Tab past the last control goes to the first, and back: never out of the dialog. */
function keepFocusInside(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== 'Tab') return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  )
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (active === last || !event.currentTarget.contains(active))) {
    event.preventDefault()
    first.focus()
  }
}
