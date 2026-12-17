// The session token from login/join, kept in localStorage so a page refresh or
// a new tab stays in the call. The server forgets tokens when the call ends.
const KEY = 'vc_session'

export const sessionToken = {
  get(): string | null {
    try {
      return localStorage.getItem(KEY)
    } catch {
      return null // storage disabled (e.g. strict privacy settings)
    }
  },
  set(token: string) {
    try {
      localStorage.setItem(KEY, token)
    } catch {
      // Without storage the call still works until the page is reloaded.
    }
  },
  clear() {
    try {
      localStorage.removeItem(KEY)
    } catch {
      // nothing to clear
    }
  },
}
