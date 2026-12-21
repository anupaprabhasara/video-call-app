import { type ReactNode, useEffect, useId, useRef } from 'react'

/**
 * Modal panel on a native <dialog>: focus stays inside, the call behind it is
 * inert, Escape and a tap outside close it, and focus returns to whatever
 * opened it. A bottom sheet on phones, a compact panel on wider screens.
 */
export function Sheet({
  open,
  onClose,
  title,
  children,
  anchor = 'start',
  role = 'dialog',
}: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  /** Wide screens: `start` sits under the call header, `center` in the middle. */
  anchor?: 'start' | 'center'
  role?: 'dialog' | 'alertdialog'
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
      className={`sheet sheet-${anchor}`}
      role={role}
      aria-labelledby={titleId}
      onClose={() => {
        returnTo.current?.focus?.()
        if (open) onClose()
      }}
      onClick={(event) => {
        // A click on the backdrop (outside the panel) lands on the dialog itself.
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="sheet-body">
        <div className="sheet-grabber" aria-hidden="true" />
        <h2 id={titleId}>{title}</h2>
        {open && children}
      </div>
    </dialog>
  )
}
