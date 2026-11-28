import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { connectBrowserHost } from '../core/src/browser-host-client.ts'
import { connectRpc, coreUrl } from '../protocol/src/index.ts'
import { antumiPaths } from '../protocol/src/node/index.ts'
import { approvalFixture, checkBrowserApprovals, withApprovalConversation } from './browser-approval-smoke.mjs'

const data = await mkdtemp(join(tmpdir(), 'rant-webview-'))
const paths = antumiPaths(data)
const approval = await approvalFixture(data)
const uiScript = join(data, 'verify-stage.js')
const previewDir = join(data, 'preview')
const previewFile = join(previewDir, 'local page.html')
const previewImage = join(previewDir, 'local pixel.png')
await mkdir(join(data, 'project'))
const gitProject = await realpath(join(data, 'project'))
const gitBranch = 'rant-ui-smoke'
const gitCommit = 'Rant Git panel fixture'
const ptyCommand = 'printf "%s%s\\n" RANT_PTY _OUTPUT'
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lp1sAAAAASUVORK5CYII='
execFileSync('git', ['init', '-q', '-b', gitBranch, gitProject])
execFileSync('git', [
  '-C', gitProject, '-c', 'user.name=Rant Smoke', '-c', 'user.email=smoke@example.invalid',
  '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-qm', gitCommit
])
await mkdir(previewDir)
await writeFile(previewImage, Buffer.from(pixel, 'base64'))
await writeFile(join(data, 'outside.js'), "parent.postMessage('outside file loaded', '*')")
await symlink(join(data, 'outside.js'), join(previewDir, 'outside.js'))
await writeFile(join(previewDir, 'relative.js'), "parent.postMessage(window.antumi ? 'unexpected bridge' : 'local asset', '*')")
await writeFile(previewFile, '<title>Local preview fixture</title><script src="outside.js"></script><script src="relative.js"></script><h1>Local preview fixture</h1>')
const require = createRequire(new URL('../desktop/package.json', import.meta.url))
const { WebSocketServer } = require('ws')
const token = randomBytes(24).toString('hex')
const uiServer = new WebSocketServer({ host: '127.0.0.1', port: 0, path: `/${token}` })
await new Promise((done, reject) => uiServer.once('listening', done).once('error', reject))
const uiUrl = `ws://127.0.0.1:${uiServer.address().port}/${token}`
let stageReady = false
let desktopResult
const panelEvents = []
const panelSockets = new Map()
let desktopSocket
let desktopSocketClose
uiServer.on('connection', (socket) => {
  socket.on('message', (data) => {
    if (data.toString() === 'stage') {
      desktopSocket = socket
      stageReady = true
      socket.on('close', (code, reason) => { desktopSocketClose = `${code} ${reason}`.trim() })
    } else {
      const message = JSON.parse(data.toString())
      if (message.panel) {
        if (message.panel.ready) panelSockets.set(message.panel.ready, socket)
        panelEvents.push(message.panel)
      }
      else desktopResult = message
    }
  })
})
await writeFile(uiScript, `(() => {
  const socket = new WebSocket(${JSON.stringify(uiUrl)})
  const kind = location.hash.match(/^#panel-(browser|files|git|terminal)$/)?.[1]
  if (kind) {
    const panelSelector = { browser: '.browser-stage', files: '.files-panel', git: '.git-panel', terminal: '.terminal-panel-body' }[kind]
    let address
    const timer = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN || !document.querySelector(panelSelector)) return
      if (kind === 'git' && (!document.querySelector('.git-summary')?.textContent.includes(${JSON.stringify(gitBranch)}) ||
        !document.querySelector('.git-history')?.textContent.includes(${JSON.stringify(gitCommit)}))) return
      if (kind === 'terminal' && !document.querySelector('.xterm-helper-textarea')) return
      const next = document.querySelector('.browser-url')?.value
      if (address === next && kind === 'browser') return
      address = next
      socket.send(JSON.stringify({ panel: { ready: kind, address } }))
      if (kind !== 'browser') clearInterval(timer)
    }, 100)
    socket.addEventListener('message', (event) => {
      if (kind === 'terminal' && event.data === 'pty') {
        const input = document.querySelector('.xterm-helper-textarea')
        input.focus()
        const clipboard = new DataTransfer()
        clipboard.setData('text/plain', ${JSON.stringify(ptyCommand)})
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
        const enter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
        Object.defineProperty(enter, 'keyCode', { value: 13 })
        input.dispatchEvent(enter)
      }
      if (kind === 'browser' && event.data === 'dock') {
        document.querySelector('.browser-side-header > .tool-button')?.click()
      }
    })
    return
  }
  socket.addEventListener('message', async (message) => {
    const action = JSON.parse(message.data)
    socket.send(JSON.stringify({ panel: { received: action.open ?? action.close } }))
    if (action.open) {
      try {
        const opened = await Promise.race([
          window.antumi.openPanelWindow(action.open, action.commands ?? []),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Panel open command did not respond')), 10000))
        ])
        if (!opened) throw new Error('Panel window was not opened')
        socket.send(JSON.stringify({ panel: { opened: action.open } }))
      }
      catch (error) { socket.send(JSON.stringify({ panel: { error: String(error) } })) }
    }
    if (action.close) await window.antumi.closePanelWindow(action.close)
  })
  socket.addEventListener('open', async () => {
    try {
      const bridge = window.antumi
      bridge.onPanelWindows((panel) => socket.send(JSON.stringify({ panel })))
      const homepage = await bridge.browserHomepage()
      if (homepage !== null && (typeof homepage !== 'string' || !/^(?:https?:\\/\\/|about:blank$)/.test(homepage))) throw new Error('Invalid homepage')
      const sources = await bridge.bookmarkSources()
      if (!Array.isArray(sources)) throw new Error('Invalid bookmark sources')
      const apps = await bridge.openWithApps()
      const terminal = apps.find(app => app.id === 'terminal')
      if (terminal?.kind !== 'terminal' || !terminal.icon?.startsWith('data:image/png;base64,')) {
        throw new Error('Terminal application or icon missing')
      }
      const terminalIcon = new Image()
      terminalIcon.src = terminal.icon
      await terminalIcon.decode()
      const pixel = ${JSON.stringify(pixel)}
      const saved = await bridge.wallpaperSetBytes(Uint8Array.from(atob(pixel), (byte) => byte.charCodeAt(0)))
      if (!saved.ok || saved.wallpaper.ext !== 'png') throw new Error('Could not store wallpaper: ' + JSON.stringify(saved))
      const asset = await bridge.wallpaperGet()
      if (asset?.version !== saved.wallpaper.version) throw new Error('Wallpaper state mismatch')
      const image = new Image()
      image.src = 'antumi-wallpaper://current/image?v=' + asset.version
      await image.decode()
      if (image.naturalWidth !== 1) throw new Error('Wallpaper did not render')
      if (!(await bridge.wallpaperClear()) || await bridge.wallpaperGet() !== null) throw new Error('Could not clear wallpaper')
      const verifyFrame = (url, expected) => new Promise((resolve, reject) => {
        const frame = document.createElement('iframe')
        frame.sandbox = 'allow-scripts'
        const complete = (error) => {
          clearTimeout(timer)
          window.removeEventListener('message', receive)
          frame.remove()
          if (error) reject(error)
          else resolve()
        }
        const receive = (event) => {
          if (event.source !== frame.contentWindow) return
          if (event.origin !== 'null' || event.data !== expected) complete(new Error('Unexpected page message: ' + event.origin + ' ' + event.data))
          else complete()
        }
        const timer = setTimeout(() => complete(new Error('Desktop frame did not load: ' + url)), 4000)
        window.addEventListener('message', receive)
        frame.src = url
        document.body.append(frame)
      })
      const script = "parent.postMessage(window.antumi || window.__TAURI_INTERNALS__ ? 'unexpected bridge' : 'isolated', '*')"
      const visualization = await bridge.visualizationCreate('<script>' + script + '</script>')
      await verifyFrame(visualization, 'isolated')
      await bridge.visualizationRemove(visualization)
      const plugin = await bridge.pluginPageCreate({
        version: '1.0.0',
        entry: 'page/plugin test.html',
        files: [
          { path: 'page/plugin test.html', base64: btoa('<script>parent.postMessage("unexpected inline script", "*")</script><script src="../app.js"></script>') },
          { path: 'app.js', base64: btoa(script) }
        ]
      })
      await verifyFrame(plugin, 'isolated')
      await bridge.pluginPageRemove(plugin)
      const localPreview = await bridge.previewCreate(${JSON.stringify(previewFile)})
      await verifyFrame(localPreview, 'local asset')
      await bridge.previewRemove(localPreview)
      const localImage = new Image()
      localImage.src = 'antumi-preview://' + bridge.previewHost + ${JSON.stringify(previewImage.split('/').map(encodeURIComponent).join('/'))}
      await localImage.decode()
      if (localImage.naturalWidth !== 1) throw new Error('Local image did not render')
      const browserPreview = await bridge.browserPreviewCreate(${JSON.stringify(previewFile)}, 'smoke-browser')
      socket.send(JSON.stringify({ ok: true, browserPreview }))
    } catch (error) { socket.send(JSON.stringify({ error: String(error) })) }
  })
  const timer = setInterval(() => {
    const button = document.querySelector('.statusbar-browser[aria-pressed="false"]')
    button?.click()
    if (socket.readyState === WebSocket.OPEN && document.querySelector('.browser-stage')?.getBoundingClientRect().width > 100) {
      clearInterval(timer)
      socket.send('stage')
    }
  }, 200)
})()`, { mode: 0o600 })

const chromePids = () => execFileSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' })
  .split('\n').filter((line) => /\/(?:Google Chrome|Chromium)(?: Beta)?\.app\/Contents\/MacOS\//.test(line))
  .map((line) => line.trim().split(/\s+/, 1)[0])
const chromeBefore = new Set(chromePids())
const frameSite = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
    '<input aria-label="Cross-origin message"><button onclick="document.querySelector(\'output\').textContent = document.querySelector(\'input\').value">Save from iframe</button><output></output>'
  )
})
await new Promise((done, reject) => frameSite.listen(0, '127.0.0.1', done).once('error', reject))
const frameUrl = `http://127.0.0.1:${frameSite.address().port}/embedded`
let redirectHits = 0
const redirectTarget = createServer((_request, response) => {
  redirectHits++
  response.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Approved redirect target</h1>')
})
await new Promise((done, reject) => redirectTarget.listen(0, '::ffff:127.0.0.1', done).once('error', reject))
const redirectUrl = `http://[::ffff:7f00:1]:${redirectTarget.address().port}/landing`
const fixture = createServer((request, response) => {
  if (request.url?.startsWith('/diagnostics?')) {
    response.writeHead(422, {
      'content-type': 'application/json',
      'x-api-key': 'response-header-fixture'
    }).end(JSON.stringify({ accessToken: 'response-body-fixture', visible: 'response data' }))
    request.resume()
    return
  }
  if (request.url === '/download' || request.url === '/slow-download') {
    const slow = request.url === '/slow-download'
    const payload = Buffer.from('WebKit download fixture')
    response.writeHead(200, {
      'content-type': 'text/plain',
      'content-disposition': 'attachment; filename="fixture.txt"',
      'content-length': slow ? 1024 * 1024 : payload.length
    })
    if (!slow) { response.end(payload); return }
    response.write(Buffer.alloc(8192))
    const timer = setInterval(() => response.write(Buffer.alloc(8192)), 500)
    response.once('close', () => clearInterval(timer))
    return
  }
  if (request.url === '/redirect') {
    response.writeHead(302, { location: redirectUrl }).end()
    return
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
    `<title>Rant WebView Fixture</title>
     <h1>WebView Fixture</h1>
     <input aria-label="Message" placeholder="Message" onkeydown="if (event.key === 'Backspace') document.querySelector('output').textContent = 'Backspace trusted: ' + event.isTrusted">
     <button onclick="document.querySelector('output').textContent = document.querySelector('input').value">Save</button>
     <input type="file" aria-label="Attachment" onchange="this.files[0].text().then(text => document.querySelector('output').textContent = this.files[0].name + ': ' + text)">
     <button onclick="const input = document.querySelector('[type=file]').cloneNode(); input.hidden = true; document.body.append(input); input.click()">Choose attachment</button>
     <button onclick="const range = document.createRange(); range.selectNodeContents(document.querySelector('h1')); getSelection().removeAllRanges(); getSelection().addRange(range)">Select heading</button>
     <button onclick="console.warn('Diagnostic fixture', { password: 'console-fixture' }); fetch('/diagnostics?token=url-fixture', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'request-header-fixture' }, body: JSON.stringify({ password: 'request-body-fixture', visible: 'request data' }) })">Record diagnostics</button>
     <a href="/download">Download fixture</a>
     <a href="/popup" target="_blank">Open in new tab</a>
     <a href="/next">Next</a><output>${request.url}</output>
     ${request.url === '/' ? `<iframe src="${frameUrl}"></iframe>` : ''}
     ${request.url === '/tall' ? '<div style="height: 2400px;background: linear-gradient(white,#06f)">Full page marker</div>' : ''}`
  )
})
await new Promise((done, reject) => fixture.listen(0, '127.0.0.1', done).once('error', reject))
const origin = `http://127.0.0.1:${fixture.address().port}`
const executable = join(resolve(process.env.RANT_SMOKE_APP ?? 'work/tauri/smoke/Rant.app'), 'Contents/MacOS/rant')
const downloadDir = join(data, 'Downloads')
const app = spawn(executable, ['-ApplePersistenceIgnoreState', 'YES'], {
  env: {
    ...process.env,
    ...approval.env,
    ANTUMI_HOME: data,
    RANT_UI_SMOKE_SCRIPT: uiScript,
    RANT_UI_PANEL_SMOKE_SCRIPT: uiScript,
    RANT_TEST_DOWNLOAD_DIR: downloadDir,
    RANT_TEST_DAEMON_MAINTENANCE: '1'
  },
  stdio: 'inherit'
})

function daemonPid() {
  return new Promise((done) => {
    const daemon = createConnection(paths.daemonSocket)
    const lines = createInterface({ input: daemon })
    daemon.setTimeout(1000, () => daemon.destroy())
    lines.on('error', () => daemon.destroy())
    daemon.on('close', () => done(null))
    daemon.on('connect', () => daemon.write('{"jsonrpc":"2.0","id":1,"method":"info","params":{}}\n'))
    lines.once('line', (line) => {
      try {
        done(JSON.parse(line).result?.pid ?? null)
      } catch {
        done(null)
      } finally {
        daemon.destroy()
      }
    })
  })
}

async function waitFor(action, label) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (app.exitCode !== null || app.signalCode !== null) throw new Error(`Rant exited: ${app.exitCode ?? app.signalCode}`)
    try {
      const value = await action()
      if (value) return value
    } catch {}
    await pause(200)
  }
  const detail = label.includes('window') ? ` (UI socket ${desktopSocket?.readyState}${desktopSocketClose ? `: ${desktopSocketClose}` : ''}; events ${JSON.stringify(panelEvents)})` : ''
  throw new Error(`Timed out waiting for ${label}${detail}`)
}

let core
let host
try {
  core = await waitFor(async () => connectRpc(coreUrl(JSON.parse(await readFile(paths.coreEndpoint, 'utf8')))), 'core')
  host = await waitFor(async () => connectBrowserHost(JSON.parse(await readFile(paths.browserHostFile, 'utf8'))), 'browser host')
  const initialDaemon = await waitFor(daemonPid, 'initial daemon')
  process.kill(initialDaemon, 'SIGTERM')
  await waitFor(async () => {
    const current = await daemonPid()
    return current && current !== initialDaemon
  }, 'replacement daemon')
  assert.deepEqual(await host.request('status', {}), { state: 'ready', running: true })
  await waitFor(async () => (await core.call('browser.status', {})).state === 'ready', 'core browser connection')
  await core.call('browser.watchAll', {})
  const tab = await core.call('browser.newTab', { url: origin })
  assert.equal(tab.url, `${origin}/`)
  assert.equal(tab.title, 'Rant WebView Fixture')
  const preferences = await waitFor(() => desktopResult, 'Tauri desktop preferences')
  assert.equal(preferences.ok, true, preferences.error)
  assert.match(preferences.browserPreview, /^antumi-preview:/)
  await waitFor(() => stageReady, 'React browser stage')
  const tabId = tab.id
  const first = await host.request('snapshot', { tabId })
  const input = /textbox "Message" \[ref=(\w+)\]/.exec(first.snapshot)?.[1]
  const button = /button "Save" \[ref=(\w+)\]/.exec(first.snapshot)?.[1]
  assert(input && button)
  await host.request('type', { tabId, ref: input, text: 'WebKit round trips', replace: true })
  const userInput = []
  const stopWatchingInput = host.onEvent((event) => {
    if (event.event === 'userInput' && event.tabId === tabId) userInput.push(event)
  })
  try {
    assert.match((await host.request('press', { tabId, key: 'Backspace' })).snapshot, /Backspace trusted: true/)
    assert.match((await host.request('click', { tabId, ref: button })).snapshot, /WebKit round trip\b/)
    assert.deepEqual(userInput, [])
  } finally {
    stopWatchingInput()
  }
  const embedded = await waitFor(async () => {
    const { snapshot } = await host.request('snapshot', { tabId })
    const field = /textbox "Cross-origin message" \[ref=(\w+)\]/.exec(snapshot)?.[1]
    const save = /button "Save from iframe" \[ref=(\w+)\]/.exec(snapshot)?.[1]
    return field && save && { field, save }
  }, 'cross-origin iframe snapshot')
  await host.request('type', { tabId, ref: embedded.field, text: 'WebKit iframe round trip', replace: true })
  assert.match((await host.request('click', { tabId, ref: embedded.save })).snapshot, /WebKit iframe round trip/)
  const iframeCrop = Buffer.from((await host.request('screenshot', { tabId, ref: embedded.save })).jpeg, 'base64')
  assert.equal(iframeCrop.readUInt16BE(), 0xffd8)
  assert(iframeCrop.length < Buffer.from((await host.request('screenshot', { tabId })).jpeg, 'base64').length)
  const diagnosticsButton = /button "Record diagnostics" \[ref=(\w+)\]/.exec(first.snapshot)?.[1]
  assert(diagnosticsButton)
  await host.request('click', { tabId, ref: diagnosticsButton })
  const diagnostics = await waitFor(async () => {
    const report = await host.request('console', { tabId })
    if (report.network?.some(({ status }) => status === 422)) return report
  }, 'WebView network diagnostics')
  assert(diagnostics.messages.some(({ level, text }) => level === 'warn' && text.includes('Diagnostic fixture')))
  assert(diagnostics.failedRequests.some(({ failure }) => failure === 'HTTP 422'))
  const diagnosticId = diagnostics.network.find(({ status }) => status === 422).id
  const detail = await waitFor(async () => (await host.request('console', { tabId, requestId: diagnosticId })).request?.responseBody
    ? (await host.request('console', { tabId, requestId: diagnosticId })).request
    : null, 'network response details')
  assert.equal(detail.requestHeaders['x-api-key'], '[redacted]')
  assert.equal(detail.responseHeaders['x-api-key'], '[redacted]')
  assert.match(detail.requestBody, /request data/)
  assert.match(detail.responseBody, /response data/)
  assert.doesNotMatch(JSON.stringify([diagnostics, detail]), /(?:console|url|request-header|request-body|response-header|response-body)-fixture/)
  const attachment = /textbox "Attachment" \[ref=(\w+)\]/.exec(first.snapshot)?.[1]
  const attachButton = /button "Choose attachment" \[ref=(\w+)\]/.exec(first.snapshot)?.[1]
  assert(attachment && attachButton)
  for (const [ref, filename] of [[attachment, 'direct.txt'], [attachButton, 'dynamic.txt']]) {
    const expected = `${filename}: WebKit file upload`
    await host.request('upload', { tabId, ref, files: [{ name: filename, mimeType: 'text/plain', data: Buffer.from('WebKit file upload').toString('base64') }] })
    assert.match((await host.request('wait', { tabId, text: expected })).snapshot, new RegExp(expected))
  }
  const downloadLink = /link "Download fixture" \[ref=(\w+)\]/.exec(first.snapshot)?.[1]
  assert(downloadLink)
  const getDownloads = () => core.call('browser.downloads', {})
  for (const filename of ['fixture.txt', 'fixture (1).txt']) {
    await host.request('click', { tabId, ref: downloadLink })
    const download = await waitFor(async () => (await getDownloads()).find((item) => item.state === 'completed' && item.filename === filename), filename)
    assert.equal(download.path, join(downloadDir, filename))
    assert.equal(await readFile(download.path, 'utf8'), 'WebKit download fixture')
  }
  await core.call('browser.userNavigate', { tabId, to: { url: `${origin}/slow-download` } })
  const slow = await waitFor(async () => (await getDownloads()).find((item) => item.state === 'progressing' && item.receivedBytes > 0), 'download progress')
  await core.call('browser.downloadAction', { id: slow.id, action: 'cancel' })
  await waitFor(async () => (await getDownloads()).find((item) => item.id === slow.id && item.state === 'cancelled'), 'cancelled download')
  const popupLink = /link "Open in new tab" \[ref=(\w+)\]/.exec(first.snapshot)?.[1]
  assert(popupLink)
  await host.request('click', { tabId, ref: popupLink })
  const popup = await waitFor(async () => (await host.request('tabs.list', {})).tabs.find((item) => item.url === `${origin}/popup`), 'popup tab')
  assert(popup.userOwned && popup.conversationId === null)
  await core.call('browser.closeTab', { tabId: popup.id })
  const screenshot = await host.request('screenshot', { tabId })
  assert.equal(Buffer.from(screenshot.jpeg, 'base64').readUInt16BE(), 0xffd8)
  await writeFile(join(data, 'browser.jpg'), Buffer.from(screenshot.jpeg, 'base64'))
  const element = await host.request('screenshot', { tabId, ref: button })
  assert.equal(Buffer.from(element.jpeg, 'base64').readUInt16BE(), 0xffd8)
  assert(Buffer.from(element.jpeg, 'base64').length < Buffer.from(screenshot.jpeg, 'base64').length)
  const selection = /button "Select heading" \[ref=(\w+)\]/.exec(first.snapshot)?.[1]
  assert(selection)
  await host.request('click', { tabId, ref: selection })
  assert.equal((await host.request('capture', { tabId, mode: 'selection' })).text, 'WebView Fixture')
  const pendingCapture = host.request('capture', { tabId, mode: 'region' })
  await pause(250)
  await host.request('capture.cancel', { tabId })
  assert.equal(await pendingCapture, null)
  await core.call('browser.userNavigate', { tabId, to: { url: `${origin}/tall` } })
  const fullPage = await host.request('screenshot', { tabId, fullPage: true })
  const fullPath = join(data, 'browser-full-page.jpg')
  await writeFile(fullPath, Buffer.from(fullPage.jpeg, 'base64'))
  const dimensions = execFileSync('/usr/bin/sips', ['-g', 'pixelHeight', fullPath], { encoding: 'utf8' })
  assert(Number(/pixelHeight: (\d+)/.exec(dimensions)?.[1]) >= 2400, dimensions)
  await core.call('browser.userNavigate', { tabId, to: { history: 'back' } })
  await core.call('browser.userNavigate', { tabId, to: { url: `${origin}/next` } })
  await assert.rejects(host.request('click', { tabId, ref: button }), /ref/)
  assert.equal((await core.call('browser.userNavigate', { tabId, to: { history: 'back' } })).url, `${origin}/`)
  await waitFor(async () => /Cross-origin message/.test((await host.request('snapshot', { tabId })).snapshot),
    'iframe restored after back navigation')
  assert.equal((await core.call('browser.userNavigate', { tabId, to: { history: 'forward' } })).url, `${origin}/next`)
  await assert.rejects(host.request('click', { tabId, ref: embedded.save }), /找不到 ref|页面框架已改变/)
  assert.equal((await core.call('browser.userNavigate', { tabId, to: { history: 'reload' } })).url, `${origin}/next`)
  desktopSocket.send(JSON.stringify({ open: 'browser', commands: [{ type: 'focus-tab', tabId }] }))
  await waitFor(() => panelEvents.find((event) => event.open?.includes('browser') || event.error), 'detached browser window').then((event) => assert.ifError(event.error))
  await waitFor(() => panelEvents.find((event) => event.ready === 'browser' && event.address === `${origin}/next`), 'browser window selected tab')
  panelSockets.get('browser').send('dock')
  const returnedPanel = await waitFor(() => panelEvents.flatMap((event) => event.deliveries ?? []).find(({ action }) => action.type === 'handoff' && action.kind === 'browser'), 'browser window handoff')
  assert.equal(returnedPanel.action.handoff.browserTabId, tabId)
  assert.equal(returnedPanel.action.docked, true)
  assert.match((await host.request('snapshot', { tabId })).snapshot, /WebView Fixture/)
  desktopSocket.send(JSON.stringify({ open: 'files', commands: [{ type: 'files-state', snapshot: { tabs: {}, drafts: [{ id: 'smoke', path: previewFile, text: 'unsaved change', base: '', mtimeMs: null }], filesFolders: null } }] }))
  await waitFor(() => panelEvents.find((event) => event.open?.includes('files') || event.error), 'detached files window').then((event) => assert.ifError(event.error))
  await waitFor(() => panelEvents.find((event) => event.ready === 'files'), 'files window render')
  desktopSocket.send(JSON.stringify({ close: 'files' }))
  const returnedFiles = await waitFor(() => panelEvents.flatMap((event) => event.deliveries ?? []).find(({ action }) => action.type === 'handoff' && action.kind === 'files'), 'files window handoff')
  assert.equal(returnedFiles.action.handoff.files.drafts[0]?.text, 'unsaved change')
  const closePanel = async (kind) => {
    desktopSocket.send(JSON.stringify({ close: kind }))
    return waitFor(() => panelEvents.flatMap((event) => event.deliveries ?? [])
      .find(({ action }) => action.type === 'handoff' && action.kind === kind), `${kind} window handoff`)
  }
  desktopSocket.send(JSON.stringify({ open: 'git', commands: [{ type: 'show-git', location: { project: gitProject, workspace: gitProject } }] }))
  await waitFor(() => panelEvents.find((event) => event.ready === 'git' || event.error), 'Git branch and commit history')
    .then((event) => assert.ifError(event.error))
  await closePanel('git')

  const terminal = await core.call('terminals.open', { cwd: gitProject })
  try {
    desktopSocket.send(JSON.stringify({ open: 'terminal', commands: [{ type: 'select-terminal', id: terminal.id }] }))
    await waitFor(() => panelEvents.find((event) => event.ready === 'terminal' || event.error), 'terminal window render')
      .then((event) => assert.ifError(event.error))
    panelSockets.get('terminal').send('pty')
    await waitFor(async () => (await core.call('sessions.attach', { sessionId: terminal.sessionId }))
      .buffer.includes('RANT_PTY_OUTPUT'), 'shell output from terminal keyboard input')
    const handoff = await closePanel('terminal')
    assert.equal(handoff.action.handoff.terminalId, terminal.id)
  } finally {
    await core.call('terminals.close', { id: terminal.id })
  }
  const localTab = await core.call('browser.newTab', { url: preferences.browserPreview })
  assert.equal(localTab.title, 'Local preview fixture')
  assert.match((await host.request('snapshot', { tabId: localTab.id })).snapshot, /Local preview fixture/)
  await withApprovalConversation(core.call.bind(core), approval.project, waitFor, async conversationId => {
    const { tab: agentTab } = await core.call('browser.open', { conversationId })
    await assert.rejects(host.request('navigate', { tabId: agentTab.id, to: { url: preferences.browserPreview } }), /已授权/)
    await core.call('browser.closeTab', { tabId: localTab.id })
    await checkBrowserApprovals({
      core: core.call.bind(core), waitFor, conversationId, tabId: agentTab.id,
      localRedirect: `${origin}/redirect`, destination: redirectUrl, hits: () => redirectHits
    })
    await host.request('tabs.share', { tabId, conversationId })
    await host.request('tabs.closeAll', { conversationId })
  })
  assert.deepEqual((await host.request('tabs.list', {})).tabs.map(({ id, conversationId }) => [id, conversationId]), [[tabId, null]])
  if (process.env.RANT_TEST_WEB_INSPECTOR === '1') assert.deepEqual(await host.request('devtools', { tabId }), { ok: true })
  await core.call('browser.closeTab', { tabId })
  assert.deepEqual(await host.request('tabs.list', {}), { tabs: [] })
  const pluginKey = randomBytes(32).toString('hex')
  const site = { id: 'fixture', origin: origin.replace('http:', 'https:'), loginPath: '/login' }
  const pluginSession = (action, params = {}) => host.request('plugin.session', { key: pluginKey, site, request: { action, site: site.id, ...params } })
  assert.deepEqual(await pluginSession('status'), { connected: false })
  await assert.rejects(pluginSession('request', { path: '/' }), /请先在浏览器登录/)
  const plugin = await pluginSession('open')
  assert(plugin.connected && plugin.tabId)
  await assert.rejects(host.request('tabs.share', { tabId: plugin.tabId, conversationId: randomUUID() }), /登录标签页不可共享/)
  assert.deepEqual(await pluginSession('disconnect'), { connected: false })
  assert.deepEqual(await host.request('tabs.list', {}), { tabs: [] })
  assert.deepEqual(chromePids().filter((pid) => !chromeBefore.has(pid)), [])
  console.log(`WebView smoke passed. Screenshot and logs: ${data}`)
} finally {
  host?.close()
  core?.close()
  fixture.close()
  frameSite.close()
  redirectTarget.close()
  for (const socket of uiServer.clients) socket.terminate()
  uiServer.close()
  app.kill()
  await pause(250)
  const endpoint = await readFile(paths.coreEndpoint, 'utf8').then(JSON.parse).catch(() => null)
  if (endpoint?.pid) {
    try { process.kill(endpoint.pid, 'SIGTERM') } catch {}
  }
  const pid = await daemonPid()
  if (pid) {
    try { process.kill(pid, 'SIGTERM') } catch {}
  }
}
