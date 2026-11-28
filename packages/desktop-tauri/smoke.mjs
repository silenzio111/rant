import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { cp, mkdtemp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { connectRpc, coreUrl } from '../protocol/src/index.ts'
import { antumiPaths } from '../protocol/src/node/index.ts'
import { snapshot } from './measure.mjs'

const require = createRequire(new URL('../desktop/package.json', import.meta.url))
const { WebSocketServer } = require('ws')
const [root, fixtureInput, replayFrom] = process.argv.slice(2)
assert(root && fixtureInput,
  'Usage: node --import tsx packages/desktop-tauri/smoke.mjs RUNS FIXTURE [STOPPED_TEST_DATA]')
const runs = resolve(root)
const fixture = await realpath(fixtureInput)
await mkdir(runs, { recursive: true })
const run = await mkdtemp(join(runs, 'tauri-'))
const data = join(run, 'data')
const paths = antumiPaths(data)
if (replayFrom) {
  const source = antumiPaths(await realpath(replayFrom))
  await mkdir(data, { mode: 0o700 })
  const database = new DatabaseSync(source.database, { readOnly: true })
  try {
    await backup(database, paths.database)
  } finally {
    database.close()
  }
  await cp(source.sessions, paths.sessions, { recursive: true })
}
const helper = join(run, 'process-memory')
const uiSource = await readFile(new URL('./ui-smoke.js', import.meta.url), 'utf8')
execFileSync('/usr/bin/xcrun', ['clang', '-O2', 'packages/desktop-tauri/process-memory.c', '-o', helper])
console.log(`Tauri: ${run}`)

const script = join(run, 'ui-drive.js')
const token = randomBytes(24).toString('hex')
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
await new Promise((done, reject) => server.once('listening', done).once('error', reject))
const url = `ws://127.0.0.1:${server.address().port}/${token}`
const popupSmoke = process.env.RANT_SMOKE_APPROVAL_POPUP === '1'
let popupControl
server.on('connection', (socket, request) => {
  if (popupSmoke && request.url === `/${token}/popup`) popupControl = uiRequests(socket)
})
await writeFile(script, `(() => {
  ${uiSource}
  const socket = new WebSocket(${JSON.stringify(url)} + (location.hash === '#request-popup' ? '/popup' : ''))
  socket.onmessage = async ({ data }) => {
    const { id, action, value } = JSON.parse(data)
    try { socket.send(JSON.stringify({ id, result: await smokeUi(action, value) })) }
    catch (error) { socket.send(JSON.stringify({ id, error: String(error) })) }
  }
})()`, { mode: 0o600 })

const tauri = resolve('work/tauri/smoke/Rant.app/Contents/MacOS/rant')
const env = { ...process.env, ANTUMI_HOME: data, RANT_UI_SMOKE_SCRIPT: script }
if (popupSmoke) env.RANT_UI_POPUP_SMOKE_SCRIPT = script
delete env.ANTUMI_OWNER
delete env.ANTUMI_MCP_JS
delete env.ELECTRON_RUN_AS_NODE
const samples = []
let app
let control
let rpc
let daemonControl
let endpoint
let daemon
let interval
let phase = null
let samplesWork = Promise.resolve()

async function waitFor(check, label, timeout = 30_000) {
  const until = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await pause(200)
  } while (Date.now() < until)
  throw new Error(`Timed out: ${label}`)
}

function requests(socket, packet, unpack) {
  let id = 0
  return (action, value) => new Promise((done, reject) => {
    const next = ++id
    const timer = setTimeout(() => finish(() => reject(new Error(`UI command timed out: ${action} ${value?.selector ?? ''}`))), 20_000)
    const finish = (callback) => {
      clearTimeout(timer)
      socket.removeEventListener('message', message)
      callback()
    }
    const message = ({ data }) => {
      const reply = JSON.parse(data)
      if (reply.id !== next) return
      finish(() => {
        try { done(unpack(reply)) } catch (error) { reject(error) }
      })
    }
    socket.addEventListener('message', message)
    socket.send(JSON.stringify(packet(next, action, value)))
  })
}

function uiRequests(socket) {
  return requests(socket, (id, action, value) => ({ id, action, value }), (reply) => {
    if (reply.error) throw new Error(reply.error)
    return reply.result
  })
}

async function launch() {
  const ready = new Promise((done) => {
    const accept = (socket, request) => {
      if (popupSmoke && request.url === `/${token}/popup`) return
      if (request.url !== `/${token}`) return socket.close()
      server.off('connection', accept)
      done(socket)
    }
    server.on('connection', accept)
  })
  const bundle = resolve(tauri, '../../..')
  const bindings = ['ANTUMI_HOME', 'CODEX_HOME', 'RANT_UI_SMOKE_SCRIPT', 'RANT_UI_POPUP_SMOKE_SCRIPT'].flatMap((key) => env[key] ? ['--env', `${key}=${env[key]}`] : [])
  const pids = () => execFileSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' })
    .split('\n').filter((line) => line.trimEnd().endsWith(` ${tauri}`))
    .map((line) => Number(line.trimStart().split(/\s+/)[0]))
  const previous = new Set(pids())
  execFileSync('/usr/bin/open', ['-n', '-a', bundle, ...bindings])
  const pid = await waitFor(() => pids().find((pid) => !previous.has(pid)), 'Tauri app PID')
  app = { pid }
  const socket = await Promise.race([ready, pause(20_000).then(() => { throw new Error('Tauri UI driver did not connect') })])
  return uiRequests(socket)
}

const click = (selector, pattern) => waitFor(() => control('click', { selector, pattern }), `${selector} ${pattern ?? ''}`)
const read = (selector, pattern) => control('read', { selector, pattern })
const assistant = (pattern) => read('.chat-assistant', pattern)
const collect = () => {
  if (!phase || !app?.pid || !endpoint || !daemon) return
  samples.push({ phase, ...snapshot({ app: app.pid, core: endpoint.pid, daemon, helper }) })
  samplesWork = samplesWork.then(() => writeFile(join(run, 'memory.json'), JSON.stringify(samples, null, 2)))
}
async function sample(label) {
  phase = label
  await pause(10_000)
  phase = null
}
async function stopApp() {
  if (!app) return
  const pid = app.pid
  app = null
  try { process.kill(pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  await waitFor(() => {
    try { process.kill(pid, 0); return false } catch (error) { return error.code === 'ESRCH' }
  }, 'Tauri app exit')
}

async function check() {
  control = await launch()
  endpoint = await waitFor(async () => {
    try {
      const found = JSON.parse(await readFile(paths.coreEndpoint, 'utf8'))
      rpc = await connectRpc(coreUrl(found))
      return found
    } catch { return null }
  }, 'authenticated core RPC')
  const { createConnection } = await import('node:net')
  daemonControl = createConnection(paths.daemonSocket)
  daemon = await new Promise((done, reject) => {
    let buffer = ''
    daemonControl.setTimeout(5000, () => reject(new Error('Daemon info timed out')))
    daemonControl.once('error', reject)
    daemonControl.on('data', (part) => {
      buffer += part
      const newline = buffer.indexOf('\n')
      if (newline >= 0) {
        const reply = JSON.parse(buffer.slice(0, newline))
        if (reply.result?.pid) done(reply.result.pid)
        else reject(new Error('Daemon did not report its PID'))
      }
    })
    daemonControl.on('connect', () => daemonControl.write('{"jsonrpc":"2.0","id":1,"method":"info","params":{}}\n'))
  })
  daemonControl.destroy()
  await waitFor(async () => {
    if (await read('.sidebar-add', '新建会话|New conversation') !== null) return true
    await control('click', { selector: 'button', pattern: '^返回 |^Back ' })
    return false
  }, 'React sidebar')
  await control('click', { selector: 'button', pattern: '^退出引导 |^Exit setup ' })
  interval = setInterval(collect, 1000)
  if (replayFrom) {
    const conversation = (await rpc.call('conversations.list', {})).find((item) => item.workspacePath === fixture)
    assert(conversation, 'The saved test conversation was not found')
    if (!await assistant('RUN_COMPLETE')) await click('.conversation-row')
    await waitFor(() => assistant('RUN_COMPLETE'), 'saved test transcript')
    console.log(`Tauri: identical saved conversation ${conversation.id}`)
    await pause(15_000)
    await sample('same-session-idle')
    await writeFile(join(run, 'result.json'), JSON.stringify({ conversation: conversation.id }, null, 2))
    return
  }
  await pause(15_000)
  await sample('cold-idle')

  const seed = await rpc.call('conversations.create', { agent: 'codex', projectPaths: [fixture], deferStart: true })
  await rpc.call('conversations.delete', { id: seed.id })
  await click('.sidebar-add', '新建会话|New conversation')
  console.log('Tauri: draft opened')
  await click('.chat-draft-agent', '^Codex')
  await click('.chat-draft-projects .chip-add-button')
  await click('button.menu-item', basename(fixture))
  console.log('Tauri: fixture selected')
  await click('.chat-options button.chat-picker', '权限|Permission|自动接受|Accept Edits')
  await click('button[role="menuitemradio"]', '逐项确认|Ask')

  const command = '/usr/bin/python3 -c "import time; time.sleep(8); print(348127)"'
  const prompt = `Use the exec tool to run exactly \`${command}\` once in the current project. Do not substitute another command. After it completes, answer with its output on the first line. Then write a 150-word explanation of how the command works, and end your answer with the exact text RUN_COMPLETE.`
  assert(await control('type', prompt), 'First message was not entered')
  phase = 'running'
  await click('.chat-input-card button.chat-input-button', '发送|Send')
  const approval = await waitFor(() => read('.chat-request[data-waiting]:has(.chat-approve-options)'), 'CLI command approval card', 90_000)
  assert.match(approval, /\/usr\/bin\/python3/)
  assert.match(approval, /import time; time\.sleep\(8\); print\(348127\)/)
  let approvalControl = control
  if (popupSmoke) {
    await control('requestPopup')
    approvalControl = await waitFor(() => popupControl, 'approval window WebView')
    const displayed = await waitFor(() => approvalControl('read', {
      selector: '.request-popup:not([hidden]) .chat-request[data-waiting]:has(.chat-approve-options)'
    }), 'approval window request')
    assert.match(displayed, /import time; time\.sleep\(8\); print\(348127\)/)
  }
  const options = await approvalControl('list', '.chat-request[data-waiting] .chat-approve-option')
  console.log(`Tauri: approval options ${JSON.stringify(options.map((option) => option.text.split('\n').slice(0, 3)))}`)
  await waitFor(() => approvalControl('click', {
    selector: '.chat-request[data-waiting] .chat-approve-option',
    pattern: '允许这一次|仅此一次|允许一次|Allow once|只允许这次'
  }), 'allow once option')
  phase = 'running'
  await waitFor(() => approvalControl('click', {
    selector: '.chat-request[data-waiting] .chat-approve-footer button'
  }), 'approval confirmation')

  const distinct = new Set()
  await waitFor(async () => {
    const replies = await control('list', '.chat-assistant')
    for (const reply of replies) if (reply.text) distinct.add(reply.text)
    return replies.some((reply) => reply.text.includes('348127') && reply.text.includes('RUN_COMPLETE'))
  }, 'streamed Codex response', 90_000)
  console.log('Tauri: approval card, confirmation, and Codex response')
  phase = null
  const conversation = (await rpc.call('conversations.list', {})).find((item) => item.workspacePath === fixture)
  assert(conversation?.sessionId, 'Codex did not open the fixture directory')
  await pause(8000)
  await stopApp()
  const priorCore = endpoint.pid
  control = await launch()
  endpoint = JSON.parse(await readFile(paths.coreEndpoint, 'utf8'))
  assert.equal(endpoint.pid, priorCore)
  await waitFor(() => read('.conversation-row'), 'stored conversation row')
  if (!await assistant('RUN_COMPLETE')) await click('.conversation-row')
  await waitFor(() => assistant('RUN_COMPLETE'), 'restored assistant response')
  console.log('Tauri: conversation restored after desktop quit')
  await pause(15_000)
  await sample('session-idle')
  const summary = { approval: true, popupApproval: popupSmoke, restored: true, streamingSnapshots: distinct.size, core: endpoint.pid, daemon }
  await writeFile(join(run, 'result.json'), JSON.stringify(summary, null, 2))
}

try {
  await check()
} catch (error) {
  if (control) {
    try {
      const details = await control('list', 'button, [contenteditable], .chat-approve-option, .chat-assistant')
      await writeFile(join(run, 'ui-diagnostic.json'), JSON.stringify(details, null, 2))
    } catch {}
  }
  throw error
} finally {
  clearInterval(interval)
  await samplesWork
  rpc?.close()
  daemonControl?.destroy()
  await stopApp()
  for (const pid of [endpoint?.pid, daemon]) {
    if (pid) {
      try { process.kill(pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
    }
  }
  for (const socket of server?.clients ?? []) socket.terminate()
  server?.close()
}
