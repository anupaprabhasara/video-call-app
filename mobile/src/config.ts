// Where the app talks to. Override at build time with EXPO_PUBLIC_API_URL / EXPO_PUBLIC_WEB_URL.

/** The backend (Render). */
export const API_URL = (
  process.env.EXPO_PUBLIC_API_URL ?? 'https://video-call-app-mz7v.onrender.com'
).replace(/\/+$/, '')

/** The web app: invite links point here, so guests without the app can join in a browser. */
export const WEB_URL = (process.env.EXPO_PUBLIC_WEB_URL ?? 'https://call.anupa.lk').replace(
  /\/+$/,
  '',
)

export const inviteUrl = (token: string) => `${WEB_URL}/join/${token}`

/**
 * Pulls the invite token out of whatever was pasted: a full link
 * (https://…/join/<token>, videocall://join/<token>) or the bare token.
 */
export function parseInvite(text: string): string | null {
  const value = text.trim()
  const match = /\/join\/([^/?#\s]+)/.exec(value)
  const token = match ? decodeURIComponent(match[1]) : value
  return /^[\w-]{8,200}$/.test(token) ? token : null
}
