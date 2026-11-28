import type {
  AgentAccounts,
  AgentCliStatus,
  AgentKind,
  AgentProfile,
  AgentUsage,
  Bookmark,
  BrowserStatus,
  ChatSettings,
  ComputerAwakeStatus,
  Conversation,
  ConversationConfiguration,
  Discussion,
  DiscussionFormat,
  Environment,
  LoginNotice,
  LoginPrompt,
  McpServer,
  ModelProvider,
  PluginInfo,
  PullRequestLink,
  Routine,
  RpcConnection,
  SavedChatCommand,
  ScheduledRun,
  SkillRepo,
  SourceDescriptor,
  SourceInbox,
  SourceProblem,
  SourceUpdateSummary,
  SourceWriteback,
  Squad,
  SquadPlanRef,
  SquadRun,
  Task,
  Terminal,
  TerminalCommand
} from '@antumi/protocol'
import type { PanelKind } from '../../../shared/panel-window'
import type { AttentionSummaryMode } from '../attention-summaries'
import type { InspectorTab } from '../components/Inspector'
import type { FileScope } from '../file-tabs'
import type { ChatEdit, InspectorFile } from '../inspector-file'
import type { PluginPageRef } from '../plugin-pages'
import type { SearchCategory } from '../search-palette'
import type { UtilityPanelKind } from '../utility-panel-order'

export type OverviewFilter = null | 'mine' | 'todos' | 'running' | 'next' | 'unread'
export type OverviewPane = 'now' | 'stats'
export type RoutinesTab = 'routines' | 'schedules'
export type ConnectionState = 'waiting-for-core' | 'connecting' | 'connected'
export type TaskView = 'detail' | 'chat'
export type Section = 'tasks' | 'conversations' | 'discussions' | 'squads' | 'plugin'
export type DraftMode = 'single' | 'group'

export type DraftIssue = {
  provider: string
  instance: string
  key: string
  title: string
  url: string
  source: string
}

export type DraftCarry = {
  text: string
  projects: readonly string[]
  agent: AgentKind | null
  modelProvider?: string | null
  model: string | null
  format?: DiscussionFormat
}

export type NewTaskDraft = {
  title: string
  repos: readonly string[]
  agent: AgentKind | null
}

export type LoginState = {
  provider: string
  instance: string
  name: string
  flowId: string
  prompt: { promptId: string; prompt: LoginPrompt } | null
  notices: LoginNotice[]
  result: { account: string | null; problem: SourceProblem | null } | null
}

export type CoreState = {
  connection: ConnectionState
  rpc: RpcConnection | null
  tasks: Record<string, Task>
  conversations: Record<string, Conversation>
  unseen: Readonly<Record<string, true>>
  section: Section
  selectedConversationId: string | null
  conversationDraft: boolean
  conversationDraftMode: DraftMode
  conversationDraftCarry: DraftCarry | null
  agentProfiles: Record<string, AgentProfile>
  agentProfilesTab: 'profiles' | 'squads'
  draftProfileId: string | null
  squads: Record<string, Squad>
  squadRuns: Record<string, SquadRun>
  selectedSquadId: string | null
  squadDraft: boolean
  squadLaunch: boolean
  squadPlan: SquadPlanRef | null
  discussions: Record<string, Discussion>
  selectedDiscussionId: string | null
  pluginPage: PluginPageRef | null
  plugins: PluginInfo[] | null
  discussionDraftFrom: { discussion: Discussion } | null
  conversationDraftProjects: { paths: readonly string[] } | null
  conversationDraftIssue: DraftIssue | null
  conversationDraftFrom: { key: string; title: string; configuration: ConversationConfiguration } | null
  taskMemberConversationId: string | null
  selectedId: string | null
  view: TaskView
  inspectorOpen: boolean
  taskInspectorTab: InspectorTab
  taskInspectorPlan: string | null
  conversationInspectorOpen: boolean
  conversationInspectorTab: InspectorTab
  agentCallFocus: string | null
  conversationPlan: string | null
  gitRevision: number
  inspectorFile: InspectorFile | null
  chatReveal: (ChatEdit & { seq: number }) | null
  browser: BrowserStatus | null
  awake: ComputerAwakeStatus | null
  chatSettings: ChatSettings | null
  agentCli: Partial<Record<AgentKind, AgentCliStatus>>
  environment: Environment | null
  newTaskOpen: boolean
  newTaskDraft: NewTaskDraft | null
  taskLaunchId: string | null
  startingTasks: readonly string[]
  settingsOpen: boolean
  settingsSection: string | null
  inboxOpen: boolean
  inboxTab: string | null
  gitPanelOpen: boolean
  gitMaximized: boolean
  gitLocation: { project: string; workspace: string } | null
  worktreesOpen: boolean
  routinesOpen: boolean
  routinesTab: RoutinesTab
  routines: Routine[]
  overviewOpen: boolean
  guideOpen: boolean
  overviewView: OverviewPane
  overviewFilter: OverviewFilter
  overviewScroll: number
  attentionSummaryMode: AttentionSummaryMode | null
  attentionSummaryLoading: boolean
  attentionSummaryError: string | null
  schedules: ScheduledRun[]
  error: string | null
  usage: Partial<Record<AgentKind, AgentUsage>> | null
  accountUsage: AgentUsage[]
  accounts: AgentAccounts | null
  usageCardAgent: AgentKind | null
  sources: SourceDescriptor[] | null
  sourceUpdates: Record<string, SourceUpdateSummary>
  sourceWriteback: Record<string, SourceWriteback>
  pullRequests: Record<string, PullRequestLink[]>
  inboxes: Record<string, SourceInbox>
  terminals: Terminal[]
  terminalPanelOpen: boolean
  terminalMaximized: boolean
  portsPanelOpen: boolean
  portsMaximized: boolean
  filesPanelOpen: boolean
  filesMaximized: boolean
  filesFolders: { scope: FileScope; context: string } | null
  search: SearchCategory | null
  browserPanelOpen: boolean
  browserMaximized: boolean
  panelWindows: PanelKind[]
  utilityPanelOrder: UtilityPanelKind[]
  activeTerminalId: string | null
  terminalCommands: TerminalCommand[]
  bookmarks: Bookmark[]
  browserHistoryVersion: number
  chatCommands: SavedChatCommand[]
  skillRepos: SkillRepo[]
  mcpServers: McpServer[]
  modelProviders: ModelProvider[]
  login: LoginState | null
}

export const PAGES_CLOSED = {
  settingsOpen: false,
  worktreesOpen: false,
  routinesOpen: false,
  overviewOpen: false,
  inboxOpen: false
} as const

export const OVERVIEW = {
  overviewOpen: true,
  guideOpen: false,
  section: 'tasks',
  selectedId: null,
  selectedConversationId: null,
  conversationDraft: false,
  squadDraft: false,
  inboxOpen: false,
  worktreesOpen: false,
  routinesOpen: false,
  settingsOpen: false
} as const

export const INITIAL_CORE_STATE: CoreState = {
  connection: 'connecting',
  rpc: null,
  tasks: {},
  conversations: {},
  unseen: {},
  section: 'tasks',
  selectedConversationId: null,
  conversationDraft: false,
  conversationDraftProjects: null,
  conversationDraftIssue: null,
  conversationDraftFrom: null,
  agentProfiles: {},
  agentProfilesTab: 'profiles',
  draftProfileId: null,
  squads: {},
  squadRuns: {},
  selectedSquadId: null,
  squadDraft: false,
  squadLaunch: false,
  squadPlan: null,
  discussions: {},
  selectedDiscussionId: null,
  pluginPage: null,
  plugins: null,
  discussionDraftFrom: null,
  conversationDraftMode: 'single',
  conversationDraftCarry: null,
  taskMemberConversationId: null,
  selectedId: null,
  view: 'detail',
  inspectorOpen: false,
  taskInspectorTab: 'changes',
  taskInspectorPlan: null,
  conversationInspectorOpen: false,
  conversationInspectorTab: 'changes',
  agentCallFocus: null,
  conversationPlan: null,
  gitRevision: 0,
  inspectorFile: null,
  chatReveal: null,
  browser: null,
  awake: null,
  chatSettings: null,
  agentCli: {},
  environment: null,
  newTaskOpen: false,
  newTaskDraft: null,
  taskLaunchId: null,
  startingTasks: [],
  settingsOpen: false,
  settingsSection: null,
  inboxOpen: false,
  inboxTab: null,
  gitPanelOpen: false,
  gitMaximized: false,
  gitLocation: null,
  worktreesOpen: false,
  routinesOpen: false,
  routinesTab: 'routines',
  overviewOpen: true,
  guideOpen: false,
  overviewView: 'now',
  overviewFilter: null,
  overviewScroll: 0,
  attentionSummaryMode: null,
  attentionSummaryLoading: true,
  attentionSummaryError: null,
  schedules: [],
  routines: [],
  error: null,
  usage: null,
  accountUsage: [],
  accounts: null,
  usageCardAgent: null,
  sources: null,
  sourceUpdates: {},
  sourceWriteback: {},
  pullRequests: {},
  inboxes: {},
  terminals: [],
  terminalPanelOpen: false,
  terminalMaximized: false,
  portsPanelOpen: false,
  portsMaximized: false,
  filesPanelOpen: false,
  filesMaximized: false,
  filesFolders: null,
  search: null,
  browserPanelOpen: false,
  browserMaximized: false,
  panelWindows: [],
  utilityPanelOrder: [],
  activeTerminalId: null,
  terminalCommands: [],
  bookmarks: [],
  browserHistoryVersion: 0,
  chatCommands: [],
  skillRepos: [],
  mcpServers: [],
  modelProviders: [],
  login: null
}
