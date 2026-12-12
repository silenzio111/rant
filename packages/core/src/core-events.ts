import type { AgentKind, ChatCatalog, ChatItem, Conversation, Task } from '@antumi/protocol'
import type { UsageReport } from './usage-source'

export type ConversationChangedPayload = {
  conversation: Conversation
}

export type ConversationDeletedPayload = {
  id: string
}

export type ConversationChatItemsPayload = {
  conversationId: string
  items: ChatItem[]
}

export type ConversationImportedItemsPayload = {
  conversationId: string
  items: ChatItem[]
  replaceStage?: string
}

export type ConversationPromptPayload = {
  conversationId: string
  stageId: string
  ref: string
}

export type ConversationPlanApprovedPayload = {
  taskId: string
  plan: { markdown: string; agent: AgentKind; stageId: string; requestId: string }
}

export type ConversationUsagePayload = {
  agent: AgentKind
  account: string
  report: UsageReport
}

export type ConversationCatalogPayload = {
  agent: AgentKind
  catalog?: ChatCatalog
}

export type ConversationChatDeltaPayload = {
  conversationId: string
  stageId: string
  itemId: string
  append: string
}

export type TaskChangedPayload = {
  task: Task
  sourceOnly?: boolean
}

export type TaskDeletedPayload = {
  id: string
}

export type CoreEventMap = {
  'conversation:changed': ConversationChangedPayload
  'conversation:deleted': ConversationDeletedPayload
  'conversation:chatItems': ConversationChatItemsPayload
  'conversation:importedItems': ConversationImportedItemsPayload
  'conversation:prompt': ConversationPromptPayload
  'conversation:planApproved': ConversationPlanApprovedPayload
  'conversation:usage': ConversationUsagePayload
  'conversation:catalog': ConversationCatalogPayload
  'conversation:chatDelta': ConversationChatDeltaPayload
  'task:changed': TaskChangedPayload
  'task:deleted': TaskDeletedPayload
}

type Listener<T> = (payload: T) => void

// Typed internal event bus decoupling core domain services from main.ts callback chains.
export class CoreEventBus {
  private readonly listeners = new Map<keyof CoreEventMap, Set<Listener<never>>>()

  on<K extends keyof CoreEventMap>(event: K, listener: Listener<CoreEventMap[K]>): () => void {
    let bucket = this.listeners.get(event)
    if (!bucket) {
      bucket = new Set()
      this.listeners.set(event, bucket)
    }
    bucket.add(listener as Listener<never>)
    return () => {
      bucket?.delete(listener as Listener<never>)
    }
  }

  emit<K extends keyof CoreEventMap>(event: K, payload: CoreEventMap[K]): void {
    const bucket = this.listeners.get(event)
    if (!bucket) return
    for (const listener of [...bucket]) {
      ;(listener as Listener<CoreEventMap[K]>)(payload)
    }
  }

  clear(): void {
    this.listeners.clear()
  }
}
