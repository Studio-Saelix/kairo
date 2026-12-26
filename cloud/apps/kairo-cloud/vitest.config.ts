import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    name: 'kairo-cloud',
    include: ['src/**/*.test.ts', 'console-client/**/*.test.ts'],
    testTimeout: 15_000,
    hookTimeout: 15_000
  }
})
