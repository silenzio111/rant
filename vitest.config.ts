import { defineConfig } from 'vitest/config'

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'packages/desktop/scripts/**/*.test.mjs'],
    environment: 'node',
    // Git and plugin tests start several processes and move whole trees. A loaded machine or a
    // shared CI runner can push one case past the 5s default; keep a generous ceiling without
    // relaxing the assertions.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Git for Windows starts several processes per worktree operation. Limit contention there.
    ...(process.platform === 'win32' ? { maxWorkers: 4 } : {})
  }
})
