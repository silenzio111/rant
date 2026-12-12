import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { AgentKind, ChatCatalog, ChatModel, ModelProvider, RpcConnection } from '@antumi/protocol'
import { useCore } from './core-store'
import { catalogKey } from './model-provider-choice'

// A model and effort picked for an agent to start in; absent is its default.
export type ModelChoice = { model?: string; effort?: string }

type CatalogEntry = ChatCatalog | null

// The lists one connection has been given or asked for, shared by every picker on it: a change
// core announces reaches all of them, and one list is asked for once however many show it.
type CatalogSnapshot = {
  lists: Map<string, CatalogEntry>
  pending: Set<string>
  // Bumped when a list is thrown away, so an answer to the older question cannot put it back.
  generations: Map<string, number>
  revision: number
}

const snapshots = new WeakMap<RpcConnection, CatalogSnapshot>()
const listeners = new WeakMap<RpcConnection, Set<() => void>>()
const watching = new WeakSet<RpcConnection>()

function snapshotOf(rpc: RpcConnection): CatalogSnapshot {
  let found = snapshots.get(rpc)
  if (!found) {
    found = { lists: new Map(), pending: new Set(), generations: new Map(), revision: 0 }
    snapshots.set(rpc, found)
  }
  return found
}

function announceLists(rpc: RpcConnection): void {
  snapshotOf(rpc).revision += 1
  for (const listener of listeners.get(rpc) ?? []) listener()
}

function subscribeLists(rpc: RpcConnection, listener: () => void): () => void {
  let found = listeners.get(rpc)
  if (!found) { found = new Set(); listeners.set(rpc, found) }
  found.add(listener)
  return () => { found?.delete(listener) }
}

// Core says an agent's own list changed: the list held is dropped, or replaced by the one it sent,
// and every picker showing it asks again. A provider's lists are keyed by the provider's revision
// and follow its edits without this.
function watchLists(rpc: RpcConnection): void {
  if (watching.has(rpc)) return
  watching.add(rpc)
  rpc.on('conversations.catalogChanged', ({ agent, catalog }) => {
    const found = snapshotOf(rpc)
    found.generations.set(agent, (found.generations.get(agent) ?? 0) + 1)
    found.pending.delete(agent)
    if (catalog) found.lists.set(agent, catalog)
    else found.lists.delete(agent)
    announceLists(rpc)
  })
}

// The list held for an agent, without asking: undefined while none is known.
export function cachedAgentCatalog(rpc: RpcConnection | null, agent: AgentKind, provider: ModelProvider | null = null): CatalogEntry | undefined {
  return rpc ? snapshotOf(rpc).lists.get(catalogKey(agent, provider)) : undefined
}

// The list held for an agent, asking core once when none is known. undefined while the answer is
// on its way, null when core cannot say.
export function askAgentCatalog(rpc: RpcConnection, agent: AgentKind, provider: ModelProvider | null = null): CatalogEntry | undefined {
  const key = catalogKey(agent, provider)
  const found = snapshotOf(rpc)
  watchLists(rpc)
  const known = found.lists.get(key)
  if (known !== undefined) return known
  if (found.pending.has(key)) return undefined
  found.pending.add(key)
  const generation = found.generations.get(key) ?? 0
  const settle = (catalog: CatalogEntry) => {
    found.pending.delete(key)
    // A list thrown away while this was asked for does not come back.
    if ((found.generations.get(key) ?? 0) === generation) found.lists.set(key, catalog)
    announceLists(rpc)
  }
  // Not through perform: an older core without the method just offers no models.
  rpc.call('conversations.chatCatalog', { agent, ...(provider ? { modelProvider: provider.id } : {}) }).then(settle, () => settle(null))
  return undefined
}

// The models an agent offers, or a model provider offers it, for the caller while it is shown:
// undefined while the answer is on its way, null when there is none.
export function useAgentCatalog(agent: AgentKind | null, enabled: boolean, provider: ModelProvider | null = null): ChatCatalog | null | undefined {
  const rpc = useCore((s) => s.rpc)
  const key = agent && rpc ? catalogKey(agent, provider) : null
  const revision = useSyncExternalStore(
    useCallback((listener: () => void) => (rpc ? subscribeLists(rpc, listener) : () => {}), [rpc]),
    () => (rpc ? snapshotOf(rpc).revision : 0),
    () => 0
  )
  useEffect(() => {
    if (!rpc || !agent || !enabled) return
    askAgentCatalog(rpc, agent, provider)
    // A list thrown away while shown is asked for again.
  }, [rpc, agent, enabled, provider, revision])
  return rpc && key ? snapshotOf(rpc).lists.get(key) : null
}

// Asks core to read the agent's models again, as its own settings changed outside Rant where
// nothing watches them. Every picker on this connection shows what the probe finds: core empties
// the list it held and sends the one it reads.
export async function refreshAgentCatalog(agent: AgentKind): Promise<void> {
  const { rpc } = useCore.getState()
  if (!rpc) return
  watchLists(rpc)
  await rpc.call('conversations.chatCatalog', { agent, refresh: true }).catch(() => null)
}

export type ResolvedModel = {
  defaultModel: ChatModel | undefined
  // The model it will run: the one picked, else the default.
  model: ChatModel | undefined
  // The one picked, when the catalog lists it; undefined is the default.
  modelId: string | undefined
  efforts: readonly string[]
  effort: string | undefined
}

// A choice as the catalog can take it: a model it lists, an effort that model takes.
export function resolveModel(catalog: ChatCatalog | null | undefined, choice: ModelChoice): ResolvedModel {
  const defaultModel = catalog?.models.find((each) => each.isDefault)
  const picked = catalog?.models.find((each) => each.id === choice.model)
  const model = picked ?? defaultModel
  const efforts = model?.efforts ?? []
  return {
    defaultModel,
    model,
    modelId: picked?.id,
    efforts,
    effort: choice.effort && efforts.includes(choice.effort) ? choice.effort : undefined
  }
}
