import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, open, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { connectRpc, coreUrl } from '../protocol/src/index.ts'

const [backendInput, outputInput, ...sizes] = process.argv.slice(2)
assert(process.platform === 'darwin' && backendInput && outputInput,
  'Usage: node --import tsx packages/desktop-tauri/profile-core.mjs BUNDLED_BACKEND OUTPUT [EVENT_COUNTS...]')
const counts = sizes.length ? sizes.map(Number) : [0, 5000, 50000]
assert(counts.every((count) => Number.isSafeInteger(count) && count >= 0 && count <= 50000), 'Expected event counts from 0 to 50000')
const backend = resolve(backendInput)
await mkdir(resolve(outputInput), { recursive: true })
const run = await mkdtemp(join(resolve(outputInput), 'core-'))
const helper = join(run, 'process-memory')
execFileSync('/usr/bin/xcrun', ['clang', '-O2', fileURLToPath(new URL('./process-memory.c', import.meta.url)), '-o', helper])
console.log(run)

const fixtureStart = Date.now() - 60_000

async function generateHistory(home, count) {
  const sessions = join(home, '.codex', 'sessions')
  await mkdir(sessions, { recursive: true })
  for (let offset = 0; offset < count; offset += 200) {
    const session = `synthetic-${offset}`
    const lines = [JSON.stringify({ type: 'session_meta', payload: { id: session, model: 'gpt-6.1-sol' } })]
    for (let event = 1; event <= Math.min(200, count - offset); event++) {
      lines.push(JSON.stringify({ type: 'event_msg', timestamp: new Date(fixtureStart + offset + event).toISOString(), payload: {
        type: 'token_count', info: {
          total_token_usage: { input_tokens: event * 10 },
          last_token_usage: { input_tokens: 10, output_tokens: 2 }
        }
      } }))
    }
    await writeFile(join(sessions, `${session}.jsonl`), `${lines.join('\n')}\n`)
  }
}

async function measure(count) {
  const directory = await mkdtemp(join(run, `${count}-`))
  const home = join(directory, 'home')
  const data = join(directory, 'data')
  await generateHistory(home, count)
  const log = await open(join(directory, 'core.log'), 'w', 0o600)
  const startedAt = performance.now()
  const core = spawn(join(backend, 'node'), [join(backend, 'core.mjs')], {
    cwd: home,
    env: { HOME: home, CODEX_HOME: join(home, '.codex'), ANTUMI_HOME: data, PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['ignore', log.fd, log.fd]
  })
  const exited = once(core, 'exit')
  void exited.catch(() => {})
  const samples = []
  const timing = {}
  let rpc
  let phase = 'startup-scan'
  const collect = () => {
    if (!core.pid || core.exitCode !== null || core.signalCode !== null) return
    const [, , footprintBytes] = execFileSync(helper, [String(core.pid)], { encoding: 'utf8' }).trim().split(' ').map(Number)
    if (footprintBytes >= 0) samples.push({ phase, at: Date.now(), footprintBytes })
  }
  const timer = setInterval(collect, 50)
  async function settle(label) {
    phase = label
    await pause(4000)
  }
  async function bounded(label, action) {
    const abort = new AbortController()
    try {
      return await Promise.race([action(), pause(30_000, undefined, { signal: abort.signal }).then(() => {
        throw new Error(`Timed out: ${label}`)
      })])
    } finally { abort.abort() }
  }
  async function call(label, action) {
    phase = label
    const start = performance.now()
    const result = await bounded(label, action)
    timing[label] = Math.round(performance.now() - start)
    collect()
    return result
  }
  try {
    await once(core, 'spawn')
    const deadline = Date.now() + 15_000
    let endpoint
    while (!endpoint && Date.now() < deadline && core.exitCode === null && core.signalCode === null) {
      endpoint = await readFile(join(data, 'core.json'), 'utf8').then(JSON.parse, () => null)
      if (!endpoint) await pause(50)
    }
    assert.equal(endpoint?.pid, core.pid, `Core did not start; inspect ${directory}`)
    rpc = await bounded('core handshake', () => connectRpc(coreUrl(endpoint)))
    const scan = await call('startup-scan', () => rpc.call('usage.scan', {}))
    timing.startupMs = Math.round(performance.now() - startedAt)
    assert.deepEqual(scan.errors, [])
    assert.equal(scan.files, Math.ceil(count / 200))
    await settle('after-startup')
    await call('incremental-scan', () => rpc.call('usage.scan', {}))
    await settle('after-incremental')
    for (let attempt = 1; attempt <= 3; attempt++) {
      const history = await call(`history-${attempt}`, () => rpc.call('usage.history', { range: 7, timeZone: 'UTC' }))
      assert.equal(history.totals.requests, count)
    }
    await settle('after-history')
  } finally {
    clearInterval(timer)
    await log.close()
    rpc?.close()
    if (core.pid && core.exitCode === null && core.signalCode === null) {
      core.kill('SIGTERM')
      const force = setTimeout(() => core.kill('SIGKILL'), 5000)
      try { await exited } finally { clearTimeout(force) }
    }
    await writeFile(join(directory, 'profile.json'), JSON.stringify({ count, timing, samples }, null, 2))
  }
  const mib = (bytes) => Number((bytes / 1048576).toFixed(1))
  console.log(`${count} events: ${directory}`)
  console.table(Object.entries(Object.groupBy(samples, (sample) => sample.phase)).map(([label, rows]) => {
    const sorted = rows.map((row) => row.footprintBytes).sort((first, second) => first - second)
    const middle = Math.floor(rows.length / 2)
    return { phase: label, samples: rows.length, medianMiB: mib((sorted[middle] + sorted[Math.floor((rows.length - 1) / 2)]) / 2),
      peakMiB: mib(sorted.at(-1)), rpcMs: timing[label] }
  }))
}

for (const count of counts) await measure(count)
