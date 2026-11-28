import { homedir } from 'node:os'
import { CORE_FEATURES, PROTOCOL_VERSION, type ChatItem, type PullRequestLink } from '@antumi/protocol'
import packageJson from '../../package.json' with { type: 'json' }
import type { AgentAccountStore } from '../agent-accounts'
import type { AgentCliMaintenance } from '../agent-cli-maintenance'
import { AgentCliInstaller } from '../agent-cli-installation'
import type { AgentProfileService } from '../agent-profile-service'
import type { AgentProxyService } from '../agent-proxy'
import { AgentPullRequests } from '../agent-pull-requests'
import type { AgentRunStore } from '../agent-run-store'
import { AgentTerminals } from '../agent-terminals'
import type { AttachmentStore } from '../attachment-store'
import type { AttachmentSweeper } from '../attachment-sweep'
import type { AttachmentUploads } from '../attachment-uploads'
import type { BookmarkStore } from '../bookmarks'
import type { BrowserHistoryStore } from '../browser-history'
import type { BrowserService } from '../browser-service'
import type { BrowserSiteStore } from '../browser-sites'
import { cleanSlug, slugPrompt } from '../branch-slug'
import { CcSwitchImport } from '../cc-switch-import'
import type { ChannelService } from '../channel-service'
import type { ChatCommandStore } from '../chat-commands'
import type { ChatSettingsStore } from '../chat-settings'
import type { ChatTurnStore } from '../chat-turn-store'
import type { ComputerAwakeService } from '../computer-awake-service'
import { ConversationFiles } from '../conversation-files'
import type { ConversationService } from '../conversation-service'
import type { SessionHost } from '../daemon-client'
import { FormatSuggestions } from '../discussion-format-suggestion'
import type { DiscussionService } from '../discussion-service'
import type { EnvironmentService } from '../environment-check'
import type { GitFavoriteStore } from '../git-favorite-store'
import { GitService } from '../git-service'
import { GitHubClient } from '../github-client'
import type { McpServerStore } from '../mcp-servers'
import type { MobileService } from '../mobile-service'
import type { ModelProviderStore } from '../model-providers'
import type { PetLibrary } from '../pet-library'
import type { PluginService } from '../plugin-service'
import { PortService } from '../port-service'
import type { ProjectConfigStore } from '../project-config'
import type { ProjectRegistry } from '../project-registry'
import type { ProjectStar } from '../project-star'
import { PullRequestService } from '../pull-request-service'
import type { PullRequestStore } from '../pull-request-store'
import { QuickRequests } from '../quick-request'
import { Rejection } from '../rejection'
import type { RoutineService } from '../routine-service'
import type { Connection } from '../rpc-server'
import type { ScheduleService } from '../schedule-service'
import type { SessionImports } from '../session-imports'
import type { SkillsLibrary } from '../skills-library'
import type { SmallModelStore } from '../small-model-store'
import { condensedReport, condensePrompt } from '../source-report-prompt'
import type { SourceService } from '../source-service'
import type { SourceUpdates } from '../source-updates'
import type { SourceWriteback } from '../source-writeback'
import type { SquadCallService } from '../squad-call-service'
import type { SquadService } from '../squad-service'
import type { TaskService } from '../task-service'
import type { TerminalCommandStore } from '../terminal-commands'
import type { TerminalService } from '../terminal-service'
import type { TodoStore } from '../todo-store'
import { TranslationService } from '../translation-service'
import type { UsageAnalytics } from '../usage-analytics'
import type { UsageAutomation } from '../usage-automation'
import type { UsageLimitResumes } from '../usage-limit-resume'
import type { UsageService } from '../usage-service'
import type { WireLog } from '../wire-log'
import type { WorktreeService } from '../worktree-service'

export const OK = { ok: true } as const

export type RpcDependencies = {
  service: TaskService
  conversations: ConversationService
  projects: ProjectRegistry
  gitFavorites: GitFavoriteStore
  sessions: SessionHost
  usage: UsageService
  sources: SourceService
  attachments: { store: AttachmentStore; uploads: AttachmentUploads; sweeper?: AttachmentSweeper }
  terminals: TerminalService
  worktrees: WorktreeService
  browser: BrowserService
  awake: ComputerAwakeService
  terminalCommands: TerminalCommandStore
  limits: UsageLimitResumes
  runs: AgentRunStore
  turns: ChatTurnStore
  chatSettings: ChatSettingsStore
  environment: EnvironmentService
  schedules: ScheduleService
  chatCommands: ChatCommandStore
  routines: RoutineService
  discussions: DiscussionService
  wire: WireLog
  gitChanged?: () => void
  squads?: SquadService
  todos?: TodoStore
  plugins?: PluginService
  skills?: SkillsLibrary
  mcpServers?: McpServerStore
  smallModels?: SmallModelStore
  projectConfigs?: ProjectConfigStore
  modelProviders?: ModelProviderStore
  sessionImports?: SessionImports
  accounts?: AgentAccountStore
  cliMaintenance?: AgentCliMaintenance
  analytics?: UsageAnalytics
  automation?: UsageAutomation
  pets?: PetLibrary
  projectStar?: ProjectStar
  profiles?: AgentProfileService
  bookmarks?: BookmarkStore
  browserHistory?: BrowserHistoryStore
  sourceUpdates?: SourceUpdates
  pullRequestStore?: {
    store: PullRequestStore
    changed: (taskId: string, links: PullRequestLink[]) => void
    ready?: (service: PullRequestService) => void
  }
  browserSites?: BrowserSiteStore
  mobile?: MobileService
  channels?: ChannelService
  squadCalls?: SquadCallService
  writeback?: SourceWriteback
  agentProxy?: AgentProxyService
}

export function createRpcContext(deps: RpcDependencies) {
  const {
    service,
    conversations,
    projects,
    gitFavorites,
    sessions,
    usage,
    sources,
    attachments,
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
    gitChanged = () => {},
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
    projectStar,
    profiles,
    bookmarks,
    browserHistory,
    sourceUpdates,
    pullRequestStore,
    browserSites,
    mobile,
    channels,
    squadCalls,
    writeback,
    agentProxy
  } = deps

  const git = new GitService(service, conversations, gitFavorites, gitChanged)
  const pullRequests = pullRequestStore
    ? new PullRequestService(service, git, pullRequestStore.store, new GitHubClient(sources), {
        changed: pullRequestStore.changed,
        chat: {
          turnOver: (id) => conversations.turnOver(id),
          resumeChat: (taskId) => service.resumeChat(taskId).then(() => {}),
          send: (id, text) => conversations.send(id, text),
          putText: (id, text) => attachments.store.putText(id, Buffer.from(text, 'utf8'))
        },
        accepting: {
          enabled: () => chatSettings.current().pullRequestAutoAccept ?? false,
          accept: (taskId) => {
            service.move(taskId, 'done')
          }
        }
      })
    : undefined
  if (pullRequests) pullRequestStore?.ready?.(pullRequests)

  const agentPullRequests = pullRequests
    ? new AgentPullRequests(
        (id) => {
          const conversation = conversations.get(id)
          return { agent: conversation.agent, taskId: conversation.taskId ?? null, readOnly: conversation.workspaceReadOnly ?? false }
        },
        pullRequests,
        (id, title, detail) => conversations.askPullRequest(id, title, detail)
      )
    : undefined

  conversations.setGitGuard((dirs) => git.guardAgent(dirs))
  service.setGitGuard((dirs) => git.guardAgent(dirs))
  conversations.setGitPreparation((dirs, run, requireIdle) => (requireIdle ? git.withRepositories(dirs, run) : git.withRepositoryLock(dirs, run)))
  worktrees.setGitRemoval((dirs, run) => git.withRepositoryLock(dirs, run))
  profiles?.setGitLock((dirs, run) => git.withRepositoryLock(dirs, run))

  const files = new ConversationFiles((id) => conversations.get(id))
  const quick = new QuickRequests({
    catalog: (agent) => conversations.chatCatalog(agent),
    accounting: smallModels,
    account: async (agent) => {
      const launch = await accounts?.launch(agent)
      return launch ? { ...launch, identity: accounts?.list().accounts.find((entry) => entry.agent === agent && entry.id === launch.id)?.email ?? null } : null
    },
    observe: (facts) => analytics?.quick(facts)
  })
  const translations = new TranslationService(quick)
  const formatSuggestions = new FormatSuggestions(quick)

  conversations.setTitleGenerator(async (conversation, prompt) =>
    (
      await quick.ask(
        conversation.agent,
        prompt,
        chatSettings.current().titleModels[conversation.agent],
        {
          kind: 'title',
          conversationId: conversation.id,
          baseline: () => conversations.costBaseline(conversation.id)
        },
        conversations.quickProvider(conversation.id)
      )
    ).text
  )

  writeback?.setCondenser(async (conversationId, platform, reply, guidance) => {
    const conversation = conversations.get(conversationId)
    const { text } = await quick.ask(
      conversation.agent,
      condensePrompt(platform, reply, guidance),
      chatSettings.current().titleModels[conversation.agent],
      undefined,
      conversations.quickProvider(conversationId)
    )
    return condensedReport(text)
  })

  service.setBranchNamer(async (agent, title, modelProvider) =>
    cleanSlug(
      (
        await quick.ask(
          agent,
          slugPrompt(title),
          undefined,
          undefined,
          modelProvider ? conversations.quickProviderFor(modelProvider, agent) : undefined
        )
      ).text
    )
  )

  const cliInstaller = new AgentCliInstaller(environment, terminals)
  const ports = new PortService(sessions, () => ({ terminals: terminals.list(), conversations: conversations.listAll(), tasks: service.list() }))
  const agentTerminals = new AgentTerminals(
    (id) => {
      const conversation = conversations.get(id)
      return { agent: conversation.agent, cwd: conversation.workspacePath }
    },
    (id, cwd, command) => terminals.run(id, cwd, command),
    (id, command, cwd) => conversations.askTerminal(id, command, cwd)
  )
  const ccSwitchImport = modelProviders ? new CcSwitchImport(modelProviders) : null

  const hello = () => ({
    protocolVersion: PROTOCOL_VERSION,
    serverVersion: packageJson.version,
    home: { path: homedir(), windows: process.platform === 'win32' },
    features: CORE_FEATURES.filter(
      (feature) =>
        (feature !== 'agent-proxy' || Boolean(agentProxy)) &&
        (feature !== 'agent-profiles' || Boolean(profiles)) &&
        (feature !== 'project-star' || Boolean(projectStar)) &&
        (feature !== 'bookmarks' || Boolean(bookmarks)) &&
        (feature !== 'browser-history' || Boolean(browserHistory)) &&
        (feature !== 'browser-sites' || Boolean(browserSites)) &&
        (feature !== 'pets' || Boolean(pets)) &&
        (feature !== 'squads' || Boolean(squads)) &&
        (feature !== 'squad-calls' || Boolean(squadCalls)) &&
        (!['plugins', 'plugin-recommendations', 'plugin-packages', 'plugin-pages'].includes(feature) || Boolean(plugins)) &&
        (!['skills-library', 'skills-search', 'skills-activation'].includes(feature) || Boolean(skills)) &&
        (feature !== 'mcp-servers' || Boolean(mcpServers)) &&
        (feature !== 'small-model-stats' || Boolean(smallModels)) &&
        (!['model-providers', 'model-provider-models', 'cc-switch-import'].includes(feature) || Boolean(modelProviders)) &&
        (feature !== 'agent-accounts' || Boolean(accounts)) &&
        (feature !== 'pull-requests' || Boolean(pullRequests)) &&
        (feature !== 'mobile' || Boolean(mobile)) &&
        (!['channels', 'channel-readiness', 'channel-tasks'].includes(feature) || Boolean(channels)) &&
        (feature !== 'attachment-sweep' || Boolean(attachments.sweeper)) &&
        (!['source-writeback', 'source-writeback-lanes', 'source-writeback-per-type'].includes(feature) || Boolean(writeback))
    )
  })

  const notChannel = (id: string): void => {
    if (conversations.get(id).channel) throw new Rejection('channel-managed', 'this conversation answers a chat platform; change it from its agent')
  }

  const requireRecentForPhone = (connection: Connection, paths: readonly string[]): void => {
    if (!connection.mobile) return
    const recent = new Set(projects.recent())
    if (!paths.every((each) => recent.has(each))) throw new Rejection('mobile-project-not-recent', 'pick a recent project')
  }

  const page = (result: { items: ChatItem[]; before: string | null; truncated?: boolean }) => ({
    ...result,
    items: limits.decorate(smallModels?.decorate(result.items) ?? result.items)
  })

  const userTask = <T>(id: string, act: () => T): T => {
    sources.automatic?.takeover(id)
    const conversationId = service.get(id).conversationId
    if (conversationId) sources.automatic?.takeover(conversationId)
    return act()
  }

  const userActed = async <T>(id: string, act: () => Promise<T>): Promise<T> => {
    conversations.attend(id)
    const since = limits.mark()
    const result = await act()
    limits.cancelFor(id, since)
    return result
  }

  const userSent = async <T>(id: string, act: () => Promise<T>): Promise<T> => {
    const result = await userActed(id, act)
    sources.automatic?.takeover(id)
    return result
  }

  return {
    ...deps,
    git,
    pullRequests,
    agentPullRequests,
    files,
    quick,
    translations,
    formatSuggestions,
    cliInstaller,
    ports,
    agentTerminals,
    hello,
    notChannel,
    requireRecentForPhone,
    page,
    userTask,
    userActed,
    userSent,
    writer: (): SourceWriteback => {
      if (!writeback) throw new Rejection('source-writeback-unavailable')
      return writeback
    },
    mobileService: (): MobileService => {
      if (!mobile) throw new Rejection('mobile-unavailable')
      return mobile
    },
    channelService: (): ChannelService => {
      if (!channels) throw new Rejection('channels-unavailable')
      return channels
    },
    teamCalls: (): SquadCallService => {
      if (!squadCalls) throw new Rejection('squad-calls-unavailable')
      return squadCalls
    },
    profileService: (): AgentProfileService => {
      if (!profiles) throw new Rejection('profile-unavailable')
      return profiles
    },
    bookmarkStore: (): BookmarkStore => {
      if (!bookmarks) throw new Rejection('bookmarks-unavailable')
      return bookmarks
    },
    siteStore: (): BrowserSiteStore => {
      if (!browserSites) throw new Rejection('browser-sites-unavailable')
      return browserSites
    },
    historyStore: (): BrowserHistoryStore => {
      if (!browserHistory) throw new Rejection('browser-history-unavailable')
      return browserHistory
    },
    petLibrary: (): PetLibrary => {
      if (!pets) throw new Rejection('pets-unavailable')
      return pets
    },
    maintenance: (): AgentCliMaintenance => {
      if (!cliMaintenance) throw new Rejection('agent-cli-maintenance-unavailable')
      return cliMaintenance
    },
    requirePullRequests: (): PullRequestService => {
      if (!pullRequests) throw new Rejection('pull-requests-unavailable')
      return pullRequests
    },
    requireAgentPullRequests: (): AgentPullRequests => {
      if (!agentPullRequests) throw new Rejection('pull-requests-unavailable')
      return agentPullRequests
    },
    requireProjectConfigs: (): ProjectConfigStore => {
      if (!projectConfigs) throw new Rejection('project-config-unavailable')
      return projectConfigs
    },
    squadService: (): SquadService => {
      if (!squads) throw new Rejection('squad-unavailable')
      return squads
    },
    skillsLibrary: (): SkillsLibrary => {
      if (!skills) throw new Rejection('skills-unavailable')
      return skills
    },
    mcpServerStore: (): McpServerStore => {
      if (!mcpServers) throw new Rejection('mcp-unavailable')
      return mcpServers
    },
    accountStore: (): AgentAccountStore => {
      if (!accounts) throw new Rejection('accounts-unavailable')
      return accounts
    },
    imports: (): SessionImports => {
      if (!sessionImports) throw new Rejection('session-import-unavailable')
      return sessionImports
    },
    ccSwitchImporter: (): CcSwitchImport => {
      if (!ccSwitchImport) throw new Rejection('model-providers-unavailable')
      return ccSwitchImport
    },
    modelProviderStore: (): ModelProviderStore => {
      if (!modelProviders) throw new Rejection('model-providers-unavailable')
      return modelProviders
    },
    pluginService: (): PluginService => {
      if (!plugins) throw new Rejection('plugins-unavailable', '当前 core 不支持插件')
      return plugins
    },
    todosOf: (id: string): TodoStore => {
      if (!todos) throw new Rejection('todos-unavailable')
      conversations.get(id)
      return todos
    }
  }
}

export type RpcContext = ReturnType<typeof createRpcContext>
