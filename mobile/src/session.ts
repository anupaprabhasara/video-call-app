// The session token from login/join, kept in the device keychain/keystore so
// the app stays in the call after being closed. The server forgets tokens
// when the call ends. Reads are synchronous from a cache filled at startup.
import * as SecureStore from 'expo-secure-store'

const KEY = 'vc_session'
let cached: string | null = null

function persist(write: () => Promise<void>) {
  write().catch((error: unknown) => console.warn('Could not save the session', error))
}

export const sessionToken = {
  /** Call once before rendering anything that reads the token. */
  async load(): Promise<void> {
    cached = await SecureStore.getItemAsync(KEY).catch(() => null)
  },
  get: (): string | null => cached,
  set(token: string) {
    cached = token
    persist(() => SecureStore.setItemAsync(KEY, token))
  },
  clear() {
    if (cached === null) return
    cached = null
    persist(() => SecureStore.deleteItemAsync(KEY))
  },
}
