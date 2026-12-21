// Display-name helpers for the UI (the rules themselves are in protocol.ts).
import { NAME_MAX_LENGTH, normalizeDisplayName } from './protocol'

export { NAME_MAX_LENGTH, normalizeDisplayName }

function graphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((s) => s.segment)
  }
  return Array.from(text)
}

/** "Alex Perera" → "AP", "ශ්‍රී" → "ශ්‍රී", "👩‍💻 Dev" → "👩‍💻D". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean)
  const first = (word: string) => graphemes(word)[0] ?? ''
  const letters = words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0] ?? '?')
  return letters.toLocaleUpperCase()
}

/** A stable hue per person (from their server-issued ID), for avatars. */
export function avatarHue(id: string): number {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 360
}

/** Why a typed name is not accepted yet, or null when it is fine. */
export function nameProblem(value: string): string | null {
  if (!value.trim()) return 'Enter your name.'
  if (normalizeDisplayName(value) === null) {
    return graphemes(value.trim()).length > NAME_MAX_LENGTH
      ? `Use at most ${NAME_MAX_LENGTH} characters.`
      : 'Use letters, numbers or emoji.'
  }
  return null
}

/** Avatar background for a person, matching the web app's avatars. */
export const avatarColor = (id: string) => `hsl(${avatarHue(id)}, 45%, 42%)`
