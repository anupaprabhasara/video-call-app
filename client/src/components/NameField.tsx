import { NAME_MAX_LENGTH, nameLength } from '../names.ts'

/** Shown from this many characters on, so the limit never comes as a surprise. */
const COUNT_FROM = NAME_MAX_LENGTH - 4

/**
 * "Your name": shown on your tile, in People, and in join/leave notices.
 * Counts visible characters the way the server does (an emoji or a Sinhala
 * or Tamil letter with its marks is one), says so before submitting when a
 * name is too long, and never cuts a name short by itself.
 */
export function NameField({
  value,
  onChange,
  error,
  autoFocus,
}: {
  value: string
  onChange: (value: string) => void
  error: string | null
  autoFocus?: boolean
}) {
  const count = nameLength(value)
  const tooLong = count > NAME_MAX_LENGTH
  const shownError = error ?? (tooLong ? `Use at most ${NAME_MAX_LENGTH} characters.` : null)
  const describedBy = [shownError && 'display-name-error', count >= COUNT_FROM && 'display-name-count'].filter(Boolean).join(' ')
  return (
    <>
      <label htmlFor="display-name">Your name</label>
      <input
        id="display-name"
        type="text"
        autoComplete="name"
        autoCapitalize="words"
        spellCheck={false}
        enterKeyHint="next"
        // Generous: the real limit is 32 visible characters (emoji and Sinhala use several code units).
        maxLength={NAME_MAX_LENGTH * 8}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={shownError ? true : undefined}
        aria-describedby={describedBy || undefined}
        autoFocus={autoFocus}
        required
      />
      {count >= COUNT_FROM && (
        <p id="display-name-count" className={`field-count ${tooLong ? 'over' : ''}`}>
          {count} of {NAME_MAX_LENGTH} characters
        </p>
      )}
      {shownError && (
        <p id="display-name-error" className="error" role="alert">
          {shownError}
        </p>
      )}
    </>
  )
}
