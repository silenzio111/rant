import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateAntumiHome, shouldSkip } from './home-migration'
import { antumiPaths } from '../../protocol/src/node/paths'

const roots: string[] = []

async function root(): Promise<string> {
  const value = await mkdtemp(path.join(os.tmpdir(), 'rant-migration-'))
  roots.push(value)
  return value
}

afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  await Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true })))
})

describe('Rant home migration', () => {
  it('copies Antumi data, skips live endpoints, and rewrites stored home paths', async () => {
    const directory = await root()
    const source = path.join(directory, '.antumi')
    const target = path.join(directory, '.rant')
    await mkdir(path.join(source, 'browser'), { recursive: true })
    await mkdir(path.join(source, 'logs'), { recursive: true })
    await mkdir(path.join(source, 'worktrees', 'task'), { recursive: true })
    await mkdir(path.join(source, 'sessions'), { recursive: true })
    await writeFile(path.join(source, 'core.json'), '{}')
    await writeFile(path.join(source, 'logs', 'core.log'), 'old log')
    await writeFile(path.join(source, 'browser', 'host.json'), '{}')
    await writeFile(path.join(source, 'worktrees', 'task', 'README.md'), 'keep')
    await writeFile(path.join(source, 'chat-settings.json'), '{"suggest":false}')

    const database = new DatabaseSync(path.join(source, 'antumi.db'))
    database.exec('CREATE TABLE paths (cwd TEXT, json TEXT)')
    database.prepare('INSERT INTO paths VALUES (?, ?)').run(
      path.join(source, 'worktrees', 'task'),
      JSON.stringify({ projectPaths: [path.join(source, 'worktrees', 'task')], session: path.join(source, 'sessions') })
    )
    database.close()

    await migrateAntumiHome(source, target)

    expect(await readFile(path.join(source, 'worktrees', 'task', 'README.md'), 'utf8')).toBe('keep')
    expect(await readFile(path.join(target, 'chat-settings.json'), 'utf8')).toBe('{"suggest":false}')
    await expect(stat(path.join(target, 'worktrees'))).rejects.toThrow()
    expect(await readFile(path.join(source, 'antumi.db'))).toBeTruthy()
    await expect(stat(path.join(target, 'core.json'))).rejects.toThrow()
    await expect(stat(path.join(target, 'logs'))).rejects.toThrow()
    await expect(stat(path.join(target, 'browser', 'host.json'))).rejects.toThrow()
    expect(shouldSkip('daemon-v3.sock')).toBe(true)

    const migrated = new DatabaseSync(path.join(target, 'antumi.db'))
    const row = migrated.prepare('SELECT cwd, json FROM paths').get()
    expect(row?.cwd).toBe(path.join(source, 'worktrees', 'task'))
    expect(JSON.parse(String(row?.json))).toEqual({ projectPaths: [path.join(source, 'worktrees', 'task')], session: path.join(target, 'sessions') })
    expect(migrated.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    migrated.close()
  })

  it('does not overwrite an existing Rant directory', async () => {
    const directory = await root()
    const source = path.join(directory, '.antumi')
    const target = path.join(directory, '.rant')
    await mkdir(source, { recursive: true })
    await mkdir(target, { recursive: true })
    await writeFile(path.join(target, 'keep.txt'), 'keep')

    await expect(migrateAntumiHome(source, target)).rejects.toThrow('目标目录已存在')
    expect(await readFile(path.join(target, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('leaves both paths alone while the Antumi daemon is listening', async () => {
    const directory = await root()
    const source = path.join(directory, '.antumi')
    const target = path.join(directory, '.rant')
    await mkdir(source)
    const daemon = createServer()
    const socket = antumiPaths(source).daemonSocket
    await new Promise<void>((resolve, reject) => {
      daemon.once('error', reject)
      daemon.listen(socket, resolve)
    })
    try {
      await expect(migrateAntumiHome(source, target)).rejects.toThrow('停止 Antumi')
      await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await new Promise<void>((resolve) => daemon.close(() => resolve()))
    }
  })
})
