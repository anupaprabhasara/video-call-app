/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Backend origin when the frontend is hosted separately, e.g.
   * https://video-call-app.onrender.com. Unset in development: the Vite dev
   * server proxies /api and /ws to the local backend.
   */
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
