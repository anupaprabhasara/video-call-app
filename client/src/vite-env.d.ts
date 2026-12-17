/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Backend origin, e.g. https://video-call-app.onrender.com. Required for
   * production builds; unset in development, where Vite proxies to the backend.
   */
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
