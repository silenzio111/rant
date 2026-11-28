import type { AgentCliMaintenance } from '../agent-cli-maintenance'
import type { AgentProfileService } from '../agent-profile-service'
import type { ComputerAwakeService } from '../computer-awake-service'
import type { ConversationService } from '../conversation-service'
import type { DaemonClient } from '../daemon-client'
import type { DelegationDeliveryService } from '../delegation-delivery-service'
import type { DiscussionService } from '../discussion-service'
import type { EnvironmentService } from '../environment-check'
import type { RpcServer } from '../rpc-server'
import type { ScheduleService } from '../schedule-service'
import type { SmallModelStore } from '../small-model-store'
import type { SourceFixService } from '../source-fix-service'
import type { SourceInvestigationService } from '../source-investigation-service'
import type { SquadCallService } from '../squad-call-service'
import type { SquadService } from '../squad-service'
import type { TerminalService } from '../terminal-service'
import type { UsageService } from '../usage-service'

export type DaemonBridgeDeps = {
  daemon: DaemonClient
  getServer: () => RpcServer | null
  getAwake: () => ComputerAwakeService | null
  conversations: ConversationService
  terminals: TerminalService
  environment: EnvironmentService
  cliMaintenance: AgentCliMaintenance
  smallModels: SmallModelStore
  discussions: DiscussionService
  squads: SquadService
  profiles: AgentProfileService
  getSquadCalls: () => SquadCallService | undefined
  getDelegationDelivery: () => DelegationDeliveryService | undefined
  schedules: ScheduleService
  getSourceInvestigations: () => SourceInvestigationService | undefined
  getSourceFixes: () => SourceFixService | undefined
  usage: UsageService
  refreshAwake: () => void
}

export function attachDaemonBridge(deps: DaemonBridgeDeps): void {
  const {
    daemon,
    getServer,
    getAwake,
    conversations,
    terminals,
    environment,
    cliMaintenance,
    smallModels,
    discussions,
    squads,
    profiles,
    getSquadCalls,
    getDelegationDelivery,
    schedules,
    getSourceInvestigations,
    getSourceFixes,
    usage,
    refreshAwake
  } = deps

  daemon.onEvent((event) => {
    const { sessionId } = event
    const attached = [...(getServer()?.connections ?? [])].filter((c) => c.attached.has(sessionId))
    if (event.event === 'data') {
      conversations.handleData(event)
      attached.forEach((c) => c.notify('sessions.data', { sessionId, data: event.data, offset: event.offset }))
    } else if (event.event === 'exit') {
      const installation = terminals.list().some((terminal) => terminal.sessionId === sessionId && !terminal.conversationId && terminal.command)
      attached.forEach((c) => c.notify('sessions.exit', { sessionId, exitCode: event.exitCode }))
      conversations.handleExit(sessionId, event.exitCode)
      terminals.handleExit(sessionId, event.exitCode)
      if (installation) {
        void environment
          .check(true)
          .then((detected) => cliMaintenance.refreshInstalled(detected))
          .catch((error: unknown) => console.error('[antumi-core] post-install detection failed', error))
      }
      void usage.refresh()
      refreshAwake()
    } else {
      conversations.handleStderr(sessionId, event.data)
    }
  })

  daemon.onConnect(() => {
    getAwake()?.reconnect()
    const listedAt = Date.now()
    daemon
      .request('list', {})
      .then(async ({ sessions }) => {
        await cliMaintenance.reconcile(sessions)
        await conversations.reconcile(sessions, listedAt)
        await smallModels.recoverHelpers({
          stages: () => conversations.chatStageRefs(),
          items: (id, stageId) => conversations.stageChatItems(id, stageId)
        })
        terminals.reconcile(sessions)
        await discussions.reconcile()
        await squads.reconcile()
        await profiles.reconcile()
        await getSquadCalls()?.reconcile()
        getDelegationDelivery()?.tick()
        await conversations.tidyDelegates()
        await profiles.forgetCalls()
        void environment.check(true).catch((error: unknown) => console.error('[antumi-core] agent discovery failed', error))
        await schedules.tick()
        getSourceInvestigations()?.reconciled()
        getSourceFixes()?.start()
      })
      .catch((error) => console.error('[antumi-core] reconcile failed', error))
  })
}
