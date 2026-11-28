import { dashboardSince, summarizeDashboard } from '../dashboard-stats'
import { localSkillFolders } from '../local-skills'
import { inspectKnowledgeFolder, readObsidianVaults } from '../obsidian-vaults'
import { Rejection } from '../rejection'
import { holdToChannelTools, type RpcHandlers } from '../rpc-server'
import { searchSkills } from '../skills-search'
import { readableUsage } from '../usage-service'
import { OK, type RpcContext } from './context'

export function createSystemRpcHandlers(ctx: RpcContext): Pick<
  RpcHandlers,
  | 'support.starStatus'
  | 'support.star'
  | 'pets.list'
  | 'pets.install'
  | 'pets.cancel'
  | 'pets.remove'
  | 'pets.read'
  | 'system.hello'
  | 'system.awakeStatus'
  | 'system.setAwakeMode'
  | 'system.agentProxyStatus'
  | 'system.testAgentProxy'
  | 'system.chatSettings'
  | 'system.setChatSettings'
  | 'system.agentCliStatus'
  | 'system.upgradeAgentCli'
  | 'system.cancelAgentCliUpgrade'
  | 'system.environment'
  | 'system.installAgentCli'
  | 'knowledge.vaults'
  | 'knowledge.inspect'
  | 'skills.list'
  | 'skills.recommended'
  | 'skills.local'
  | 'skills.search'
  | 'skills.install'
  | 'skills.setActivation'
  | 'skills.readme'
  | 'skills.checkUpdate'
  | 'skills.update'
  | 'skills.rollback'
  | 'skills.remove'
  | 'mcpServers.list'
  | 'mcpServers.save'
  | 'mcpServers.setEnabled'
  | 'mcpServers.remove'
  | 'mcpServers.probe'
  | 'mcpServers.importable'
  | 'mcpServers.import'
  | 'sessionImports.list'
  | 'sessionImports.import'
  | 'sessionImports.sync'
  | 'modelProviders.previewCcSwitch'
  | 'modelProviders.importCcSwitch'
  | 'modelProviders.list'
  | 'modelProviders.save'
  | 'modelProviders.remove'
  | 'modelProviders.probe'
  | 'modelProviders.fetchModels'
  | 'accounts.list'
  | 'accounts.add'
  | 'accounts.setKey'
  | 'accounts.login'
  | 'accounts.rename'
  | 'accounts.remove'
  | 'accounts.activate'
  | 'accounts.setAutoSwitch'
  | 'debug.wire'
  | 'debug.watchWire'
  | 'debug.unwatchWire'
  | 'debug.wireUsage'
  | 'debug.clearWire'
  | 'usage.list'
  | 'usage.refresh'
  | 'usage.history'
  | 'usage.scan'
  | 'usage.forecasts'
  | 'usage.automation'
  | 'usage.configureAutomation'
  | 'usage.retryReset'
  | 'usage.useResetCredit'
  | 'agents.stats'
  | 'agents.conversationStats'
  | 'dashboard.stats'
  | 'schedules.list'
  | 'schedules.create'
  | 'schedules.update'
  | 'schedules.reorder'
  | 'schedules.cancel'
  | 'schedules.runNow'
  | 'schedules.clear'
  | 'routines.list'
  | 'routines.create'
  | 'routines.update'
  | 'routines.delete'
  | 'routines.runNow'
  | 'routines.runs'
  | 'routines.markSeen'
  | 'routines.markAllSeen'
> {
  const {
    conversations,
    usage,
    awake,
    runs,
    turns,
    chatSettings,
    environment,
    schedules,
    routines,
    wire,
    smallModels,
    analytics,
    automation,
    projectStar,
    agentProxy,
    cliInstaller,
    hello,
    mobileService,
    petLibrary,
    maintenance,
    skillsLibrary,
    mcpServerStore,
    accountStore,
    imports,
    ccSwitchImporter,
    modelProviderStore
  } = ctx

  return {
    'support.starStatus': () => projectStar?.check() ?? { state: 'unavailable' },
    'support.star': ({ identity }) => projectStar?.star(identity) ?? { ok: false, problem: 'unavailable' },
    'pets.list': ({ refresh }) => petLibrary().list(refresh),
    'pets.install': ({ id }) => petLibrary().install(id),
    'pets.cancel': ({ id }) => {
      petLibrary().cancel(id)
      return OK
    },
    'pets.remove': ({ id }) => petLibrary().remove(id),
    'pets.read': ({ id }) => petLibrary().read(id),
    'system.hello': ({ client }, connection) => {
      if (client?.kind === 'mobile') mobileService().authorize(connection, client.deviceId)
      if (client?.kind === 'channel-tools') {
        if (!conversations.get(client.conversationId).channel) throw new Rejection('channel-not-found', 'this conversation answers no channel')
        holdToChannelTools(connection, client.conversationId)
      }
      return hello()
    },
    'system.awakeStatus': () => awake.status(),
    'system.setAwakeMode': ({ mode }) => awake.setMode(mode),
    'system.agentProxyStatus': ({ refresh }) => {
      if (!agentProxy) throw new Rejection('agent-proxy-unavailable')
      return agentProxy.status(refresh)
    },
    'system.testAgentProxy': (params) => {
      if (!agentProxy) throw new Rejection('agent-proxy-unavailable')
      return agentProxy.test(params)
    },
    'system.chatSettings': () => chatSettings.current(),
    'system.setChatSettings': (patch) => chatSettings.update(patch),
    'knowledge.vaults': () => readObsidianVaults(),
    'knowledge.inspect': ({ path }) => inspectKnowledgeFolder(path),
    'skills.list': () => [...skillsLibrary().list()],
    'skills.recommended': () => [...skillsLibrary().recommended()],
    'skills.local': () => localSkillFolders(),
    'skills.search': ({ query }) => {
      skillsLibrary()
      return searchSkills(query)
    },
    'skills.install': ({ url }) => skillsLibrary().install(url),
    'skills.setActivation': ({ id, activation }) => skillsLibrary().setActivation(id, activation),
    'skills.readme': async ({ id }) => ({ text: await skillsLibrary().readme(id) }),
    'skills.checkUpdate': ({ id }) => skillsLibrary().checkUpdate(id),
    'skills.update': ({ id, commit, allowUnavailable }) => skillsLibrary().update(id, commit, allowUnavailable),
    'skills.rollback': ({ id }) => skillsLibrary().rollback(id),
    'skills.remove': async ({ id }) => {
      await skillsLibrary().remove(id)
      return OK
    },
    'mcpServers.list': () => [...mcpServerStore().list()],
    'mcpServers.save': (input) => mcpServerStore().save(input),
    'mcpServers.setEnabled': ({ name, enabled }) => mcpServerStore().setEnabled(name, enabled),
    'mcpServers.remove': async ({ name }) => {
      await mcpServerStore().remove(name)
      return OK
    },
    'mcpServers.probe': ({ name }) => mcpServerStore().probe(name),
    'mcpServers.importable': () => mcpServerStore().importable(),
    'mcpServers.import': ({ items, agents }) => mcpServerStore().import(items, agents),
    'sessionImports.list': async () => ({ sessions: await imports().list(), warnings: imports().diagnostics() }),
    'sessionImports.import': async ({ sessions }) => ({ conversations: await imports().import(sessions) }),
    'sessionImports.sync': () => imports().syncConversations(),
    'modelProviders.previewCcSwitch': ({ directory }) => ccSwitchImporter().preview(directory),
    'modelProviders.importCcSwitch': ({ token, ids }) => ccSwitchImporter().import(token, ids),
    'modelProviders.list': () => modelProviderStore().list(),
    'modelProviders.save': (input) => modelProviderStore().save(input),
    'modelProviders.remove': async ({ id }) => {
      await modelProviderStore().remove(id)
      return OK
    },
    'modelProviders.probe': ({ id }) => modelProviderStore().probe(id),
    'modelProviders.fetchModels': (query) => modelProviderStore().fetchModels(query),
    'accounts.list': () => accountStore().list(),
    'accounts.add': ({ agent, label, key }) => accountStore().add(agent, label, key),
    'accounts.setKey': ({ agent, id, key }) => accountStore().setKey(agent, id, key),
    'accounts.login': ({ agent, id }) => accountStore().login(agent, id),
    'accounts.rename': ({ agent, id, label }) => accountStore().rename(agent, id, label),
    'accounts.remove': async ({ agent, id }) => {
      await accountStore().remove(agent, id)
      return OK
    },
    'accounts.activate': async ({ agent, id }) => {
      const accounts = await accountStore().activate(agent, id)
      conversations.invalidateCli(agent)
      return accounts
    },
    'accounts.setAutoSwitch': ({ autoSwitch }) => accountStore().setAutoSwitch(autoSwitch),
    'debug.wire': ({ id, stageId, before }) => {
      const known = new Map(conversations.stages(id).map((stage) => [stage.id, stage]))
      const stages = wire
        .stages(id)
        .map((found) => {
          const stage = known.get(found.stageId)
          return {
            stageId: found.stageId,
            agent: stage?.agent ?? null,
            startedAt: stage?.startedAt ?? found.createdAt,
            endedAt: stage ? stage.endedAt : null,
            bytes: found.bytes,
            file: wire.file(id, found.stageId)
          }
        })
        .sort((a, b) => b.startedAt - a.startedAt)
      const shown = stages.find((stage) => stage.stageId === stageId) ?? stages[0]
      if (!shown) return { stages, stageId: null, entries: [], before: null }
      return { stages, stageId: shown.stageId, ...wire.page(id, shown.stageId, before) }
    },
    'debug.watchWire': ({ id }, connection) => {
      conversations.get(id)
      connection.wiring.add(id)
      return OK
    },
    'debug.unwatchWire': ({ id }, connection) => {
      connection.wiring.delete(id)
      return OK
    },
    'debug.wireUsage': () => wire.usage(),
    'debug.clearWire': () => wire.clear(),
    'system.agentCliStatus': ({ agent, refresh }) => maintenance().list(agent, refresh),
    'system.upgradeAgentCli': ({ agent }) => maintenance().upgrade(agent),
    'system.cancelAgentCliUpgrade': ({ agent }) => maintenance().cancel(agent),
    'system.environment': ({ refresh }) => environment.check(refresh ?? false),
    'system.installAgentCli': ({ agent }) => cliInstaller.install(agent),
    'usage.list': ({ windowKinds }, connection) => readableUsage(connection.usageKinds, windowKinds, usage.list()),
    'usage.refresh': async ({ windowKinds }, connection) => readableUsage(connection.usageKinds, windowKinds, await usage.requestRefresh()),
    'usage.history': (filter) => {
      if (!analytics) throw new Rejection('usage-unavailable')
      return analytics.history(filter)
    },
    'usage.scan': async () => {
      if (!analytics) throw new Rejection('usage-unavailable')
      await analytics.scan()
      return analytics.status()
    },
    'usage.forecasts': () => analytics?.forecasts(usage.list()) ?? [],
    'usage.automation': () => automation?.state() ?? { policies: [], recent: [] },
    'usage.configureAutomation': (policy) => {
      if (!automation) throw new Rejection('usage-unavailable')
      return automation.configure(policy)
    },
    'usage.retryReset': async ({ id }) => {
      if (!automation) throw new Rejection('usage-unavailable')
      return automation.retry(id)
    },
    'usage.useResetCredit': async ({ agent, account, requestId, creditId }) => ({
      outcome: automation ? await automation.manual(agent, account ?? 'default', requestId, creditId) : await usage.useResetCredit(agent, requestId, creditId, account)
    }),
    'agents.stats': () => runs.stats(),
    'agents.conversationStats': () => turns.stats(),
    'dashboard.stats': ({ includeSmallModels, ...params }) => {
      const options = { ...params, now: Date.now() }
      const since = dashboardSince(options)
      return summarizeDashboard(runs.endedSince(since), turns.endedSince(since), options, includeSmallModels ? smallModels?.statsSince(since) : undefined)
    },
    'schedules.list': () => schedules.list(),
    'schedules.create': ({ target, notBefore }) => schedules.create(target, notBefore),
    'schedules.update': ({ id, notBefore, text }) => schedules.update(id, { notBefore, text }),
    'schedules.reorder': ({ ids }) => {
      schedules.reorder(ids)
      return OK
    },
    'schedules.cancel': ({ id }) => schedules.cancel(id),
    'schedules.runNow': ({ id }) => schedules.runNow(id),
    'schedules.clear': () => {
      schedules.clear()
      return OK
    },
    'routines.list': () => routines.list(),
    'routines.create': (fields) => routines.create(fields),
    'routines.update': ({ id, ...patch }) => routines.update(id, patch),
    'routines.delete': ({ id }) => {
      routines.delete(id)
      return OK
    },
    'routines.runNow': ({ id }) => routines.runNow(id),
    'routines.runs': ({ routineId, before, limit }) => routines.runs(routineId, before ?? null, limit),
    'routines.markSeen': ({ runId }) => {
      routines.markSeen(runId)
      return OK
    },
    'routines.markAllSeen': ({ routineId }) => {
      routines.markAllSeen(routineId)
      return OK
    }
  }
}
