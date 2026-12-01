import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { communityThemePackages } from './community-theme-packages.vite'
import { WALLPAPER_SCHEME } from './src/shared/wallpaper'

export const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // Task images arrive from core as blob: URLs, reply images through main's preview protocol, and
  // the custom wallpaper through main's read-only wallpaper protocol; nothing loads from the web.
  `img-src 'self' data: blob: antumi-preview: ${WALLPAPER_SCHEME}:`,
  "font-src 'self' data:",
  // Copying an attachment fetches its in-memory object URL before writing a PNG to the clipboard.
  'connect-src ws://127.0.0.1:* blob:',
  // The preview frames in the chat: files the agent asked to show, served by main (antumi-preview:),
  // and the pages plugins ship (antumi-plugin:).
  'frame-src antumi-preview: antumi-visualization: antumi-plugin:'
].join('; ')

// Build-only: the dev server injects an inline React Refresh preamble a strict CSP would block.
export function productionCsp(): Plugin {
  return {
    name: 'antumi-production-csp',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: PRODUCTION_CSP },
        injectTo: 'head-prepend'
      }
    ]
  }
}

export default defineConfig({
  root: fileURLToPath(new URL('./src/renderer/', import.meta.url)),
  plugins: [react(), productionCsp(), communityThemePackages()],
  build: {
    outDir: fileURLToPath(new URL('./out/renderer/', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // A tool's heavy library stays with that tool: Rollup otherwise folds a shared dependency
        // into a chunk the entry preloads, so an unused terminal's emulator would be parsed anyway.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('@xterm')) return 'vendor-xterm'
          if (id.includes('material-icon-theme')) return 'vendor-file-icons'
        }
      }
    }
  }
})
