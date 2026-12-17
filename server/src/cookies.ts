// Minimal session-cookie helpers (no dependency needed for a single cookie).

export const SESSION_COOKIE = 'vc_session'

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    if (part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim())
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

export function sessionCookie(value: string, secure: boolean): string {
  // HttpOnly: page scripts cannot read it. SameSite=Strict: never sent by other sites.
  // No Max-Age: it is a browser-session cookie; the server forgets sessions anyway.
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict${
    secure ? '; Secure' : ''
  }`
}

export function clearedSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`
}
