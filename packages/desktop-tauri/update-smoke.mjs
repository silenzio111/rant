import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { createConnection } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { antumiPaths } from '../protocol/src/node/index.ts'

const run = await realpath(await mkdtemp(join(resolve('work/tauri'), 'update-smoke-')))
const source = resolve(process.env.RANT_SMOKE_APP ?? 'work/tauri/smoke/Rant.app')
const current = join(run, 'current', 'Rant.app')
const candidate = join(run, 'candidate', 'Rant.app')
const executable = join(current, 'Contents/MacOS/rant')
const data = join(run, 'data')
const paths = antumiPaths(data)
const version = '99.0.0'
const arch = execFileSync(join(source, 'Contents/Resources/backend/node'), ['-p', 'process.arch'], { encoding: 'utf8' }).trim()
const name = `Rant_${version}_${arch === 'arm64' ? 'aarch64' : 'x64'}.dmg`
const installer = join(run, name)
const driver = join(run, 'update-driver.js')
const releases = '/repos/rant/smoke/releases?per_page=20'
const require = createRequire(new URL('../desktop/package.json', import.meta.url))
const { WebSocketServer } = require('ws')

await mkdir(join(data, 'desktop-update'), { recursive: true, mode: 0o700 })
await writeFile(join(data, 'desktop-update', 'preferences.json'), JSON.stringify({ automatic: false }))
execFileSync('/usr/bin/ditto', [source, current])
execFileSync('/usr/bin/ditto', [source, candidate])
execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleShortVersionString', '-string', version, join(candidate, 'Contents/Info.plist')])
execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', candidate])
execFileSync('/usr/bin/hdiutil', ['create', '-ov', '-format', 'UDZO', '-volname', 'Rant Smoke', '-srcfolder', join(run, 'candidate'), installer])
const digest = createHash('sha256')
for await (const bytes of createReadStream(installer)) digest.update(bytes)
const asset = { name, size: (await stat(installer)).size, digest: `sha256:${digest.digest('hex')}` }
let releaseRequests = 0
let installerRequests = 0
let tamper = true
const fixture = createServer((request, response) => {
  const origin = `http://127.0.0.1:${fixture.address().port}`
  if (request.url === releases) {
    releaseRequests++
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([{
      draft: false, prerelease: false, tag_name: `v${version}`, body: 'Rant local update fixture', html_url: `${origin}/release`,
      assets: [{ ...asset, digest: tamper ? `sha256:${'0'.repeat(64)}` : asset.digest, browser_download_url: `${origin}/${name}` }]
    }]))
  } else if (request.url === `/${name}`) {
    installerRequests++
    response.writeHead(200, { 'content-length': asset.size })
    createReadStream(installer).pipe(response)
  } else response.writeHead(404).end()
})
await new Promise((done, reject) => fixture.listen(0, '127.0.0.1', done).once('error', reject))
const uiPath = `/${randomBytes(24).toString('hex')}`
const ui = new WebSocketServer({ host: '127.0.0.1', port: 0, path: uiPath })
await new Promise((done, reject) => ui.once('listening', done).once('error', reject))
let socket
let connections = 0
let observed
let error
ui.on('connection', (client) => {
  socket = client
  connections++
  client.on('message', (bytes) => {
    const packet = JSON.parse(bytes.toString())
    if (packet.state) observed = packet.state
    if (packet.error) error = packet.error
  })
})
await writeFile(driver, `(() => {
  const socket = new WebSocket(${JSON.stringify(`ws://127.0.0.1:${ui.address().port}${uiPath}`)})
  const desk = window.antumi
  const send = (state) => socket.send(JSON.stringify({ state }))
  socket.addEventListener('open', () => {
    desk.onUpdate(send)
    const timer = setInterval(async () => {
      const state = await desk.updateState()
      if (state) { clearInterval(timer); send(state) }
    }, 150)
  })
  socket.addEventListener('message', async ({ data }) => {
    const { method, value } = JSON.parse(data)
    try { await desk[method](value) }
    catch (error) { socket.send(JSON.stringify({ error: String(error) })) }
  })
})()`, { mode: 0o600 })
const app = spawn(executable, [], {
  env: { ...process.env, ANTUMI_HOME: data, RANT_UI_SMOKE_SCRIPT: driver, RANT_UPDATE_SMOKE_API: `http://127.0.0.1:${fixture.address().port}` },
  stdio: 'inherit'
})
const action = (method, value) => socket.send(JSON.stringify({ method, value }))
const waitFor = async (condition, title) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (error) throw new Error(error)
    if (await condition()) return
    await pause(200)
  }
  throw new Error(`Timed out waiting for ${title}: ${JSON.stringify(observed)}`)
}
try {
  await waitFor(() => observed?.automatic === false, 'saved update preferences')
  action('checkForUpdate')
  await waitFor(() => observed?.status === 'available' && observed.latest.version === version, 'release offer')
  assert.equal(observed.canInstall, true)
  action('skipUpdate', version)
  await waitFor(() => observed?.skipped === version, 'skipped release')
  action('skipUpdate', null)
  await waitFor(() => observed?.skipped === null, 're-enabled release')
  action('installUpdate')
  await waitFor(() => observed?.status === 'error' && observed.error === 'digest-mismatch', 'rejected checksum')
  assert.equal(connections, 1)
  tamper = false
  action('checkForUpdate')
  await waitFor(() => observed?.status === 'available', 'verified release offer')
  action('installUpdate')
  await waitFor(() => connections === 2, 'Rant relaunch')
  assert(app.exitCode !== null)
  const installed = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(current, 'Contents/Info.plist')], { encoding: 'utf8' })
  assert.equal(installed.trim(), version)
  assert(releaseRequests >= 2)
  assert.equal(installerRequests, 2)
  console.log(`Rant update smoke passed: ${run}`)
} finally {
  for (const client of ui.clients) client.terminate()
  ui.close()
  fixture.closeAllConnections()
  fixture.close()
  const appPids = execFileSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' }).split('\n')
    .filter((line) => line.trimEnd().endsWith(` ${executable}`)).map((line) => Number(line.trim().split(/\s+/)[0]))
  const endpoint = await readFile(paths.coreEndpoint, 'utf8').then(JSON.parse).catch(() => null)
  const daemon = await new Promise((done) => {
    const connection = createConnection(paths.daemonSocket)
    let response = ''
    let pid = null
    connection.setTimeout(1500, () => connection.destroy())
    connection.on('error', () => connection.destroy())
    connection.on('close', () => done(pid))
    connection.on('connect', () => connection.write('{"jsonrpc":"2.0","id":1,"method":"info","params":{}}\n'))
    connection.on('data', (bytes) => {
      response += bytes
      const newline = response.indexOf('\n')
      if (newline === -1) return
      try { pid = JSON.parse(response.slice(0, newline)).result?.pid } finally { connection.destroy() }
    })
  })
  for (const pid of [...appPids, endpoint?.pid, daemon]) {
    if (pid > 0) { try { process.kill(pid, 'SIGTERM') } catch {} }
  }
}
