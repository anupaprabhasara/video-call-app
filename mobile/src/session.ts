// What this device remembers, in the keychain/keystore:
//   - the session token from login/join, so the app stays in the call after
//     being closed (the server forgets tokens when the call ends)
//   - the last display name, to fill in the name field next time
//   - the last mic/camera choices on the start and join screens
//   - the camera side last used (front or back)
// Reads are synchronous from a cache filled at startup (load()).
import * as SecureStore from 'expo-secure-store'
import type { MediaState } from './protocol'

const SESSION_KEY = 'vc_session'
const NAME_KEY = 'vc_name'
const MEDIA_KEY = 'vc_media'
const FACING_KEY = 'vc_facing'

const cache: Record<string, string | null> = {}

function persist(key: string, value: string | null) {
  cache[key] = value
  const write = value === null ? SecureStore.deleteItemAsync(key) : SecureStore.setItemAsync(key, value)
  write.catch((error: unknown) => console.warn('Could not save', key, error))
}

/** Call once before rendering anything that reads these. */
export async function loadSaved(): Promise<void> {
  await Promise.all(
    [SESSION_KEY, NAME_KEY, MEDIA_KEY, FACING_KEY].map(async (key) => {
      cache[key] = await SecureStore.getItemAsync(key).catch(() => null)
    }),
  )
}

export const sessionToken = {
  get: (): string | null => cache[SESSION_KEY] ?? null,
  set: (token: string) => persist(SESSION_KEY, token),
  clear() {
    if (cache[SESSION_KEY] == null) return
    persist(SESSION_KEY, null)
  },
}

export const savedName = {
  get: (): string => cache[NAME_KEY] ?? '',
  set: (name: string) => persist(NAME_KEY, name),
}

/** The camera side last used, so reopening the app or rejoining keeps the lens you chose. */
export const savedFacing = {
  get: (): 'user' | 'environment' => (cache[FACING_KEY] === 'environment' ? 'environment' : 'user'),
  set(facing: 'user' | 'environment') {
    if (cache[FACING_KEY] !== facing) persist(FACING_KEY, facing)
  },
}

export const savedMediaChoice = {
  get(): MediaState {
    try {
      const value = JSON.parse(cache[MEDIA_KEY] ?? 'null')
      if (typeof value?.audio === 'boolean' && typeof value?.video === 'boolean') return value
    } catch {
      // fall through
    }
    return { audio: true, video: true }
  },
  set: (media: MediaState) => persist(MEDIA_KEY, JSON.stringify(media)),
}
