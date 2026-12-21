// What this browser remembers, in localStorage:
//   - the session token from login/join, so a refresh or a new tab stays in the
//     call (the server forgets tokens when the call ends)
//   - the last display name, to fill in the name field next time
//   - the last mic/camera choices on the start and join screens
const SESSION_KEY = 'vc_session'
const NAME_KEY = 'vc_name'
const MEDIA_KEY = 'vc_media'
const FACING_KEY = 'vc_facing'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null // storage disabled (e.g. strict privacy settings)
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Without storage the call still works until the page is reloaded.
  }
}

export const sessionToken = {
  get: () => read(SESSION_KEY),
  set: (token: string) => write(SESSION_KEY, token),
  clear: () => write(SESSION_KEY, null),
}

export const savedName = {
  get: () => read(NAME_KEY) ?? '',
  set: (name: string) => write(NAME_KEY, name),
}

/** The camera side last used (front or back), so a refresh keeps the lens you chose. */
export const savedFacing = {
  get: (): 'user' | 'environment' => (read(FACING_KEY) === 'environment' ? 'environment' : 'user'),
  set: (facing: 'user' | 'environment') => write(FACING_KEY, facing),
}

export const savedMediaChoice = {
  get(): { audio: boolean; video: boolean } {
    try {
      const value = JSON.parse(read(MEDIA_KEY) ?? 'null')
      if (typeof value?.audio === 'boolean' && typeof value?.video === 'boolean') return value
    } catch {
      // fall through
    }
    return { audio: true, video: true }
  },
  set: (media: { audio: boolean; video: boolean }) => write(MEDIA_KEY, JSON.stringify(media)),
}
