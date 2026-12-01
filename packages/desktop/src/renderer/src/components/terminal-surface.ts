import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { RpcConnection } from '@antumi/protocol'
import { onThemeChange } from '../appearance'
import { codeFontStack } from '../code-font'
import { usePreferences } from '../preferences'
import { showError } from '../core-store'
import { t } from '../i18n'
import { terminalCopyHandler } from './terminal-copy'
import { registerTerminal } from './terminal-registry'
import { terminalTheme } from './terminal-theme'

// The surface itself is here; the registry a control outside the terminal uses is kept apart, so
// running a code block does not bring the emulator into the chat's chunk.
export { terminalReady, terminalSelection, typeIntoTerminal } from './terminal-registry'

export function createTerminalSurface(element: HTMLElement, rpc: RpcConnection, sessionId: string | null) {
  const preferences = usePreferences.getState()
  const term = new Terminal({
    allowTransparency: true,
    fontSize: preferences.terminalFontSize,
    fontFamily: codeFontStack(preferences.codeFontFamily, preferences.codeCjkFontFamily),
    lineHeight: preferences.terminalLineHeight,
    cursorBlink: Boolean(sessionId), theme: terminalTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(element)
  fit.fit()
  term.attachCustomKeyEventHandler(terminalCopyHandler({
    getSelection: () => term.getSelection(),
    writeText: (text) => { void navigator.clipboard.writeText(text).catch(() => showError(t('fileActions.copyFailedTryAgain'))) }
  }))
  const unregister = sessionId ? registerTerminal(sessionId, term) : null
  // A drag of the separator reports size on every frame; core needs only what actually changed.
  let sentSize = ''
  const sendSize = () => {
    if (!sessionId) return
    const size = `${term.cols}x${term.rows}`
    if (size === sentSize) return
    sentSize = size
    void rpc.call('sessions.resize', { sessionId, cols: term.cols, rows: term.rows }).catch(() => { sentSize = '' })
  }
  const stopAppearance = followTerminalAppearance({ term, fit, sendSize })
  const observer = new ResizeObserver(() => { fit.fit(); sendSize() })
  observer.observe(element)
  return {
    term, sendSize,
    dispose: () => {
      stopAppearance()
      observer.disconnect()
      unregister?.()
      term.dispose()
    }
  }
}

function followTerminalAppearance({ term, fit, sendSize }: { term: Terminal; fit: FitAddon; sendSize: () => void }) {
  const stopTheming = onThemeChange(() => { term.options.theme = terminalTheme() })
  let disposed = false
  const refit = () => {
    if (disposed) return
    fit.fit()
    sendSize()
  }
  // xterm sizes its cells once, by the font as it is then, and a bundled font may still be loading:
  // once it is in, the cells are measured again.
  const remeasure = () => {
    const { fontFamily } = term.options
    void document.fonts.load(`${term.options.fontSize}px ${fontFamily}`).then(() => {
      if (disposed || term.options.fontFamily !== fontFamily) return
      term.options.fontFamily = 'monospace'
      term.options.fontFamily = fontFamily
      refit()
    }, () => {})
  }
  if (!document.fonts.check(`${term.options.fontSize}px ${term.options.fontFamily}`)) remeasure()
  const stopFontSizing = usePreferences.subscribe((next, previous) => {
    if (next.terminalFontSize !== previous.terminalFontSize) term.options.fontSize = next.terminalFontSize
    if (next.terminalLineHeight !== previous.terminalLineHeight) term.options.lineHeight = next.terminalLineHeight
    const fontChanged = next.codeFontFamily !== previous.codeFontFamily || next.codeCjkFontFamily !== previous.codeCjkFontFamily
    if (fontChanged) {
      term.options.fontFamily = codeFontStack(next.codeFontFamily, next.codeCjkFontFamily)
      remeasure()
    }
    if (next.terminalFontSize !== previous.terminalFontSize || next.terminalLineHeight !== previous.terminalLineHeight || fontChanged) refit()
  })
  return () => {
    disposed = true
    stopTheming()
    stopFontSizing()
  }
}
