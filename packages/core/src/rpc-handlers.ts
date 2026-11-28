import type { PullRequestLink } from '@antumi/protocol'
import type { AgentAccountStore } from './agent-accounts'
import type { AgentCliMaintenance } from './agent-cli-maintenance'
import type { AgentProfileService } from './agent-profile-service'
import type { AgentProxyService } from './agent-proxy'
import type { AgentRunStore } from './agent-run-store'
import type { AttachmentStore } from './attachment-store'
import type { AttachmentSweeper } from './attachment-sweep'
import type { AttachmentUploads } from './attachment-uploads'
import type { BookmarkStore } from './bookmarks'
import type { BrowserHistoryStore } from './browser-history'
import type { BrowserService } from './browser-service'
import type { BrowserSiteStore } from './browser-sites'
import type { ChannelService } from './channel-service'
import type { ChatCommandStore } from './chat-commands'
import type { ChatSettingsStore } from './chat-settings'
import type { ChatTurnStore } from './chat-turn-store'
import type { ComputerAwakeService } from './computer-awake-service'
import type { ConversationService } from './conversation-service'
import type { SessionHost } from './daemon-client'
import type { DiscussionService } from './discussion-service'
import type { EnvironmentService } from './environment-check'
import type { GitFavoriteStore } from './git-favorite-store'
import type { McpServerStore } from './mcp-servers'
import type { MobileService } from './mobile-service'
import type { ModelProviderStore } from './model-providers'
import type { PetLibrary } from './pet-library'
import type { PluginService } from './plugin-service'
import type { ProjectConfigStore } from './project-config'
import type { ProjectRegistry } from './project-registry'
import type { ProjectStar } from './project-star'
import type { PullRequestService } from './pull-request-service'
import type { PullRequestStore } from './pull-request-store'
import type { RoutineService } from './routine-service'
import type { RpcHandlers } from './rpc-server'
import type { ScheduleService } from './schedule-service'
import type { SessionImports } from './session-imports'
import type { SkillsLibrary } from './skills-library'
import type { SmallModelStore } from './small-model-store'
import type { SourceService } from './source-service'
import type { SourceUpdates } from './source-updates'
import type { SourceWriteback } from './source-writeback'
import type { SquadCallService } from './squad-call-service'
import type { SquadService } from './squad-service'
import type { TaskService } from './task-service'
import type { TerminalCommandStore } from './terminal-commands'
import type { TerminalService } from './terminal-service'
import type { TodoStore } from './todo-store'
import type { UsageAnalytics } from './usage-analytics'
import type { UsageAutomation } from './usage-automation'
import type { UsageLimitResumes } from './usage-limit-resume'
import type { UsageService } from './usage-service'
import type { WireLog } from './wire-log'
import type { WorktreeService } from './worktree-service'
import { createCollaborationRpcHandlers } from './rpc/collaboration'
import { createRpcContext, type RpcDependencies } from './rpc/context'
import { createConversationRpcHandlers } from './rpc/conversations'
import { createGitRpcHandlers } from './rpc/git'
import { createIntegrationsRpcHandlers } from './rpc/integrations'
import { createSourcesRpcHandlers } from './rpc/sources'
import { createSystemRpcHandlers } from './rpc/system'
import { createTaskRpcHandlers } from './rpc/tasks'

export type { RpcDependencies } from './rpc/context'

export function createRpcHandlersFromDeps(deps: RpcDependencies): RpcHandlers {
  const ctx = createRpcContext(deps)
  return {
    ...createTaskRpcHandlers(ctx),
    ...createConversationRpcHandlers(ctx),
    ...createGitRpcHandlers(ctx),
    ...createCollaborationRpcHandlers(ctx),
    ...createSourcesRpcHandlers(ctx),
    ...createIntegrationsRpcHandlers(ctx),
    ...createSystemRpcHandlers(ctx)
  } satisfies RpcHandlers
}

export function createRpcHandlers(
  service: TaskService,
  conversations: ConversationService,
  projects: ProjectRegistry,
  gitFavorites: GitFavoriteStore,
  sessions: SessionHost,
  usage: UsageService,
  sources: SourceService,
  attachments: { store: AttachmentStore; uploads: AttachmentUploads; sweeper?: AttachmentSweeper },
  terminals: TerminalService,
  worktrees: WorktreeService,
  browser: BrowserService,
  awake: ComputerAwakeService,
  terminalCommands: TerminalCommandStore,
  limits: UsageLimitResumes,
  runs: AgentRunStore,
  turns: ChatTurnStore,
  chatSettings: ChatSettingsStore,
  environment: EnvironmentService,
  schedules: ScheduleService,
  chatCommands: ChatCommandStore,
  routines: RoutineService,
  discussions: DiscussionService,
  wire: WireLog,
  gitChanged: () => void = () => {},
  squads?: SquadService,
  todos?: TodoStore,
  plugins?: PluginService,
  skills?: SkillsLibrary,
  mcpServers?: McpServerStore,
  smallModels?: SmallModelStore,
  projectConfigs?: ProjectConfigStore,
  modelProviders?: ModelProviderStore,
  sessionImports?: SessionImports,
  accounts?: AgentAccountStore,
  cliMaintenance?: AgentCliMaintenance,
  analytics?: UsageAnalytics,
  automation?: UsageAutomation,
  pets?: PetLibrary,
  projectStar?: ProjectStar,
  profiles?: AgentProfileService,
  bookmarks?: BookmarkStore,
  browserHistory?: BrowserHistoryStore,
  sourceUpdates?: SourceUpdates,
  pullRequestStore?: { store: PullRequestStore; changed: (taskId: string, links: PullRequestLink[]) => void; ready?: (service: PullRequestService) => void },
  browserSites?: BrowserSiteStore,
  mobile?: MobileService,
  channels?: ChannelService,
  squadCalls?: SquadCallService,
  writeback?: SourceWriteback,
  agentProxy?: AgentProxyService
): RpcHandlers {
  return createRpcHandlersFromDeps({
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
    gitChanged,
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
  })
}
