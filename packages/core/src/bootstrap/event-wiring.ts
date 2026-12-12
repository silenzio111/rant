import type { ChatItem } from '@antumi/protocol'
import type { AgentProfileService } from '../agent-profile-service'
import type { BrowserService } from '../browser-service'
import type { ChannelService } from '../channel-service'
import type { ChatTurnStore } from '../chat-turn-store'
import type { ConversationService } from '../conversation-service'
import type { ConversationStore } from '../conversation-store'
import type { CoreEventBus } from '../core-events'
import type { DelegationDeliveryService } from '../delegation-delivery-service'
import type { DiscussionService } from '../discussion-service'
import type { MobileService } from '../mobile-service'
import type { PullRequestService } from '../pull-request-service'
import type { RoutineService } from '../routine-service'
import type { RpcServer } from '../rpc-server'
import type { ScheduleService } from '../schedule-service'
import type { SmallModelStore } from '../small-model-store'
import type { SourceFixService } from '../source-fix-service'
import type { SourceInvestigationService } from '../source-investigation-service'
import type { SourceService } from '../source-service'
import type { SourceUpdates } from '../source-updates'
import type { SquadCallService } from '../squad-call-service'
import type { SquadService } from '../squad-service'
import type { TaskService } from '../task-service'
import type { TodoStore } from '../todo-store'
import type { UsageAnalytics } from '../usage-analytics'
import type { UsageLimitResumes } from '../usage-limit-resume'
import type { UsageService } from '../usage-service'

export type EventWiringDeps = {
  bus: CoreEventBus
  getServer: () => RpcServer | null
  notifyChatItems: (conversationId: string, items: ChatItem[], replaceStage?: string) => void
  conversationsStore: ConversationStore
  conversations: ConversationService
  service: TaskService
  mobile: MobileService
  inSquad: (taskId: string) => boolean
  browser: BrowserService
  todos: TodoStore
  sources: SourceService
  schedules: ScheduleService
  routines: RoutineService
  discussions: DiscussionService
  squads: SquadService
  profiles: AgentProfileService
  turns: ChatTurnStore
  smallModels: SmallModelStore
  analytics: UsageAnalytics
  limits: UsageLimitResumes
  usage: UsageService
  getChannels: () => ChannelService | undefined
  getSquadCalls: () => SquadCallService | undefined
  getDelegationDelivery: () => DelegationDeliveryService | undefined
  getSourceUpdates: () => SourceUpdates | undefined
  getSourceInvestigations: () => SourceInvestigationService | undefined
  getSourceFixes: () => SourceFixService | undefined
  getPullRequests: () => PullRequestService | null
  refreshAwake: () => void
}

// Wires CoreEventBus subscriptions by domain instead of nesting cross-service fan-out inside main.ts.
export function wireCoreEvents(deps: EventWiringDeps): void {
  const {
    bus,
    getServer,
    notifyChatItems,
    conversationsStore,
    conversations,
    service,
    mobile,
    inSquad,
    browser,
    todos,
    sources,
    schedules,
    routines,
    discussions,
    squads,
    profiles,
    turns,
    smallModels,
    analytics,
    limits,
    usage,
    getChannels,
    getSquadCalls,
    getDelegationDelivery,
    getSourceUpdates,
    getSourceInvestigations,
    getSourceFixes,
    getPullRequests,
    refreshAwake
  } = deps

  bus.on('conversation:changed', ({ conversation }) => {
    queueMicrotask(() => {
      getSourceUpdates()?.changed()
      getSourceInvestigations()?.changed()
      void getSourceFixes()?.tick()
    })
    if (conversation.channel) {
      if (conversation.sessionId === null) getChannels()?.conversationEnded(conversation.id)
      refreshAwake()
      return
    }
    if (conversation.autoInvestigationId) getSourceInvestigations()?.created(conversation.id, conversation.createdAt)
    getServer()?.broadcast('conversations.changed', { conversation })
    mobile.conversationChanged(conversation, inSquad)
    service.chatChanged(conversation)
    schedules.conversationChanged(conversation)
    routines.conversationChanged(conversation)
    discussions.conversationChanged(conversation)
    squads.conversationChanged(conversation)
    profiles.tick()
    getSquadCalls()?.tick()
    getDelegationDelivery()?.tick()
    refreshAwake()
  })

  bus.on('conversation:deleted', ({ id }) => {
    queueMicrotask(() => {
      getSourceUpdates()?.changed()
      getSourceInvestigations()?.changed()
      void getSourceFixes()?.tick()
    })
    getChannels()?.conversationEnded(id)
    getSourceInvestigations()?.deleted(id)
    getServer()?.broadcast('conversations.deleted', { id })
    mobile.conversationDeleted(id)
    smallModels.interruptConversation(id)
    schedules.conversationDeleted(id)
    sources.tasksChanged()
    todos.drop(id)
    void browser.closeForConversation(id)
    void profiles.forgetCalls(id).catch((error: unknown) => console.error('[antumi-core] forgetting agent calls failed', error))
  })

  bus.on('conversation:prompt', ({ conversationId, stageId, ref }) => {
    const helper = conversations.get(conversationId)
    if (!helper.helperOf) return
    smallModels.begin({
      id: `${stageId}/turn:${ref}`,
      kind: 'helper',
      agent: helper.agent,
      model: helper.chatOptions?.model ?? null,
      conversationId: helper.id,
      baseline: conversations.costBaseline(helper.helperOf),
      unpriced: Boolean(conversations.stages(helper.id).find((stage) => stage.id === stageId)?.route)
    })
  })

  bus.on('conversation:chatItems', ({ conversationId, items }) => {
    if (items.some((item) => ['state', 'user', 'turn'].includes(item.kind))) {
      queueMicrotask(() => getSourceUpdates()?.changed())
    }
    queueMicrotask(() => {
      getSourceInvestigations()?.changed()
      void getSourceFixes()?.tick()
    })
    const forChannel = Boolean(conversationsStore.get(conversationId)?.channel)
    if (forChannel) getChannels()?.conversationItems(conversationId, items)
    else if (!getSourceInvestigations()?.managed(conversationId)) limits.observe(conversationId, items)
    else if (items.some((item) => item.kind === 'usageLimit')) getSourceInvestigations()?.waiting(conversationId, 'quota-exhausted')
    schedules.observe(conversationId, items)
    turns.observe(conversationId, items)
    smallModels.observe(items)
    for (const stageId of new Set(items.map((item) => item.stageId))) {
      const stage = conversationsStore.stage(stageId)
      if (stage) analytics.observe(stage, items.filter((item) => item.stageId === stageId))
    }
    routines.observe(conversationId, items)
    discussions.observe(conversationId, items)
    squads.observe(conversationId, items)
    if (items.some((item) => item.kind === 'turn')) {
      profiles.tick()
      getSquadCalls()?.tick()
      getDelegationDelivery()?.tick()
    }
    notifyChatItems(conversationId, limits.decorate(smallModels.decorate(items)))
  })

  bus.on('conversation:importedItems', ({ conversationId, items, replaceStage }) => {
    notifyChatItems(conversationId, items, replaceStage)
  })

  bus.on('conversation:planApproved', ({ taskId, plan }) => {
    service.recordPlan(taskId, plan)
  })

  bus.on('conversation:usage', ({ agent, account, report }) => {
    usage.report(agent, account, report)
  })

  bus.on('conversation:catalog', ({ agent, catalog }) => {
    getServer()?.broadcast('conversations.catalogChanged', { agent, ...(catalog ? { catalog } : {}) })
  })

  bus.on('conversation:chatDelta', ({ conversationId, stageId, itemId, append }) => {
    const watchers = [...(getServer()?.connections ?? [])].filter((c) => c.watching.has(conversationId))
    watchers.forEach((c) => c.notify('conversations.chatDelta', { conversationId, stageId, itemId, append }))
  })

  bus.on('task:changed', ({ task, sourceOnly }) => {
    getServer()?.broadcast('tasks.changed', { task })
    getSquadCalls()?.tick()
    getPullRequests()?.taskChanged(task)
    queueMicrotask(() => getSourceUpdates()?.changed())
    if (!sourceOnly) schedules.taskChanged(task)
    queueMicrotask(() => void getSourceFixes()?.tick())
    refreshAwake()
  })

  bus.on('task:deleted', ({ id }) => {
    getServer()?.broadcast('tasks.deleted', { id })
    getSquadCalls()?.tick()
    schedules.taskDeleted(id)
    sources.tasksChanged()
  })
}
