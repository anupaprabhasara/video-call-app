import { defineConfig } from 'vitest/config'

// Runs the client and server test suites together: `npm test`
export default defineConfig({
  test: {
    projects: ['client', 'server'],
  },
})
