// Browser tests against a local server and a production build of the web app.
// Nothing here touches the deployed service: the server runs on port 3199 with
// a test password, the app is built for it and served on 4199.
//   npx playwright test                 UI flows, layouts, recovery (fake camera/mic)
//   MEDIA_ROOMS=3 MEDIA_MINUTES=10 npx playwright test e2e/media.spec.ts
import { defineConfig, devices } from '@playwright/test'

export const API = 'http://localhost:3199'
export const WEB = 'http://localhost:4199'
export const PASSWORD = 'e2e-test-password-123'

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e/.results',
  timeout: 120_000,
  workers: 1,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: WEB,
    permissions: ['camera', 'microphone'],
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  webServer: [
    {
      // Run directly (not `npm start`), so server/.env is never read.
      command: 'node src/index.ts',
      cwd: '../server',
      url: `${API}/api/health`,
      env: {
        HOST_PASSWORD: PASSWORD,
        PORT: '3199',
        CORS_ORIGINS: WEB,
        GRACE_SECONDS: process.env.GRACE_SECONDS ?? '5',
      },
      reuseExistingServer: false,
      stdout: 'ignore',
    },
    {
      command: 'npx vite build --outDir e2e/.dist --emptyOutDir && npx vite preview --outDir e2e/.dist --port 4199 --strictPort',
      url: WEB,
      env: { VITE_API_URL: API },
      reuseExistingServer: false,
    },
  ],
})
