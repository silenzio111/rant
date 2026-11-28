import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { connectRpc, coreUrl, PROTOCOL_VERSION } from '../protocol/src/index.ts'

const [config, host, remoteFixture, remoteUrl, downloadUrl] = process.argv.slice(2)
assert(config && host && remoteFixture && remoteUrl, 'usage: ssh-smoke.mjs <ssh-config> <host> <remote-fixture-dir> <remote-http-url> [<download-url>]')
const defaultWait = Number(process.env.RANT_SSH_SMOKE_WAIT_MS ?? 25_000)
assert(Number.isFinite(defaultWait) && defaultWait > 0, 'RANT_SSH_SMOKE_WAIT_MS must be a positive number')
const data = await mkdtemp(join(tmpdir(), 'rant-ssh-smoke-'))
const localFile = join(data, 'dropped.txt')
await writeFile(localFile, 'Rant SSH drop fixture')
await writeFile(join(data, 'backend-location.json'), JSON.stringify({ kind: 'ssh', host }))
const require = createRequire(new URL('../desktop/package.json', import.meta.url))
const { WebSocketServer } = require('ws')
const key = randomBytes(24).toString('hex')
const ui = new WebSocketServer({ host: '127.0.0.1', port: 0, path: `/${key}` })
await new Promise((done, reject) => ui.once('listening', done).once('error', reject))
const uiScript = join(data, 'ui.js')
await writeFile(uiScript, `(() => {
  const socket = new WebSocket(${JSON.stringify(`ws://127.0.0.1:${ui.address().port}/${key}`)})
  socket.addEventListener('message', async () => {
    socket.send(JSON.stringify({ coreEndpoint: await window.antumi.getCoreEndpoint() }))
  })
  socket.addEventListener('open', async () => {
    try {
      const bridge = window.antumi
      const location = await bridge.backendLocation()
      const access = await bridge.backendAccess()
      const endpoint = await bridge.getCoreEndpoint()
      const put = await bridge.putDropped(${JSON.stringify(localFile)})
      const url = await bridge.previewCreate(${JSON.stringify(join(remoteFixture, 'main.html'))})
      const file = document.createElement('iframe')
      file.sandbox = 'allow-scripts'
      const preview = new Promise((done, reject) => {
        const timer = setTimeout(() => reject(new Error('Remote preview timed out')), 10000)
        window.addEventListener('message', (event) => {
          if (event.source !== file.contentWindow) return
          clearTimeout(timer)
          done({ origin: event.origin, data: event.data })
        })
      })
      file.src = url
      document.body.append(file)
      socket.send(JSON.stringify({ location, access, endpoint, put, preview: await preview }))
    } catch (error) {
      socket.send(JSON.stringify({ error: String(error) }))
    }
  })
})()`, { mode: 0o600 })

let result
let endpoint
let windowSocket
ui.on('connection', (socket) => {
  windowSocket = socket
  socket.on('message', (value) => {
    const message = JSON.parse(value.toString())
    if ('coreEndpoint' in message) endpoint = message.coreEndpoint
    else result = message
  })
})
const executable = process.env.RANT_SSH_SMOKE_EXECUTABLE
  ?? 'work/tauri/smoke/Rant.app/Contents/MacOS/rant'
const app = spawn(resolve(executable), process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [], {
  env: {
    ...process.env,
    ANTUMI_HOME: data,
    RANT_UI_SMOKE_SCRIPT: uiScript,
    RANT_TEST_SSH_CONFIG: resolve(config),
    RANT_TEST_DOWNLOAD_DIR: join(data, 'downloads')
  },
  stdio: 'inherit'
})

async function waitFor(check, label, timeout = defaultWait) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    if (app.exitCode !== null || app.signalCode !== null) throw new Error(`Rant exited: ${app.exitCode ?? app.signalCode}`)
    const value = await check()
    if (value) return value
    await pause(200)
  }
  throw new Error(`Timed out waiting for ${label}, ${data}`)
}

let core
let loopbackTrap
try {
  const desktop = await waitFor(() => result, 'SSH desktop bridge', 150_000)
  assert.equal(desktop.error, undefined)
  assert.equal(desktop.location.running, 'ssh', JSON.stringify(desktop.location))
  assert.deepEqual(desktop.access, { where: { kind: 'ssh', host }, filesHere: false })
  assert.deepEqual(desktop.preview, { origin: 'null', data: 'remote asset' })
  assert.match(desktop.put.path, /\/\.antumi\/drops\/[^/]+\/dropped\.txt$/)
  endpoint = desktop.endpoint
  core = await waitFor(async () => {
    const found = endpoint && await connectRpc(coreUrl(endpoint)).catch(() => null)
    if (found) return found
    windowSocket.send('endpoint')
    return null
  }, 'SSH core')
  await waitFor(async () => (await core.call('browser.status', {})).state === 'ready', 'remote browser tunnel')
  const hello = await core.call('system.hello', { protocolVersion: PROTOCOL_VERSION })
  assert.equal(hello.home?.windows, false)
  assert(hello.home?.path && remoteFixture.startsWith(`${hello.home.path}/`))
  const terminal = await core.call('terminals.open', { cwd: remoteFixture })
  try {
    assert((await core.call('terminals.list', {})).some(({ id }) => id === terminal.id))
  } finally {
    await core.call('terminals.close', { id: terminal.id })
  }
  await core.call('browser.watchAll', {})
  const tab = await core.call('browser.newTab', { url: remoteUrl })
  try {
    assert.equal(tab.title, 'Rant SSH HTML')
  } finally {
    await core.call('browser.closeTab', { tabId: tab.id })
  }
  const loopback = process.env.RANT_SSH_LOOPBACK_URL
  if (loopback) {
    const target = new URL(loopback)
    assert.equal(target.hostname, '127.0.0.1')
    assert(target.port)
    let localRequests = 0
    loopbackTrap = createServer((_, response) => {
      localRequests += 1
      response.end('<title>Local loopback fixture</title>')
    })
    await new Promise((done, reject) => loopbackTrap.listen(Number(target.port), '127.0.0.1', done).once('error', reject))
    const addresses = ['127.0.0.1', 'localhost', '[::1]'].map((hostname) => {
      const address = new URL(target)
      address.hostname = hostname
      return { input: address.href, expected: address.href }
    })
    if (process.env.RANT_SSH_LOOPBACK_REDIRECT_URL) {
      addresses.push({ input: process.env.RANT_SSH_LOOPBACK_REDIRECT_URL, expected: target.href })
    }
    for (const { input, expected } of addresses) {
      const remoteTab = await core.call('browser.newTab', { url: input })
      try {
        assert.equal(remoteTab.url, expected)
        const state = await waitFor(async () => {
          const current = await core.call('browser.watchAll', {})
          return current.find(({ id, title }) => id === remoteTab.id && title === 'Rant SSH relative asset')
        }, 'script from remote loopback')
        assert.equal(state.url, expected)
      } finally {
        await core.call('browser.closeTab', { tabId: remoteTab.id })
      }
    }
    assert.equal(localRequests, 0)
  }
  if (downloadUrl) {
    const filename = 'rant-download-fixture.bin'
    const expected = 'Rant SSH download fixture'
    const downloadTab = await core.call('browser.newTab', {})
    try {
      await core.call('browser.userNavigate', { tabId: downloadTab.id, to: { url: downloadUrl } })
      const download = await waitFor(async () => {
        const records = await core.call('browser.downloads', { tabId: downloadTab.id })
        const record = records.find((item) => item.filename === filename)
        if (record?.state === 'interrupted') throw new Error('SSH browser download was interrupted')
        return record?.state === 'completed' && record
      }, 'mirrored browser download', 45_000)
      const downloadRoot = join(hello.home.path, '.antumi', 'downloads')
      assert(download.path.startsWith(`${downloadRoot}/`))
      assert(download.path.endsWith(`/${filename}`))
      assert.equal((await readFile(join(data, 'downloads', filename), 'utf8')).trim(), expected)
      const remote = await core.call('files.read', { roots: [downloadRoot], path: download.path })
      assert.equal(remote.kind, 'text')
      assert.equal(remote.text.trim(), expected)
    } finally {
      await core.call('browser.closeTab', { tabId: downloadTab.id })
    }
  }
  const localCore = await readFile(join(data, 'core.json'), 'utf8').catch(() => null)
  assert.equal(localCore, null)
  console.log(`SSH desktop smoke passed. Logs: ${data}`)
} finally {
  loopbackTrap?.close()
  core?.close()
  for (const socket of ui.clients) socket.terminate()
  ui.close()
  app.kill()
}
