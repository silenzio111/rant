import type { Terminal } from '@xterm/xterm'
import { pastedCommand } from '../terminal-commands'

// Each session's terminal on screen, so a control outside it can type into it or read what is
// selected. Kept apart from the terminal itself: a code block that runs in one imports this, not
// the emulator.
const shown = new Map<string, Terminal>()

export function registerTerminal(sessionId: string, term: Terminal): () => void {
  shown.set(sessionId, term)
  return () => {
    if (shown.get(sessionId) === term) shown.delete(sessionId)
  }
}

// Typed as a paste would be, so a shell with bracketed paste takes every line at its prompt
// before Enter runs them.
export function typeIntoTerminal(sessionId: string, command: string, run: boolean): boolean {
  const term = shown.get(sessionId)
  if (!term) return false
  term.paste(pastedCommand(command, term.modes.bracketedPasteMode))
  if (run) term.input('\r')
  term.focus()
  return true
}

// Resolves once the session's terminal is on screen and its shell has printed something, its prompt
// most likely, so what is typed next lands at that prompt; false if neither comes in time.
export async function terminalReady(sessionId: string, timeoutMs = 3000): Promise<boolean> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const term = shown.get(sessionId)
    const buffer = term?.buffer.active
    if (buffer && (buffer.length > 1 || buffer.cursorX > 0)) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return shown.has(sessionId)
}

export function terminalSelection(sessionId: string): string {
  return shown.get(sessionId)?.getSelection() ?? ''
}
