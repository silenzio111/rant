import { createInterface } from 'node:readline'
import { dirname, isAbsolute, join } from 'node:path'
import { AppUpdater } from '../desktop/src/main/app-update'
import { bundleOf, stageFromDmg, swapBlocked, swapInto } from '../desktop/src/main/app-bundle-swap'
import { UpdateAction } from '../desktop/src/shared/app-update'
import { useSystemProxy } from '../core/src/system-proxy'

const [executable, version, repository, bundleId, fixture] = process.argv.slice(2)
const home = process.env.ANTUMI_HOME
if (!executable || !version || !repository || !bundleId || !home || !isAbsolute(home)) throw new Error('Missing Rant update configuration')
if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid Rant update repository')
const bundle = bundleOf(executable)
const stateDir = join(home, 'desktop-update')
const arch = process.arch === 'arm64' ? 'aarch64' : 'x64'
const origin = fixture ? new URL(fixture).origin : null
if (origin && (new URL(origin).hostname !== '127.0.0.1' || bundleId !== 'dev.rant.desktop.smoke')) throw new Error('Invalid update smoke server')

const publish = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`)
console.log = console.error
await useSystemProxy()
const updater = new AppUpdater({
  current: version,
  platform: 'darwin',
  arch: process.arch,
  repository,
  installerName: (version) => `Rant_${version}_${arch}.dmg`,
  api: origin ?? 'https://api.github.com',
  ...(origin ? { site: origin } : {}),
  downloads: join(stateDir, 'downloads'),
  preferencesFile: join(stateDir, 'preferences.json'),
  fetch: (url, options) => {
    const address = new URL(url)
    if (origin ? address.origin !== origin : address.protocol !== 'https:' || !['api.github.com', 'github.com'].includes(address.hostname)) {
      throw new Error('Invalid Rant update URL')
    }
    if (!origin && address.hostname === 'github.com' && !address.pathname.startsWith(`/${repository}/releases`)) {
      throw new Error('Invalid Rant release path')
    }
    return fetch(address, { ...options, signal: AbortSignal.timeout(300_000) })
  },
  installBlocked: () => swapBlocked(bundle),
  install: async (installer, release) => {
    if (dirname(installer) !== join(stateDir, 'downloads')) throw new Error('invalid-installer')
    if (!bundle) throw new Error('not-a-bundle')
    const staged = await stageFromDmg(installer, bundle, release, bundleId)
    await swapInto(bundle, staged)
    publish({ restart: true })
  },
  publish: (state) => publish({ state })
})

publish({ state: updater.current() })
const started = updater.start()
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  void started.then(async (restarting) => {
    if (restarting) return
    const parsed = UpdateAction.safeParse(JSON.parse(line))
    if (!parsed.success) return
    const action = parsed.data
    switch (action.kind) {
      case 'check': await updater.check(); break
      case 'install': await updater.install(); break
      case 'skip': await updater.skip(action.version); break
      case 'automatic': await updater.setAutomatic(action.value); break
      case 'prerelease': await updater.setPrerelease(action.value); break
    }
  }).catch(console.error)
})
input.once('close', () => { updater.stop(); process.exit(0) })
process.stdout.on('error', () => process.exit(0))
