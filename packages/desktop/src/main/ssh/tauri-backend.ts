import { execFile } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { AppBackend } from '../app-backend'
import { writeBackendLocation } from '../backend-location'
import { BackendLocation } from '../../shared/backend-location'
import desktop from '../../../package.json' with { type: 'json' }

const run = promisify(execFile)
const backend = fileURLToPath(new URL('.', import.meta.url))
const [mode, configuredHome, archiveFolder, sshConfig] = process.argv.slice(2)
if (!configuredHome || !isAbsolute(configuredHome)) throw new Error('ANTUMI_HOME 必须是绝对路径。')
const rantHome = configuredHome
const locationFile = join(rantHome, 'backend-location.json')

const Path = z.string().startsWith('/').refine((value) => !value.includes('\0'))
const frame = z.intersection(z.object({ id: z.number().int().positive() }), z.discriminatedUnion('method', [
  z.object({ method: z.literal('endpoint') }),
  z.object({ method: z.literal('state') }),
  z.object({ method: z.literal('access') }),
  z.object({ method: z.literal('maintain') }),
  z.object({ method: z.literal('browser') }),
  z.object({ method: z.literal('browser-ready'), port: z.number().int().min(1).max(65_535), token: z.string().min(1) }),
  z.object({ method: z.literal('read'), path: Path, directory: Path.nullable(), bytes: z.number().int().min(1).max(32 * 1024 * 1024) }),
  z.object({ method: z.literal('copy'), path: Path }),
  z.object({ method: z.literal('editor'), path: Path, app: z.string() }),
  z.object({ method: z.literal('put'), path: Path, area: z.enum(['downloads', 'drops']) })
]))

async function local(args: string[] = []): Promise<void> {
  await run(process.execPath, [join(backend, 'rant-start.mjs'), ...args], {
    env: process.env
  })
}

async function session() {
  const app = new AppBackend({
    local: { start: local, replaceOldDaemon: () => local(['--maintain-daemon']) },
    home: rantHome,
    locationFile,
    privateHostFile: join(rantHome, 'browser', 'remote-host.json'),
    version: desktop.version,
    packaged: true,
    platform: process.platform,
    resources: dirname(backend),
    nodeCache: join(rantHome, 'linux-node'),
    ...(archiveFolder ? { linuxBackendFolder: archiveFolder } : {}),
    ...(sshConfig ? { sshConfig } : {})
  })
  const input = createInterface({ input: process.stdin })
  input.once('close', () => { app.stop(); process.exit(0) })
  console.log = console.error
  const starting = app.start()
  void starting.catch(console.error)
  let fileCopies: Promise<string> | undefined

  async function dispatch(action: z.infer<typeof frame>) {
    await starting
    switch (action.method) {
      case 'endpoint': return app.coreEndpoint()
      case 'state': return app.state()
      case 'access': return app.access()
      case 'maintain': await app.replaceOldDaemon(); return null
      case 'browser': return { file: app.browserHostFile(), proxy: await app.browserProxy(), host: app.access().where }
      case 'browser-ready': app.browserHostStarted(action); return null
    }
    const files = app.files()
    if (!files) return null
    switch (action.method) {
      case 'read': {
        const file = await files.read(action.path, action.bytes)
        if (file.kind !== 'file' || !isAbsolute(file.real) || file.bytes.length > action.bytes) return null
        if (action.directory && !file.real.startsWith(action.directory === '/' ? '/' : `${action.directory}${sep}`)) return null
        return { path: file.real, data: file.bytes.toString('base64') }
      }
      case 'copy': {
        const limit = 100 * 1024 * 1024
        const file = await files.read(action.path, limit)
        if (file.kind !== 'file' || file.bytes.length > limit) return null
        fileCopies ??= mkdtemp(join(tmpdir(), 'rant-server-files-'))
        const folder = await mkdtemp(join(await fileCopies, 'copy-'))
        const target = join(folder, basename(file.real))
        await writeFile(target, file.bytes, { mode: 0o600, flag: 'wx' })
        return target
      }
      case 'editor': return files.editorUrl(action.app, action.path, (await files.isDirectory(action.path)) === false)
      case 'put': return files.put(action.path, action.area)
    }
  }

  input.on('line', (line) => {
    const action = frame.safeParse(JSON.parse(line))
    if (!action.success) return
    const id = action.data.id
    void dispatch(action.data).then(
      (value) => { process.stdout.write(`${JSON.stringify({ id, value })}\n`) },
      (error: unknown) => { process.stdout.write(`${JSON.stringify({ id, error: String(error) })}\n`) }
    )
  })
}

switch (mode) {
  case 'session':
    await session()
    break
  case 'choose': {
    const location = BackendLocation.parse(JSON.parse(archiveFolder ?? 'null'))
    if (location.kind === 'wsl') throw new Error('当前版本不支持 WSL')
    await writeBackendLocation(locationFile, location)
    break
  }
  default:
    throw new Error('Unsupported backend action')
}
