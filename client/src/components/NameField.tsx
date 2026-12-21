import { NAME_MAX_LENGTH } from '../names.ts'

/** "Your name": shown on your tile, in People, and in join/leave notices. */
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
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'display-name-error' : undefined}
        autoFocus={autoFocus}
        required
      />
      {error && (
        <p id="display-name-error" className="error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}
