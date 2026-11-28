import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export function snapshot({ app, core, daemon, helper }) {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' }).trim().split('\n')
    .flatMap((line) => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/)
      return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), rssBytes: Number(match[3]) * 1024, command: match[4] }] : []
    })
  const backend = new Set([core, daemon])
  for (const row of rows) {
    if (row.command.includes('.WebKit.') || row.command.includes('/WebKit.framework/')) row.webKit = true
  }
  const extras = rows.filter((row) => row.webKit).map((row) => row.pid)
  const read = (pids) => new Map(execFileSync(helper, pids.map(String), { encoding: 'utf8' }).trim().split('\n')
    .map((line) => line.split(' ').map(Number)).map(([pid, responsible, footprint]) => [pid, { responsible, footprint }]))
  const owners = read(extras)
  const shell = new Set([app, ...extras.filter((pid) => owners.get(pid)?.responsible === app)])
  for (let changed = true; changed;) {
    changed = false
    for (const row of rows) {
      if (backend.has(row.ppid) && !backend.has(row.pid)) {
        backend.add(row.pid)
        changed = true
      } else if (shell.has(row.ppid) && !shell.has(row.pid) && !backend.has(row.pid)) {
        shell.add(row.pid)
        changed = true
      }
    }
  }
  const memory = read([...new Set([...shell, ...backend])])
  const processes = rows.filter((row) => shell.has(row.pid) || backend.has(row.pid)).map((row) => ({
    ...row,
    group: backend.has(row.pid) ? 'backend' : 'desktop',
    footprintBytes: memory.get(row.pid)?.footprint ?? -1,
    responsible: memory.get(row.pid)?.responsible ?? -1
  }))
  const missing = [app, core, daemon].filter((pid) => !processes.some((row) => row.pid === pid))
  const total = (group) => ({
    rssBytes: group.reduce((total, row) => total + row.rssBytes, 0),
    footprintBytes: group.some((row) => row.footprintBytes < 0)
      ? null : group.reduce((total, row) => total + row.footprintBytes, 0)
  })
  return { at: new Date().toISOString(), desktop: total(processes.filter((row) => row.group === 'desktop')), full: total(processes), missing, processes }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [app, core, daemon, helper] = process.argv.slice(2)
  if (!app || !core || !daemon || !helper) throw new Error('Usage: node measure.mjs APP_PID CORE_PID DAEMON_PID MEMORY_HELPER')
  console.log(JSON.stringify(snapshot({ app: Number(app), core: Number(core), daemon: Number(daemon), helper })))
}
