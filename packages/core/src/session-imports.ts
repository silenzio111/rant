import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AGENT_KINDS, type AgentKind, type Conversation, type ConversationStage, type ExternalSession, type ExternalSessionRef } from '@antumi/protocol'
import type { Transcript, TranscriptSource, TranscriptSummary } from './agent-transcripts'
import type { AttachmentStore } from './attachment-store'
import { adapterOf } from './agents'
import type { ConversationService } from './conversation-service'
import type { ConversationStore, ImportedItem, SessionImport } from './conversation-store'
import { Rejection } from './rejection'

const MAX_LISTED = 500
const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const SETTLE_MS = 2_000
export type TranscriptOrigin = { agent: AgentKind; transcripts: TranscriptSource }
type Found = TranscriptSummary & { agent: AgentKind }
const nativeId = (summary: TranscriptSummary) => summary.nativeSessionId === undefined ? summary.sessionId : summary.nativeSessionId
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const messageKey = (message: Pick<Transcript['messages'][number], 'ref' | 'role'>) => `message:${message.ref}:${message.role}`
function manifest(transcript: Transcript, stageId: string | null): ImportedItem[] {
  return [
    ...transcript.entries.map(({ item }) => ({ key: `item:${item.id}`, fingerprint: fingerprint(item), stageId })),
    ...transcript.messages.map(({ at: _at, turnId: _turn, ...message }) => ({ key: messageKey(message), fingerprint: fingerprint(message), stageId }))
  ]
}
export function transcriptOrigins(): TranscriptOrigin[] {
  return AGENT_KINDS.flatMap((agent) => {
    const { transcripts } = adapterOf(agent)
    return transcripts ? [{ agent, transcripts }] : []
  })
}
function inside(dir: string, file: string): boolean {
  const relative = path.relative(dir, file)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}
async function isDirectory(dir: string): Promise<boolean> {
  return path.isAbsolute(dir) && ((await stat(dir).catch(() => null))?.isDirectory() ?? false)
}

export class SessionImports {
  private queue: Promise<unknown> = Promise.resolve()
  private warnings: Array<{ agent: AgentKind; message: string }> = []
  private readonly nativeModified = new Map<string, number>()
  constructor(
    private readonly store: ConversationStore,
    private readonly conversations: Pick<ConversationService, 'create' | 'get' | 'importStage' | 'stageChatItems'>,
    private readonly antumiHome: string,
    private readonly origins: readonly TranscriptOrigin[] = transcriptOrigins(),
    private readonly scratch: readonly string[] = [os.tmpdir(), '/tmp', '/private/tmp'],
    private readonly attachments?: AttachmentStore,
    private readonly now: () => number = Date.now
  ) {}

  diagnostics(): Array<{ agent: AgentKind; message: string }> { return [...this.warnings] }

  list(): Promise<ExternalSession[]> { return this.serialize(() => this.listNow()) }

  private async listNow(): Promise<ExternalSession[]> {
    const scanned = await this.scan()
    for (const record of this.store.sessionImports()) {
      const current = this.conversations.get(record.conversationId)
      if (!current.sessionId && !current.starting) {
        try { await this.observeEnded(record, scanned) } catch { this.warnings.push({ agent: record.agent, message: '无法核对已导入会话的更新，请稍后重试。' }) }
      }
    }
    const imports = this.imports()
    const since = this.now() - RECENT_WINDOW_MS
    return Promise.all(scanned.filter((summary) => summary.modifiedAt >= since).slice(0, MAX_LISTED).map(async (summary): Promise<ExternalSession> => {
      const record = imports.get(`${summary.agent}:${summary.sessionId}`)
      return {
        agent: summary.agent, sessionId: summary.sessionId, cwd: summary.cwd, title: summary.title, firstPrompt: summary.firstPrompt,
        startedAt: summary.startedAt, updatedAt: summary.modifiedAt,
        status: !record ? 'new' : this.updated(summary, record) ? 'updated' : 'imported', conversationId: record?.conversationId ?? null,
        problem: await isDirectory(summary.cwd) ? null : 'missing-cwd',
        ...(summary.source ? { source: summary.source } : {}),
        continuation: nativeId(summary) === null || adapterOf(summary.agent).session.nativeResume === false ? 'handoff' : 'native'
      }
    }))
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => {}).then(work)
    this.queue = run
    return run
  }

  import(refs: readonly ExternalSessionRef[]): Promise<Conversation[]> { return this.serialize(() => this.importNow(refs)) }

  syncConversations(id?: string): Promise<{ checked: number; skipped: number; failed: number }> {
    return this.serialize(async () => {
      const result = { checked: 0, skipped: 0, failed: 0 }
      const records = this.store.sessionImports().filter((record) => id === undefined || record.conversationId === id)
      const stages = id === undefined ? this.store.usageStages() : this.store.stages(id)
      const latest = new Map(stages.map((stage) => [`${stage.conversationId}:${stage.agent}`, stage]))
      const native = [...latest.values()].filter((stage) => stage.providerSessionId && this.origins.some((origin) => origin.agent === stage.agent))
      if (!records.length && !native.length) return result
      const linkedIds = new Map<AgentKind, Set<string>>()
      for (const record of records) {
        const ids = linkedIds.get(record.agent) ?? new Set<string>()
        ids.add(record.sessionId)
        linkedIds.set(record.agent, ids)
      }
      for (const stage of native) {
        const ids = linkedIds.get(stage.agent) ?? new Set<string>()
        ids.add(stage.providerSessionId!)
        linkedIds.set(stage.agent, ids)
      }
      const agents = new Set([...records.map((record) => record.agent), ...linkedIds.keys()])
      const found = await this.scan(agents, linkedIds)
      const imported = this.imports()
      const sync = async (conversationId: string, work: () => Promise<void>) => {
        try {
          const current = this.conversations.get(conversationId)
          if (current.sessionId || current.starting) throw new Rejection('conversation-running')
          await work()
          result.checked++
        } catch (error) {
          if (error instanceof Rejection && error.reason === 'conversation-running') result.skipped++
          else {
            result.failed++
            console.error('[antumi-core] syncing conversation failed:', error)
          }
        }
      }
      for (const record of records) {
        const summary = found.find((entry) => entry.agent === record.agent && entry.sessionId === record.sessionId)
        if (!summary) {
          result.skipped++
          continue
        }
        await sync(record.conversationId, async () => {
          if (summary.modifiedAt > record.sourceModifiedAt) await this.importNow([record], found)
        })
      }
      for (const stage of native) {
        const summary = found.find((entry) => entry.agent === stage.agent && nativeId(entry) === stage.providerSessionId)
        if (!summary) {
          result.skipped++
          continue
        }
        if (imported.has(`${stage.agent}:${summary.sessionId}`)) continue
        await sync(stage.conversationId, () => this.syncNative(stage, summary))
      }
      return result
    })
  }

  private async syncNative(stage: ConversationStage, summary: Found): Promise<void> {
    const key = `${stage.agent}:${stage.providerSessionId}`
    const hasObservations = this.store.importedItems(stage.agent, summary.sessionId).length > 0
    if (hasObservations && this.nativeModified.get(key) === summary.modifiedAt) return
    const stages = this.store.usageStages(stage.providerSessionId!).filter((entry) => entry.agent === stage.agent)
    if (stages.some((entry) => entry.conversationId !== stage.conversationId)) return
    const origin = this.origins.find((entry) => entry.agent === stage.agent)!
    const transcript = await origin.transcripts.read(summary.file, this.attachments)
    const localStages = stages.filter((entry) => entry.sessionId !== null)
    const localIds = new Set(localStages.map((entry) => entry.id))
    const localTurns = new Set(localStages.flatMap((entry) => this.conversations.stageChatItems(stage.conversationId, entry.id)
      .flatMap((item) => item.kind === 'turn' && item.providerRef ? [item.providerRef] : [])))
    const localPrompts = this.store.messages(stage.conversationId).filter((message) => message.role === 'user' && localIds.has(message.stageId))
    const observed = new Set(this.store.importedItems(stage.agent, summary.sessionId).map((item) => item.key))
    const observedTurns = new Set(transcript.entries.flatMap(({ turnId, item }) =>
      turnId && item.kind === 'user' && observed.has(`item:${item.id}`) ? [turnId] : []))
    const newTurns = new Set<string>()
    for (const message of transcript.messages) {
      if (message.role !== 'user' || !message.turnId || localTurns.has(message.turnId) || observedTurns.has(message.turnId)) continue
      if (!localPrompts.some((local) => local.text === message.text && Math.abs(local.createdAt - message.at) <= SETTLE_MS)) newTurns.add(message.turnId)
    }
    const hasTurns = transcript.messages.some((message) => message.turnId !== undefined)
    const external = ({ turnId, at }: { turnId?: string; at: number }) => hasTurns
      ? turnId !== undefined && newTurns.has(turnId)
      : at > 0 && !localStages.some((entry) => at >= entry.startedAt && at <= (entry.endedAt ?? Infinity) + SETTLE_MS)
    const outside = { entries: transcript.entries.filter(external), messages: transcript.messages.filter(external) }
    const record = { agent: stage.agent, sessionId: summary.sessionId, conversationId: stage.conversationId, importedThrough: 0, sourceModifiedAt: 0 }
    if (outside.entries.some((entry) => entry.item.kind === 'user')) {
      this.seedLegacy(record, stage.providerSessionId!)
      this.merge(record, { ...summary, account: stage.account, backend: stage.backend }, outside, true)
    }
    if (!hasObservations) this.store.recordImportedItems(record, manifest(transcript, null))
    this.nativeModified.set(key, summary.modifiedAt)
  }

  // A durable before/after boundary also works when a provider gives every turn the same clock.
  beforeResume(id: string, agent: AgentKind, providerSessionId: string): Promise<void> {
    return this.serialize(async () => {
      const record = this.store.sessionImports().find((entry) => entry.conversationId === id && entry.agent === agent)
      if (!record) return
      const summary = (await this.scan()).find((entry) => entry.agent === agent && entry.sessionId === record.sessionId && nativeId(entry) === providerSessionId)
      const origin = this.origins.find((entry) => entry.agent === agent)
      if (!summary || !origin) return
      const transcript = await origin.transcripts.read(summary.file, this.attachments)
      this.store.saveImportObservation(record, manifest(transcript, null))
    }).catch((error: unknown) => { console.error('[antumi-core] observing session before resume failed:', error) })
  }

  afterResume(id: string): Promise<void> {
    return this.serialize(async () => {
      const record = this.store.sessionImports().find((entry) => entry.conversationId === id)
      if (record) await this.observeEnded(record, await this.scan())
    }).catch((error: unknown) => { console.error('[antumi-core] observing session after resume failed:', error) })
  }

  private async observeEnded(record: SessionImport, found: Found[]): Promise<void> {
    const before = this.store.importObservation(record.conversationId)
    if (!before) return
    const summary = found.find((entry) => entry.agent === record.agent && entry.sessionId === record.sessionId)
    const origin = this.origins.find((entry) => entry.agent === record.agent)
    if (!summary || !origin) return
    const transcript = await origin.transcripts.read(summary.file, this.attachments)
    const previous = new Map(before.map((item) => [item.key, item.fingerprint]))
    this.store.recordImportedItems(record, manifest(transcript, null).filter((item) => previous.get(item.key) !== item.fingerprint))
    this.store.clearImportObservation(record.conversationId)
  }

  private async importNow(refs: readonly ExternalSessionRef[], scanned?: Found[]): Promise<Conversation[]> {
    const found = scanned ?? await this.scan()
    const done: Conversation[] = []
    for (const ref of refs) {
      if (!ref.sessionId || ref.sessionId.length > 200 || /[\x00-\x1f/\\]|\.\./.test(ref.sessionId)) throw new Rejection('invalid-params', 'not a session id')
      const summary = found.find((each) => each.agent === ref.agent && each.sessionId === ref.sessionId)
      const origin = this.origins.find((each) => each.agent === ref.agent)
      if (!summary || !origin) throw new Rejection('session-not-found', '找不到这个会话')
      const record = this.imports().get(`${summary.agent}:${summary.sessionId}`)
      if (!record && !await isDirectory(summary.cwd)) throw new Rejection('invalid-workspace', `会话所在的目录已不存在：${summary.cwd}`)
      const current = record ? this.conversations.get(record.conversationId) : null
      if (current?.sessionId || current?.starting) throw new Rejection('conversation-running')
      if (record) await this.observeEnded(record, found)
      const transcript = await origin.transcripts.read(summary.file, this.attachments)
      if (!transcript.entries.some((entry) => entry.item.kind === 'user')) throw new Rejection('session-empty', '会话没有可导入的消息')
      const through = transcript.entries.reduce((max, entry) => Math.max(max, entry.at), record?.importedThrough ?? 0)
      let conversation: Conversation
      if (!record) {
        const created = await this.conversations.create(summary.agent, [summary.cwd], undefined, { deferStart: true })
        conversation = this.conversations.importStage(created.id, summary.agent, nativeId(summary), transcript, { text: summary.title, locked: summary.named }, undefined, { account: summary.account ?? null, backend: summary.backend ?? null })
        const saved = { agent: summary.agent, sessionId: summary.sessionId, conversationId: conversation.id, importedThrough: through, sourceModifiedAt: summary.modifiedAt }
        this.store.recordSessionImport(saved)
        const stage = this.store.stages(conversation.id).at(-1)!
        this.store.recordImportedItems(saved, manifest(transcript, stage.id))
      } else {
        this.seedLegacy(record)
        conversation = this.merge(record, summary, transcript)
      }
      this.store.recordSessionImport({ agent: summary.agent, sessionId: summary.sessionId, conversationId: conversation.id, importedThrough: through, sourceModifiedAt: summary.modifiedAt })
      done.push(conversation)
    }
    return done
  }

  private merge(record: SessionImport, summary: Found, transcript: Transcript, filtered = false): Conversation {
        const known = new Map(this.store.importedItems(record.agent, record.sessionId).map((item) => [item.key, item]))
        const groups = new Map<string | null, Transcript>()
        const entries = new Map(transcript.entries.map((entry) => [`item:${entry.item.id}`, entry]))
        const messages = new Map(transcript.messages.map((message) => [messageKey(message), message]))
        const turnStages = new Map<string, string | null>()
        let userStage: string | null = null
        for (const entry of transcript.entries) {
          if (entry.item.kind === 'user') userStage = known.get(`item:${entry.item.id}`)?.stageId ?? null
          turnStages.set(`item:${entry.item.id}`, userStage)
        }
        for (const message of transcript.messages) turnStages.set(messageKey(message), known.get(`item:u:${message.ref}`)?.stageId ?? null)
        const changed = manifest(transcript, null).filter((item) => {
          const old = known.get(item.key)
          if (old?.stageId === null || old?.fingerprint === item.fingerprint) return false
          const at = entries.get(item.key)?.at ?? messages.get(item.key)?.at
          return filtered || old !== undefined || summary.clockless || at === undefined || !this.ranHere(record.conversationId, at)
        })
        for (const item of changed) {
          const stageId = known.get(item.key)?.stageId ?? turnStages.get(item.key) ?? null
          const group = groups.get(stageId) ?? { entries: [], messages: [] }
          const entry = entries.get(item.key)
          const message = messages.get(item.key)
          if (entry) group.entries.push(entry)
          if (message) group.messages.push(message)
          groups.set(stageId, group)
        }
        let conversation = this.conversations.get(record.conversationId)
        for (const [existingStageId, group] of groups) {
          conversation = this.conversations.importStage(record.conversationId, summary.agent, nativeId(summary), group, null,
            existingStageId ? { stageId: existingStageId, order: transcript.entries.map((entry) => entry.item.id) } : undefined,
            { account: summary.account ?? null, backend: summary.backend ?? null })
          const stageId = existingStageId ?? this.store.stages(conversation.id).at(-1)!.id
          this.store.recordImportedItems(record, manifest(group, stageId))
        }
    return conversation
  }

  private seedLegacy(record: SessionImport, providerSessionId?: string): void {
    if (this.store.importedItems(record.agent, record.sessionId).length) return
    for (const stage of this.store.stages(record.conversationId).filter((stage) => stage.sessionId === null && (providerSessionId === undefined || providerSessionId === stage.providerSessionId))) {
      const entries = this.conversations.stageChatItems(record.conversationId, stage.id).map(({ stageId: _stage, revision: _revision, at, ...item }) => ({ at, item }))
      const messages = this.store.messages(record.conversationId).filter((message) => message.stageId === stage.id).map((message) => ({
        at: message.createdAt, role: message.role, text: message.text, ref: message.eventKey.replace(/^chat:/, '').replace(/:(user|assistant)$/, '')
      }))
      this.store.recordImportedItems(record, manifest({ entries, messages }, stage.id))
    }
  }

  private updated(summary: Found, record: SessionImport): boolean {
    return summary.modifiedAt > record.sourceModifiedAt && !this.ranHere(record.conversationId, summary.modifiedAt)
  }
  private ranHere(conversationId: string, at: number): boolean {
    return this.store.stages(conversationId).some((stage) => stage.sessionId !== null && at >= stage.startedAt && at <= (stage.endedAt ?? Infinity) + SETTLE_MS)
  }
  private imports(): Map<string, SessionImport> {
    return new Map(this.store.sessionImports().map((record) => [`${record.agent}:${record.sessionId}`, record]))
  }
  private async scan(agents?: ReadonlySet<AgentKind>, linkedIds?: ReadonlyMap<AgentKind, ReadonlySet<string>>): Promise<Found[]> {
    const warnings: typeof this.warnings = []
    const origins = agents ? this.origins.filter(({ agent }) => agents.has(agent)) : this.origins
    const scanned = await Promise.all(origins.map(async ({ agent, transcripts }) => {
      try {
        const summaries = await transcripts.scan(linkedIds?.get(agent))
        warnings.push(...(transcripts.diagnostics?.() ?? []).map((message) => ({ agent, message })))
        return summaries.map((summary): Found => ({ ...summary, agent }))
      } catch {
        warnings.push({ agent, message: '无法读取会话来源，请检查文件权限、数据库占用或版本兼容性。' })
        return []
      }
    }))
    if (!agents) this.warnings = warnings
    const owned = linkedIds ? null : this.store.providerSessions()
    const imported = this.imports()
    const seen = new Set<string>()
    return scanned.flat().filter((summary) => {
      const key = `${summary.agent}:${summary.sessionId}`
      if (imported.has(key)) return true
      const provider = nativeId(summary)
      if (linkedIds) return linkedIds.get(summary.agent)?.has(summary.sessionId) === true
        || (provider !== null && (linkedIds.get(summary.agent)?.has(provider) ?? false))
      return !(provider !== null && owned?.has(`${summary.agent}:${provider}`)) && !inside(this.antumiHome, summary.cwd) && !this.scratch.some((dir) => inside(dir, summary.cwd))
    }).sort((a, b) => b.modifiedAt - a.modifiedAt).filter((summary) => {
      const key = `${summary.agent}:${summary.sessionId}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
}
