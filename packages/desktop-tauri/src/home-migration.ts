import { cp, lstat, mkdtemp, open, readdir, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { backup, DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import path, { basename, join, relative, resolve } from 'node:path'
import { daemonPresence, readCoreEndpoint, runningCore } from '../../protocol/src/node'

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

async function exists(pathname: string): Promise<boolean> {
  try {
    await lstat(pathname)
    return true
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false
    throw error
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCode(error) !== 'ESRCH'
  }
}

function activeBackendMessage(): Error {
  return new Error('请等待正在运行的任务结束，并停止 Antumi 的 core 和 daemon 后重新打开 Rant。退出窗口后，后台仍会运行。')
}

async function ensureAntumiStopped(home: string): Promise<void> {
  const endpoint = await readCoreEndpoint(home)
  if (endpoint && processAlive(endpoint.pid)) throw activeBackendMessage()
  if (await runningCore(home)) throw activeBackendMessage()
  if (await daemonPresence(home) !== 'gone') throw activeBackendMessage()
}

function replaceHomePath(value: string, source: string, target: string): string {
  const worktrees = join(source, 'worktrees')
  if (value === worktrees || value.startsWith(`${worktrees}${path.sep}`)) return value
  if (value === source || value.startsWith(`${source}${path.sep}`)) {
    return `${target}${value.slice(source.length)}`
  }
  return value
}

function rewritePathValues(value: unknown, source: string, target: string): { value: unknown; changed: boolean } {
  if (typeof value === 'string') {
    const replacement = replaceHomePath(value, source, target)
    if (replacement !== value) return { value: replacement, changed: true }
    return { value, changed: false }
  }
  if (Array.isArray(value)) {
    let changed = false
    const rewritten = value.map((entry) => {
      const result = rewritePathValues(entry, source, target)
      changed ||= result.changed
      return result.value
    })
    return { value: rewritten, changed }
  }
  if (typeof value === 'object' && value !== null) {
    let changed = false
    const rewritten: Record<string, unknown> = Object.create(null)
    for (const [key, entry] of Object.entries(value)) {
      const result = rewritePathValues(entry, source, target)
      rewritten[key] = result.value
      changed ||= result.changed
    }
    return { value: rewritten, changed }
  }
  return { value, changed: false }
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

function migrateDatabasePaths(databasePath: string, source: string, target: string): void {
  const database = new DatabaseSync(databasePath)
  try {
    const tables = database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    database.exec('BEGIN IMMEDIATE')
    try {
      for (const table of tables) {
        if (typeof table.name !== 'string' || (typeof table.sql === 'string' && table.sql.startsWith('CREATE VIRTUAL TABLE'))) continue
        const tableName = table.name
        const quotedTable = quoteIdentifier(tableName)
        const columns = database.prepare(`PRAGMA table_info(${quotedTable})`).all()
        for (const column of columns) {
          if (typeof column.name !== 'string' || typeof column.type !== 'string' || !column.type.toUpperCase().includes('TEXT')) continue
          const columnName = column.name
          if (columnName === 'text' || columnName === 'title') continue
          const quotedColumn = quoteIdentifier(columnName)
          const values = database.prepare(
            `SELECT DISTINCT ${quotedColumn} AS value FROM ${quotedTable} WHERE typeof(${quotedColumn}) = 'text' AND instr(${quotedColumn}, ?) > 0`
          ).all(source)
          const update = database.prepare(`UPDATE ${quotedTable} SET ${quotedColumn} = ? WHERE ${quotedColumn} = ?`)
          for (const row of values) {
            if (typeof row.value !== 'string') continue
            let replacement = replaceHomePath(row.value, source, target)
            if (replacement === row.value) {
              try {
                const parsed: unknown = JSON.parse(row.value)
                const rewritten = rewritePathValues(parsed, source, target)
                if (rewritten.changed) replacement = JSON.stringify(rewritten.value)
              } catch {
                continue
              }
            }
            if (replacement !== row.value) update.run(replacement, row.value)
          }
        }
      }
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    const integrity = database.prepare('PRAGMA integrity_check').get()
    if (integrity?.integrity_check !== 'ok') throw new Error('迁移后的 Antumi 数据库完整性检查失败。')
  } finally {
    database.close()
  }
}

export function shouldSkip(relativePath: string): boolean {
  return relativePath === 'core.json'
    || relativePath === 'antumi.db'
    || relativePath === 'antumi.db-wal'
    || relativePath === 'antumi.db-shm'
    || relativePath === 'antumi.db-journal'
    || relativePath === 'logs'
    || relativePath === 'worktrees'
    || relativePath === join('browser', 'host.json')
    || basename(relativePath).endsWith('.sock')
}

async function acquireLock(lockPath: string): Promise<() => Promise<void>> {
  try {
    const lock = await open(lockPath, 'wx', 0o600)
    await lock.writeFile(`${process.pid}\n`)
    await lock.sync()
    return async () => {
      await lock.close()
      await unlink(lockPath).catch(() => {})
    }
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
    const lockPid = Number.parseInt(await readFile(lockPath, 'utf8').catch(() => ''), 10)
    if (!Number.isInteger(lockPid) || processAlive(lockPid)) {
      throw new Error('Rant 数据迁移正在进行或锁状态不明，请稍后重试。')
    }
    await unlink(lockPath)
    return acquireLock(lockPath)
  }
}

export async function migrateAntumiHome(source: string, target: string): Promise<void> {
  if (await exists(target)) throw new Error(`目标目录已存在，未覆盖：${target}`)
  await ensureAntumiStopped(source)
  const staging = await mkdtemp(`${target}.migrating-`)
  try {
    for (const name of await readdir(source)) {
      const relativePath = name
      if (shouldSkip(relativePath)) continue
      await cp(join(source, name), join(staging, name), {
        recursive: true,
        preserveTimestamps: true,
        filter: (entry) => !shouldSkip(relative(source, entry))
      })
    }
    const originalDatabase = join(source, 'antumi.db')
    if (await exists(originalDatabase)) {
      const databasePath = join(staging, 'antumi.db')
      const original = new DatabaseSync(originalDatabase, { readOnly: true })
      try {
        await backup(original, databasePath)
      } finally {
        original.close()
      }
      migrateDatabasePaths(databasePath, source, target)
    }
    await writeFile(join(staging, '.rant-home-ready'), '1\n', { mode: 0o600 })
    await ensureAntumiStopped(source)
    if (await exists(target)) throw new Error(`目标目录已存在，未覆盖：${target}`)
    await rename(staging, target)
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

export async function prepareHome(configuredHome = process.env.ANTUMI_HOME): Promise<void> {
  const userHome = await realpath(homedir())
  const source = join(userHome, '.antumi')
  const target = resolve(configuredHome || join(userHome, '.rant'))
  if (target !== join(userHome, '.rant')) return
  if (await exists(join(target, 'antumi.db')) || await exists(join(target, '.rant-home-ready'))) return
  if (!(await exists(source))) return
  if (await exists(target)) throw new Error(`Rant 数据目录已存在但尚未初始化，未合并 Antumi 数据：${target}`)

  const releaseLock = await acquireLock(join(userHome, '.rant-migration.lock'))
  try {
    if (await exists(join(target, 'antumi.db'))) return
    if (await exists(join(target, '.rant-home-ready'))) return
    if (await exists(target)) throw new Error(`Rant 数据目录已存在但尚未初始化，未合并 Antumi 数据：${target}`)
    if (!(await exists(source))) return
    await migrateAntumiHome(source, target)
    console.log(`Imported Antumi data into ${target}; original data remains at ${source}`)
  } finally {
    await releaseLock()
  }
}

