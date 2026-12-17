/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Backend origin when the frontend is hosted separately, e.g.
   * https://video-call-app.onrender.com. Unset: same origin (dev proxy, or the
   * backend serving the built frontend).
   */
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
