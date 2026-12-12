import { randomBytes } from 'node:crypto'
import { mkdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  AGENT_KINDS,
  PROTOCOL_VERSION,
  backendChoice,
  coreUrl,
  quotaVerdict,
  usageAccount,
  usageReadable,
  agentDescriptor,
  type AgentAuthentication,
  type AgentKind,
  type AgentUsage,
  type ChatItem,
  type ChatSettings
} from '@antumi/protocol'
import { antumiPaths, removeCoreEndpoint, writeCoreEndpoint } from '@antumi/protocol/node'
import packageJson from '../package.json' with { type: 'json' }
import { AgentAccountStore } from './agent-accounts'
import { AgentCliMaintenance } from './agent-cli-maintenance'
import { AgentProfileService, readyAgents } from './agent-profile-service'
import { AgentProfileStore } from './agent-profile-store'
import { AgentProxyService, setActiveAgentProxy } from './agent-proxy'
import { AgentRunStore } from './agent-run-store'
import { adapterOf } from './agents'
import { antumiChannelMcpServer, antumiChatMcpServer, userMcpServer } from './antumi-mcp-server'
import { AttachmentStore } from './attachment-store'
import { AttachmentSweeper } from './attachment-sweep'
import { AttachmentUploads } from './attachment-uploads'
import { AwakeConfigStore } from './awake-config'
import { BookmarkStore } from './bookmarks'
import { attachDaemonBridge } from './bootstrap/daemon-bridge'
import { wireCoreEvents } from './bootstrap/event-wiring'
import { createSourceAutomation, type SourceAutomationBundle } from './bootstrap/source-automation'
import { BrowserHistoryStore } from './browser-history'
import { watchBrowserHostFile } from './browser-host-file'
import { BrowserService, WATCH_ALL } from './browser-service'
import { BrowserSiteStore } from './browser-sites'
import { ChannelService } from './channel-service'
import { ChannelStore } from './channel-store'
import { CHANNEL_TOOL_NAMES } from './channel-tools'
import { ChatCommandStore } from './chat-commands'
import { ChatSettingsStore } from './chat-settings'
import { ChatTurnStore } from './chat-turn-store'
import { ComputerAwakeService } from './computer-awake-service'
import { ConversationAutoArchive } from './conversation-auto-archive'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { CoreEventBus } from './core-events'
import { CredentialStore } from './credential-store'
import { cursorHistoryReader } from './cursor-usage-history'
import { DaemonClient } from './daemon-client'
import { DelegationDeliveryService } from './delegation-delivery-service'
import { DiscussionService } from './discussion-service'
import { EnvironmentService } from './environment-check'
import { GitFavoriteStore } from './git-favorite-store'
import { timestampConsole } from './log-timestamps'
import { McpServerStore } from './mcp-servers'
import { MobileService } from './mobile-service'
import { MobileStore } from './mobile-store'
import { ModelProviderStore } from './model-providers'
import { PetLibrary } from './pet-library'
import { PluginService } from './plugin-service'
import { ProjectConfigStore } from './project-config'
import { ProjectRegistry } from './project-registry'
import { ProjectStar } from './project-star'
import type { PullRequestService } from './pull-request-service'
import { PullRequestStore } from './pull-request-store'
import { warmAccount } from './quota-warmup'
import { ResetAnnouncements } from './reset-announcements'
import { RoutineService } from './routine-service'
import { createRpcHandlersFromDeps } from './rpc-handlers'
import { startRpcServer, type RpcServer } from './rpc-server'
import { ScheduleService } from './schedule-service'
import { SessionImports } from './session-imports'
import { ShellPrompt } from './shell-prompt'
import { SkillsLibrary } from './skills-library'
import { knowledgeBaseSkills } from './skills-recommended'
import { SmallModelStore } from './small-model-store'
import { SourceConfigStore } from './source-config'
import { LoginFlows } from './source-login-flow'
import { migrateLegacyJira } from './source-migration'
import { SourceService } from './source-service'
import { SquadCallService } from './squad-call-service'
import { SquadCallStore } from './squad-call-store'
import { SquadService } from './squad-service'
import { SquadStore } from './squad-store'
import { useSystemProxy } from './system-proxy'
import { TaskService } from './task-service'
import { TaskStore } from './task-store'
import { TerminalCommandStore } from './terminal-commands'
import { TerminalService } from './terminal-service'
import { TodoStore } from './todo-store'
import { UsageAnalytics } from './usage-analytics'
import { UsageAutomation } from './usage-automation'
import { UsageLimitResumes } from './usage-limit-resume'
import type { ScanRoot } from './usage-scan'
import { UsageService } from './usage-service'
import type { ResetCreditUse, UsageSource } from './usage-source'
import { WireLog } from './wire-log'
import { gitTopLevel } from './workspace'
import { WorktreeAutoClean } from './worktree-auto-clean'
import { WorktreeService } from './worktree-service'
import { WorktreeSetup } from './worktree-setup'

timestampConsole()
await useSystemProxy()
const paths = antumiPaths()
await mkdir(paths.home, { recursive: true, mode: 0o700 })
await mkdir(paths.worktrees, { recursive: true })
await mkdir(paths.attachments, { recursive: true, mode: 0o700 })
await mkdir(paths.sessions, { recursive: true, mode: 0o700 })
await mkdir(paths.browser, { recursive: true, mode: 0o700 })
await mkdir(paths.skills, { recursive: true, mode: 0o700 })

const freshInstall = (await stat(paths.database).catch(() => null)) === null
const bus = new CoreEventBus()

// TaskStore first: its migrations create every table the other stores read.
const store = new TaskStore(paths.database)
const projects = new ProjectRegistry(paths.database)
const gitFavorites = new GitFavoriteStore(paths.database)
const pullRequestStore = new PullRequestStore(paths.database)
const daemon = new DaemonClient(paths.daemonSocket)
const conversationsStore = new ConversationStore(paths.database)
const runs = new AgentRunStore(paths.database)
const turns = new ChatTurnStore(paths.database, {
  facts: (id, stageId) => conversations.stageFacts(id, stageId),
  stages: () => conversations.chatStageRefs(),
  items: (id, stageId) => conversations.stageChatItems(id, stageId)
})
const smallModels = new SmallModelStore(paths.database)
smallModels.recoverQuick()
const attachments = new AttachmentStore(paths.attachments)
const mobileStore = new MobileStore(paths.database)
const channelStore = new ChannelStore(paths.database)

let channels: ChannelService | undefined
let squadCalls: SquadCallService | undefined
let delegationDelivery: DelegationDeliveryService | undefined
let automationBundle: SourceAutomationBundle | undefined
let server: RpcServer | null = null
let awake: ComputerAwakeService | null = null
const pullRequests: { current: PullRequestService | null } = { current: null }

const mobile = new MobileService(mobileStore, {
  dir: path.join(paths.home, 'mobile'),
  connections: () => server?.connections ?? [],
  changed: (status) => server?.broadcast('mobile.changed', { status })
})
const inSquad = (taskId: string) => {
  try {
    return Boolean(service.get(taskId).squadId)
  } catch {
    return false
  }
}
const refreshAwake = () => awake?.refresh(conversations.workingCount(), schedules.openCount())

const notifyChatItems = (conversationId: string, items: ChatItem[], replaceStage?: string) =>
  [...(server?.connections ?? [])]
    .filter((c) => c.watching.has(conversationId))
    .forEach((c) => c.notify('conversations.chatItems', { conversationId, items, ...(replaceStage ? { replaceStage } : {}) }))

const wire = new WireLog(paths.sessions, (conversationId, stageId, entries) =>
  [...(server?.connections ?? [])].filter((c) => c.wiring.has(conversationId)).forEach((c) => c.notify('debug.wireEntries', { conversationId, stageId, entries }))
)
const todos = new TodoStore(paths.database, (conversationId, groups) => server?.broadcast('todos.changed', { conversationId, groups }))

const conversations = new ConversationService(
  conversationsStore,
  daemon,
  paths.sessions,
  (event) => {
    if (event.type === 'changed') bus.emit('conversation:changed', { conversation: event.conversation })
    else if (event.type === 'deleted') bus.emit('conversation:deleted', { id: event.id })
    else if (event.type === 'prompt') bus.emit('conversation:prompt', { conversationId: event.conversationId, stageId: event.stageId, ref: event.ref })
    else if (event.type === 'chatItems') bus.emit('conversation:chatItems', { conversationId: event.conversationId, items: event.items })
    else if (event.type === 'importedItems') bus.emit('conversation:importedItems', { conversationId: event.conversationId, items: event.items, replaceStage: event.replaceStage })
    else if (event.type === 'planApproved') bus.emit('conversation:planApproved', { taskId: event.taskId, plan: event.plan })
    else if (event.type === 'usage') bus.emit('conversation:usage', { agent: event.agent, account: event.account, report: event.report })
    else if (event.type === 'catalog') bus.emit('conversation:catalog', { agent: event.agent, ...(event.catalog ? { catalog: event.catalog } : {}) })
    else bus.emit('conversation:chatDelta', { conversationId: event.conversationId, stageId: event.stageId, itemId: event.itemId, append: event.append })
  },
  projects,
  attachments,
  (id) => antumiChatMcpServer(paths.home, id, { history: chatSettings.current().readHistory, todos: chatSettings.current().userTodos }),
  paths.worktrees,
  wire
)
const sessionImports = new SessionImports(conversationsStore, conversations, paths.home, undefined, undefined, attachments)
conversations.setImportHooks({
  before: (id, agent, nativeId) => sessionImports.beforeResume(id, agent, nativeId),
  after: (id) => sessionImports.afterResume(id)
})

const browserHistory = new BrowserHistoryStore(paths.database, () => server?.broadcast('browserHistory.changed', {}))
const browserSites = new BrowserSiteStore(paths.database)
const browser = new BrowserService(
  paths,
  attachments,
  (id, host, url) => conversations.askHost(id, host, url),
  (event) => {
    if (event.type === 'status') server?.broadcast('browser.changed', { status: event.status })
    else if (event.type === 'downloads') {
      for (const connection of server?.connections ?? []) if (connection.browsing.has(WATCH_ALL)) connection.notify('browser.downloadsChanged', { downloads: event.downloads })
    } else {
      const { conversationId, tabs } = event
      browserHistory.record(conversationId, tabs)
      ;[...(server?.connections ?? [])]
        .filter((c) => c.browsing.has(WATCH_ALL) || (conversationId !== null && c.browsing.has(conversationId)))
        .forEach((c) => c.notify('browser.tabsChanged', { conversationId, tabs }))
    }
  }
)
browser.allowSitesFrom(browserSites)
watchBrowserHostFile(paths.browserHostFile, () => browser.hostFileChanged())
browser.hostFileChanged()
for (const stale of ['ms-playwright', 'profile']) {
  const dir = path.join(paths.browser, stale)
  void stat(dir).then(
    () => rm(dir, { recursive: true, force: true }).then(() => console.log(`[antumi-core] removed ${dir}: the browser now runs in the app`)),
    () => {}
  )
}

const service = new TaskService(
  store,
  projects,
  paths.worktrees,
  (event) => {
    if (event.type === 'changed') bus.emit('task:changed', { task: event.task, sourceOnly: event.sourceOnly })
    else bus.emit('task:deleted', { id: event.id })
  },
  attachments,
  conversations,
  runs
)

const attachmentSweeper = new AttachmentSweeper({
  attachments: paths.attachments,
  sessions: paths.sessions,
  database: paths.database,
  conversations: () => conversationsStore.list().map((conversation) => conversation.id)
})
conversations.useAttachmentSweeper(attachmentSweeper)
service.useAttachmentSweeper(attachmentSweeper)

const sourceConfig = new SourceConfigStore(paths.sourcesConfig)
const credentials = new CredentialStore(paths.credentials)
await sourceConfig.load()
await credentials.load()
await migrateLegacyJira(paths.legacyJiraConfig, sourceConfig, credentials).catch((error: unknown) =>
  console.error('[antumi-core] migrating jira.json failed; it stays in place:', error)
)
const sources = new SourceService([], sourceConfig, credentials, new LoginFlows(), service, store, attachments, {
  inboxChanged: (inbox) => server?.broadcast('sources.inboxChanged', { inbox }),
  listChanged: (list) => {
    server?.broadcast('sources.listChanged', { sources: list })
    queueMicrotask(() => {
      automationBundle?.sourceUpdates.connectionsChanged()
    })
  }
})
sources.setConversations(conversations)

const plugins = new PluginService(
  path.join(paths.home, 'plugins'),
  packageJson.version,
  sources,
  sourceConfig,
  [],
  (list) => server?.broadcast('plugins.changed', { plugins: list }),
  browser
)
await plugins.load()
const pets = new PetLibrary(path.join(paths.home, 'pets'), {
  developmentDirectory: process.env.ANTUMI_PET_DIRECTORY,
  changed: (state) => server?.broadcast('pets.changed', state)
})
await pets.load()

const usageSources: Partial<Record<AgentKind, UsageSource>> = {}
const resetCreditUses: Partial<Record<AgentKind, ResetCreditUse>> = {}
const signedIn: Partial<Record<AgentKind, () => Promise<boolean | null>>> = {}
const authentication: Partial<Record<AgentKind, () => Promise<AgentAuthentication>>> = {}
for (const kind of AGENT_KINDS) {
  const adapter = adapterOf(kind)
  const source = adapter.usage
  if (source) {
    usageSources[kind] = async (home) => {
      const account = accounts.homes().find((entry) => entry.agent === kind && entry.home === home)
      if (account) await accounts.refreshIdentity(kind, account.id)
      return source(home)
    }
  }
  if (adapter.useResetCredit) resetCreditUses[kind] = adapter.useResetCredit
  const check = adapter.signedIn
  if (check) signedIn[kind] = () => check(accounts.home(kind, accounts.activeOf(kind)))
  const identify = adapter.authentication
  if (identify) authentication[kind] = () => identify(accounts.home(kind, accounts.activeOf(kind)))
}

const usage = new UsageService(
  usageSources,
  (entry) => {
    server?.connections.forEach((connection) => {
      if (usageReadable(connection.usageKinds, entry)) connection.notify('usage.changed', { usage: entry })
    })
    accounts.notePlan(entry.agent, usageAccount(entry), entry.plan)
    accounts.observeUsage(usage.list(), Date.now())
  },
  Date.now,
  resetCreditUses,
  () => accounts.homes()
)
const analytics = new UsageAnalytics(paths.database, {
  roots: () =>
    accounts.homes().flatMap((account): ScanRoot[] => {
      const source = adapterOf(account.agent).usageTranscripts
      return source ? [{ agent: source.format, home: source.home(account.home) }] : []
    }),
  opencode: () => [process.env.OPENCODE_DB || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode', 'opencode.db')],
  accounts: () => accounts.list(),
  stages: (session) => conversationsStore.usageStages(session),
  changed: () => server?.broadcast('usage.analyticsChanged', {}),
  cursor: cursorHistoryReader()
})
usage.decorateWith((entry) => analytics.withRates(entry))

const standingUsage = {
  list: () =>
    AGENT_KINDS.flatMap((agent) => {
      const readings = usage.list().filter((entry) => entry.agent === agent)
      const active = readings.find((entry) => usageAccount(entry) === accounts.activeOf(agent))
      if (!active || !accounts.autoSwitching() || quotaVerdict(active, Date.now()).state !== 'exhausted') return active ? [active] : []
      const lifts = (entry: AgentUsage) => quotaVerdict(entry, Date.now()).window?.resetsAt ?? Number.POSITIVE_INFINITY
      const signedInSet = new Set(accounts.list().accounts.filter((account) => account.agent === agent && account.signedIn).map((account) => account.id))
      return [readings.filter((entry) => signedInSet.has(usageAccount(entry))).reduce((first, entry) => (lifts(entry) < lifts(first) ? entry : first), active)]
    }),
  refresh: async () => {
    await usage.refresh()
    return standingUsage.list()
  }
}

const schedules = new ScheduleService(paths.database, {
  beforeQuotaWait: (agent) => automation.ensureQuota(agent),
  tasks: {
    get: (id) => store.get(id),
    autoRuns: () => store.list('pending').filter((task) => task.autoRun),
    disableAutoRun: (id) => {
      service.update({ id, autoRun: false })
    },
    scheduleBlocker: (id) => service.scheduleBlocker(id),
    start: (id, allowBypass, unattended) => service.start(id, allowBypass, unattended),
    resumeChat: (id, allowBypass) => service.resumeChat(id, allowBypass)
  },
  conversations,
  usage: standingUsage,
  mode: () => chatSettings.current().unattendedMode,
  emit: (scheduledRuns) => {
    server?.broadcast('schedules.changed', { runs: scheduledRuns })
    refreshAwake()
  },
  limitChanged: (conversationId, limit) => limits.announce(conversationId, limit),
  routines: {
    pass: () => routines.pass(),
    get: (id) => routines.get(id),
    pickAgent: (routine) => routines.pickAgent(routine),
    runChanged: (run) => routines.runChanged(run)
  }
})
const automation = new UsageAutomation(paths.database, {
  accounts: () => accounts.list(),
  usage: () => usage.list(),
  refresh: (agent, account) => usage.readAccount(agent, account),
  switchAccount: (agent, account) => accounts.switchFrom(agent, account, usage.list(), Date.now()),
  consume: (agent, account, request, credit) => usage.useResetCredit(agent, request, credit, account),
  warmup: async (agent, account) => {
    const identity = accounts.list().accounts.find((entry) => entry.agent === agent && entry.id === account)?.email ?? null
    const startedAt = Date.now()
    await warmAccount(daemon, accounts, agent, account, (metering) => analytics.quick({ agent, account, identity, startedAt, metering, unpriced: false }, 'warmup'))
  },
  restored: (agent) => schedules.quotaRestored(agent)
})
const limits = new UsageLimitResumes(schedules, conversations, standingUsage, notifyChatItems, Date.now, (agent, spent) =>
  accounts.switchFrom(agent, spent, usage.list(), Date.now())
)
const routines = new RoutineService(paths.database, {
  schedules,
  conversations,
  usage: standingUsage,
  emit: (list) => server?.broadcast('routines.changed', { routines: list })
})
const discussions = new DiscussionService(paths.database, {
  conversations,
  events: {
    changed: (discussion) => server?.broadcast('discussions.changed', { discussion }),
    deleted: (id) => server?.broadcast('discussions.deleted', { id }),
    posts: (discussionId, posts) => server?.broadcast('discussions.posts', { discussionId, posts })
  }
})

const squads = new SquadService(
  new SquadStore(paths.database),
  service,
  conversations,
  {
    squad: (squad) => server?.broadcast('squads.changed', { squad }),
    run: (run) => {
      server?.broadcast('squads.runChanged', { run })
      squadCalls?.tick()
    }
  },
  (id) => terminals.stopForConversation(id)
)
const profiles = new AgentProfileService(
  new AgentProfileStore(paths.database),
  conversations,
  {
    profile: (profile) => server?.broadcast('agentProfiles.changed', { profile }),
    call: (call) => {
      server?.broadcast('agentCalls.changed', { call })
      conversations.refreshDelegation(call.parentId)
      delegationDelivery?.tick()
    }
  },
  (id) => terminals.stopForConversation(id),
  (conversation) => !conversation.taskId || !service.get(conversation.taskId).squadId,
  {
    ready: () => readyAgents(environment.current(), modelProviders.list(), chatSettings.current().disabledAgents),
    disabled: () => chatSettings.current().disabledAgents,
    usage: () => standingUsage.list()
  }
)
service.setSquads(squads)
conversations.setSquadGuard((conversation) => {
  squads.guardMember(conversation)
  profiles.guard(conversation)
})
squads.setProfiles((id) => profiles.get(id))
conversations.setCallCleanup((id) => profiles.cancelForParent(id))
service.setDelegationBusy((id) => profiles.busy(id) || Boolean(squadCalls?.summary(id).open))
conversations.setDelegationStatus((id) => {
  const agents = profiles.summary(id)
  const teams = squadCalls?.summary(id)
  return !agents && !teams?.open
    ? undefined
    : { open: (agents?.open ?? 0) + (teams?.open ?? 0), awaiting: (agents?.awaiting ?? 0) + (teams?.awaiting ?? 0), writing: agents?.writing ?? false }
})
conversations.setDelegationAvailable((id) => profiles.delegates(id) || Boolean(squadCalls?.targets(id).length))

const terminals = new TerminalService(
  paths.database,
  daemon,
  (list) => server?.broadcast('terminals.changed', { terminals: list }),
  Date.now,
  new ShellPrompt(path.join(paths.home, 'shell'))
)
const environment = new EnvironmentService({
  pathEnv: process.env.PATH ?? '',
  platform: process.platform,
  signedIn,
  authentication,
  changed: (env) => server?.broadcast('system.environmentChanged', { environment: env })
})
const cliMaintenance = new AgentCliMaintenance(paths.database, {
  environment,
  daemon,
  terminals,
  changed: (status) => server?.broadcast('system.agentCliChanged', { status }),
  invalidate: async (agent) => {
    conversations.invalidateCli(agent)
    await accounts.refresh(agent)
  }
})
terminals.onBeforeCloseUpgrade(() => cliMaintenance.reconcile())

const accounts = new AgentAccountStore(paths.agentAccounts, paths.agentAccountHomes, {
  signIn: (argv, env, title, agent, cwd, unsetEnv) => terminals.signIn(argv, env, title, agent, cwd, unsetEnv),
  waitForExit: (id) => terminals.waitForExit(id),
  inUse: (agent, id) =>
    conversations.listAll().some((conversation) => {
      const stage = conversationsStore.activeStage(conversation.id)
      if (stage?.agent !== agent || stage.account !== id) return false
      if (!conversation.sessionId && !conversation.starting) return false
      return Boolean(conversation.starting) || !conversations.agentIdle(conversation.id)
    }),
  releaseIdle: async (agent, id) => {
    const idle = conversations.listAll().filter((conversation) => {
      if (!conversation.sessionId || conversation.starting) return false
      const stage = conversationsStore.activeStage(conversation.id)
      return stage?.agent === agent && stage.account === id && conversations.agentIdle(conversation.id)
    })
    for (const conversation of idle) await conversations.stop(conversation.id, true)
  },
  accountChanged: (agent, id, removed) => {
    conversations.invalidateCli(agent)
    if (removed) usage.forget(agent, id)
    else void usage.readAccount(agent, id)
    void environment.check(true).catch(() => {})
  },
  changed: (list) => server?.broadcast('accounts.changed', { accounts: list }),
  credentials
})

channels = new ChannelService(channelStore, {
  conversations,
  tasks: service,
  profile: (id) => profiles.list().find((profile) => profile.id === id) ?? null,
  credentials,
  recentProjects: () => projects.recent(),
  isRepo: async (dir) => (await gitTopLevel(dir)) !== null,
  keepImage: (bytes) => attachments.put(bytes),
  changed: (list) => server?.broadcast('channels.changed', { channels: list }),
  identity: async (agent) => accounts.list().accounts.find((account) => account.agent === agent && account.id === accounts.activeOf(agent))?.email ?? null,
  daemon: async () => {
    const info = await daemon.request('info', {})
    const cleanPipe = info.features?.includes('clean-pipe') || (await daemon.supports('spawnPipeClean'))
    return { cleanPipe, pid: info.pid }
  }
})
profiles.setChannelGuard((id) => channels?.hasChannels(id) ?? false)
conversations.setChannelTools({ mcp: (id) => antumiChannelMcpServer(paths.home, id), tools: CHANNEL_TOOL_NAMES })

const backendChoices = new Map<AgentKind, string>()
function chooseBackends(settings: ChatSettings): void {
  let changed = false
  for (const agent of AGENT_KINDS) {
    const adapter = adapterOf(agent)
    const choice = backendChoice(settings, agent)
    if (!adapter.chooseBackend || choice === null || backendChoices.get(agent) === choice) continue
    const starting = !backendChoices.has(agent)
    backendChoices.set(agent, choice)
    adapter.chooseBackend(choice)
    if (starting) continue
    changed = true
    conversations.invalidateCli(agent)
    void accounts.refresh(agent).catch(() => {})
  }
  if (!changed) return
  void environment.check(true).catch(() => {})
  void usage.refresh()
}

const chatSettings = new ChatSettingsStore(paths.chatSettings, (settings) => {
  if (JSON.stringify(settings.agentProxy) !== agentProxySettingsKey) {
    agentProxySettingsKey = JSON.stringify(settings.agentProxy)
    void agentProxy.updateSettings(settings.agentProxy).then(() => {
      for (const agent of AGENT_KINDS) conversations.invalidateCli(agent)
    })
    for (const agent of AGENT_KINDS) conversations.invalidateCli(agent)
  }
  chooseBackends(settings)
  conversations.setPromptSuggestions(settings.promptSuggestions)
  conversations.setTitleNaming(settings.titleNaming ?? 'off')
  conversations.setUserBrowser(settings.userBrowser ?? true)
  conversations.setUserTodos(settings.userTodos ?? true)
  conversations.setKnowledgeBase(settings.knowledgeBase ?? null)
  conversations.setCapacity(settings, () => {
    void schedules.tick()
    squads.tick()
    profiles.tick()
    squadCalls?.tick()
    delegationDelivery?.tick()
    channels?.tick()
    automationBundle?.sourceInvestigations.changed()
  })
  wire.setEnabled(settings.wireLog ?? false)
  void autoArchive.sweep()
  void worktreeAutoClean.sweep()
  announcements.settingsChanged()
  server?.broadcast('system.chatSettingsChanged', { settings })
})
const initialChatSettings = await chatSettings.load(freshInstall)
const agentProxy = new AgentProxyService(initialChatSettings.agentProxy)
let agentProxySettingsKey = JSON.stringify(initialChatSettings.agentProxy)
await agentProxy.start()
setActiveAgentProxy(agentProxy)
chooseBackends(initialChatSettings)
await accounts.load()
conversations.setAccounts(accounts)

const projectConfigs = new ProjectConfigStore(paths.projectTrust)
const worktreeSetup = new WorktreeSetup(projectConfigs, terminals)
service.setWorktreeSetup(worktreeSetup)
conversations.setWorktreeSetup(worktreeSetup)
profiles.setWorkspaces({ root: paths.worktrees, setup: worktreeSetup })

squadCalls = new SquadCallService(new SquadCallStore(paths.database), service, squads, conversations, profiles, {
  changed: (call) => {
    server?.broadcast('squadCalls.changed', { call })
    conversations.refreshDelegation(call.parentId)
    delegationDelivery?.tick()
  },
  disabled: () => chatSettings.current().disabledAgents ?? [],
  quota: (member) =>
    member.profile?.modelProvider
      ? { state: 'provider', window: null, stale: false }
      : quotaVerdict(standingUsage.list().find((entry) => entry.agent === member.agent), Date.now(), member.model),
  trust: (repoPaths) => worktreeSetup.requireTrusted(repoPaths)
})
const teamCalls = squadCalls
service.setWorkspaceStarts((id) => teamCalls.starts(id))
squads.registerRunPolicy({
  snapshot: (id) => teamCalls.snapshot(id),
  brief: (id) => teamCalls.brief(id),
  beforeStart: (id) => teamCalls.beforeStart(id),
  beforeFinish: (run) => teamCalls.beforeFinish(run),
  memberAllowed: (member) => teamCalls.memberAllowed(member)
})
delegationDelivery = new DelegationDeliveryService(paths.database, conversations)
delegationDelivery.register(profiles.deliverySource())
delegationDelivery.register(teamCalls.deliverySource())

const terminalCommands = new TerminalCommandStore(paths.database, (commands) => server?.broadcast('terminalCommands.changed', { commands }))
const bookmarks = new BookmarkStore(paths.database, (list) => server?.broadcast('bookmarks.changed', { bookmarks: list }))
const chatCommands = new ChatCommandStore(paths.database, (commands) => server?.broadcast('chatCommands.changed', { commands }))
const worktrees = new WorktreeService(
  paths.worktrees,
  service,
  () => server?.broadcast('worktrees.changed', {}),
  {
    list: () => conversations.list(false, false, true),
    callWorktrees: () => profiles.worktreeCalls(),
    confirmCallClosed: (callId) => profiles.confirmCallClosed(callId),
    worktreeRemoved: (callId) => profiles.worktreeRemoved(callId),
    all: () => conversations.listAll(),
    worktreeCleaned: (worktree) => {
      for (const conversation of conversations.listAll()) {
        if (conversation.archivedAt != null && conversation.projectPaths.includes(worktree.dir)) {
          conversationsStore.addCleanedWorktree(conversation.id, worktree)
        }
      }
    }
  },
  Date.now,
  (taskId) => pullRequestStore.list(taskId)
)
awake = new ComputerAwakeService(daemon, new AwakeConfigStore(paths.awakeConfig), (status) => server?.broadcast('system.awakeChanged', { status }))
const announcements = new ResetAnnouncements(
  () => chatSettings.current().resetAnnouncements,
  (agent, resets) => usage.setGlobalResets(agent, resets)
)
usage.onManualRefresh(() => void announcements.refresh())
const autoArchive = new ConversationAutoArchive(
  () => chatSettings.current().autoArchiveDays,
  (before) => conversationsStore.idleSince(before),
  (id) => conversations.setArchived(id, true)
)
const worktreeAutoClean = new WorktreeAutoClean(
  () => chatSettings.current().worktreeCleanDays,
  (before) => worktrees.idle(before),
  (cleanPaths) => worktrees.clean(cleanPaths)
)

const skills = new SkillsLibrary(paths.skills, (repos) => server?.broadcast('skills.changed', { repos: [...repos] }), {
  legacySkills: () => knowledgeBaseSkills(chatSettings.current().knowledgeBase ?? null)
})
await skills.load()
const mcpServers = new McpServerStore(paths.mcpServers, credentials, (servers) => server?.broadcast('mcpServers.changed', { servers: [...servers] }))
await mcpServers.load()
const modelProviders = new ModelProviderStore(paths.modelProviders, credentials, (providers) => server?.broadcast('modelProviders.changed', { providers }))
await modelProviders.load()

conversations.setModelProviders(modelProviders)
conversations.setUserMcpProvider((agent, readOnly, selected) =>
  agentDescriptor(agent).capabilities.userMcp
    ? mcpServers
        .forAgent(agent)
        .filter((serverEntry) => selected == null || selected.includes(serverEntry.name))
        .map((serverEntry) => userMcpServer(paths.home, serverEntry, readOnly))
    : []
)
conversations.setSkillsProvider(async (agent, selected) => {
  if (!agentDescriptor(agent).capabilities.skills) return null
  const bundle = await (selected == null ? skills.bundleForAgent(agent) : skills.bundleFor(selected))
  return bundle ? { dir: bundle.dir } : null
})
conversations.setPromptSuggestions(initialChatSettings.promptSuggestions)
conversations.setTitleNaming(initialChatSettings.titleNaming)
conversations.setUserBrowser(initialChatSettings.userBrowser)
conversations.setUserTodos(initialChatSettings.userTodos)
conversations.setKnowledgeBase(initialChatSettings.knowledgeBase)
conversations.setCapacity(initialChatSettings, () => {
  void schedules.tick()
  squads.tick()
  profiles.tick()
  squadCalls?.tick()
  delegationDelivery?.tick()
  channels?.tick()
  automationBundle?.sourceInvestigations.changed()
})
wire.setEnabled(initialChatSettings.wireLog)

automationBundle = createSourceAutomation({
  databasePath: paths.database,
  getServer: () => server,
  service,
  conversations,
  sources,
  attachments,
  projects,
  environment,
  chatSettings,
  modelProviders,
  standingUsage,
  worktreeSetup,
  getPullRequests: () => pullRequests.current
})

wireCoreEvents({
  bus,
  getServer: () => server,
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
  getChannels: () => channels,
  getSquadCalls: () => squadCalls,
  getDelegationDelivery: () => delegationDelivery,
  getSourceUpdates: () => automationBundle?.sourceUpdates,
  getSourceInvestigations: () => automationBundle?.sourceInvestigations,
  getSourceFixes: () => automationBundle?.sourceFixes,
  getPullRequests: () => pullRequests.current,
  refreshAwake
})

attachDaemonBridge({
  daemon,
  getServer: () => server,
  getAwake: () => awake,
  conversations,
  terminals,
  environment,
  cliMaintenance,
  smallModels,
  discussions,
  squads,
  profiles,
  getSquadCalls: () => squadCalls,
  getDelegationDelivery: () => delegationDelivery,
  schedules,
  getSourceInvestigations: () => automationBundle?.sourceInvestigations,
  getSourceFixes: () => automationBundle?.sourceFixes,
  usage,
  refreshAwake
})

const token = randomBytes(32).toString('hex')
server = await startRpcServer({
  port: Number(process.env.ANTUMI_PORT ?? 0),
  token,
  handlers: createRpcHandlersFromDeps({
    service,
    conversations,
    projects,
    gitFavorites,
    sessions: daemon,
    usage,
    sources,
    attachments: { store: attachments, uploads: new AttachmentUploads(attachments), sweeper: attachmentSweeper },
    terminals,
    worktrees,
    browser,
    awake,
    terminalCommands,
    limits,
    runs,
    turns,
    chatSettings,
    environment,
    schedules,
    chatCommands,
    routines,
    discussions,
    wire,
    gitChanged: () => {
      server?.broadcast('git.changed', {})
      profiles.tick()
    },
    squads,
    todos,
    plugins,
    skills,
    mcpServers,
    smallModels,
    projectConfigs,
    modelProviders,
    sessionImports,
    accounts,
    cliMaintenance,
    analytics,
    automation,
    pets,
    projectStar: new ProjectStar(sources),
    profiles,
    bookmarks,
    browserHistory,
    sourceUpdates: automationBundle.sourceUpdates,
    pullRequestStore: {
      store: pullRequestStore,
      changed: (taskId, links) => server?.broadcast('pullRequests.changed', { taskId, links }),
      ready: (prService) => {
        pullRequests.current = prService
      }
    },
    browserSites,
    mobile,
    channels,
    squadCalls,
    writeback: automationBundle.writeback,
    agentProxy
  })
})
await writeCoreEndpoint({ port: server.port, token, pid: process.pid, protocolVersion: PROTOCOL_VERSION, version: packageJson.version })
mobile.seed(conversations.list(true, true, true))
await mobile.start(coreUrl({ port: server.port, token }))
channels.start()
daemon.start()
await awake.start()
refreshAwake()
usage.start()
pullRequests.current?.start()
analytics.start()
automation.start()
announcements.start()
routines.start()
schedules.start()
autoArchive.start()
worktreeAutoClean.start()
environment.start()
refreshAwake()
void turns.catchUp().catch((error: unknown) => console.error('[antumi-core] counting earlier chat turns failed:', error))
void analytics
  .catchUp((stage) => conversations.stageChatItems(stage.conversationId, stage.id), smallModels.endedSince(0))
  .catch((error: unknown) => console.error('[antumi-core] rebuilding usage history failed:', error))
automationBundle.sourceInvestigations.start()
sources.start()
automationBundle.sourceUpdates.start()
void automationBundle.writeback.drain()
setInterval(() => void conversations.releaseIdle(), 60_000).unref()
wire.prune()
setInterval(() => wire.prune(), 6 * 60 * 60_000).unref()
console.log(`[antumi-core] listening on 127.0.0.1:${server.port} (home ${paths.home}) after ${process.uptime().toFixed(1)}s`)

let shuttingDown = false
async function shutdown(): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  bus.clear()
  announcements.stop()
  await schedules.stop()
  await automation.close()
  await usage.stop()
  setActiveAgentProxy(null)
  await agentProxy.close()
  await analytics.close()
  routines.stop()
  autoArchive.stop()
  worktreeAutoClean.stop()
  await delegationDelivery?.close()
  await squadCalls?.close()
  await profiles.close()
  await squads.close()
  discussions.close()
  automationBundle?.sourceUpdates.stop()
  pullRequests.current?.stop()
  automationBundle?.sourceInvestigations.suspend()
  sources.stop()
  await plugins.close()
  await pets.close()
  await sources.pause(sources.list().map((source) => source.provider))
  awake?.stop()
  cliMaintenance.close()
  daemon.stop()
  mobile.stop()
  channels?.stop()
  await server?.close()
  await automationBundle?.sourceFixes.close()
  await automationBundle?.sourceInvestigations.stop()
  await removeCoreEndpoint(process.pid)
  automationBundle?.writeback.close()
  await automationBundle?.sourceUpdates.close()
  automationBundle?.sourceUpdateStore.close()
  store.close()
  conversationsStore.close()
  runs.close()
  turns.close()
  smallModels.close()
  projects.close()
  gitFavorites.close()
  pullRequestStore.close()
  bookmarks.close()
  browserHistory.close()
  browserSites.close()
  mobileStore.close()
  channelStore.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
