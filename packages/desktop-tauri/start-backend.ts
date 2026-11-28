import { spawn, type ChildProcess } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { mkdir, realpath } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROTOCOL_VERSION } from '../protocol/src'
import { backendToStart, daemonPresence, daemonToStart, runningCore } from '../protocol/src/node'
import { setTimeout } from 'node:timers/promises'
import { loginShellPath } from '../desktop/src/host/login-shell-path'
import { prepareHome } from './src/home-migration'
import desktop from '../desktop/package.json' with { type: 'json' }

type BackendProcess = 'daemon' | 'core'

async function launch(home: string, names: BackendProcess[]): Promise<Map<BackendProcess, ChildProcess>> {
  const logs = join(home, 'logs')
  const children = new Map<BackendProcess, ChildProcess>()
  if (names.length === 0) return children
  const backend = fileURLToPath(new URL('.', import.meta.url))
  await mkdir(logs, { recursive: true, mode: 0o700 })
  const env = {
    ...process.env,
    PATH: [...(await loginShellPath()).split(delimiter).filter(isAbsolute), backend].join(delimiter),
    ANTUMI_HOME: home,
    ANTUMI_MCP_JS: join(backend, 'mcp.mjs')
  }
  for (const name of names) {
    const log = openSync(join(logs, `${name}.log`), 'a', 0o600)
    try {
      const child = spawn(process.execPath, [join(backend, `${name}.mjs`)], {
        env,
        detached: true,
        stdio: ['ignore', log, log]
      })
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
      children.set(name, child)
      child.unref()
    } finally {
      closeSync(log)
    }
  }
  return children
}

async function startBackend(): Promise<void> {
  const configuredHome = process.env.ANTUMI_HOME
  if (!configuredHome || !isAbsolute(configuredHome)) throw new Error('ANTUMI_HOME 必须是绝对路径。')
  if (process.argv[2] === '--maintain-daemon') {
    if (await daemonToStart(desktop.version, configuredHome)) await launch(configuredHome, ['daemon'])
    return
  }
  await prepareHome(configuredHome)
  await mkdir(configuredHome, { recursive: true, mode: 0o700 })
  const home = await realpath(configuredHome)
  const children = await launch(home, await backendToStart(desktop.version, home))
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const core = await runningCore(home)
    const daemon = await daemonPresence(home)
    if (core?.protocolVersion === PROTOCOL_VERSION && daemon === 'there') return
    if (core && core.protocolVersion !== PROTOCOL_VERSION && !children.has('core')) break
    if ((!core && children.get('core')?.exitCode != null) ||
        (daemon === 'gone' && children.get('daemon')?.exitCode != null)) break
    await setTimeout(200)
  }
  throw new Error(`Node.js 后台未能就绪，请查看 ${join(home, 'logs', 'core.log')} 和 ${join(home, 'logs', 'daemon.log')}。`)
}

try {
  await startBackend()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
