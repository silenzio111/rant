import { SourceDeliveryInfo } from '@antumi/protocol'
import { Rejection } from '../rejection'
import { ownsChannelTools, type RpcHandlers } from '../rpc-server'
import { OK, type RpcContext } from './context'

export function createSourcesRpcHandlers(ctx: RpcContext): Pick<
  RpcHandlers,
  | 'plugins.recommended'
  | 'plugins.installRecommended'
  | 'plugins.list'
  | 'plugins.checkUpdates'
  | 'plugins.install'
  | 'plugins.githubPackages'
  | 'plugins.update'
  | 'plugins.setEnabled'
  | 'plugins.rollback'
  | 'plugins.uninstall'
  | 'plugins.pageFiles'
  | 'plugins.pageCall'
  | 'channels.list'
  | 'channels.save'
  | 'channels.remove'
  | 'channels.requests'
  | 'channels.readiness'
  | 'channels.toolCalls'
  | 'channelTools.call'
  | 'sources.list'
  | 'sources.saveAutoInvestigation'
  | 'sources.fix'
  | 'sources.autoInvestigations'
  | 'sources.retryAutoInvestigation'
  | 'sources.cancelAutoInvestigation'
  | 'sources.saveSettings'
  | 'sources.login'
  | 'sources.answer'
  | 'sources.cancelLogin'
  | 'sources.disconnect'
  | 'sources.updateSummaries'
  | 'sources.updates'
  | 'sources.refreshUpdates'
  | 'sources.setWatching'
  | 'sources.markUpdatesSeen'
  | 'sources.sendUpdates'
  | 'sources.inbox'
  | 'sources.refresh'
  | 'sources.issue'
  | 'sources.issueComments'
  | 'sources.import'
  | 'sources.investigate'
  | 'sources.retryInvestigation'
  | 'sources.dismiss'
  | 'sources.restore'
  | 'sources.resync'
  | 'sources.writeback'
  | 'sources.writebackTransitions'
  | 'sources.writebackTransition'
  | 'sources.writebackComment'
  | 'sources.writebackRetry'
  | 'sources.saveWriteback'
  | 'sources.writebackPlan'
  | 'sources.saveReport'
  | 'sources.createTask'
> {
  const { service, conversations, sources, sourceUpdates, profiles, squads, pluginService, channelService, writer, userSent } = ctx

  return {
    'plugins.recommended': () => pluginService().recommended(),
    'plugins.installRecommended': ({ id }) => pluginService().installRecommended(id),
    'plugins.list': () => pluginService().list(),
    'plugins.checkUpdates': ({ refresh }) => pluginService().checkUpdates(refresh),
    'plugins.install': ({ source }) => pluginService().install(source),
    'plugins.githubPackages': ({ repository }) => pluginService().githubPackages(repository),
    'plugins.update': ({ id }) => pluginService().update(id),
    'plugins.setEnabled': ({ id, enabled }) => pluginService().setEnabled(id, enabled),
    'plugins.rollback': ({ id, version }) => pluginService().rollback(id, version),
    'plugins.uninstall': async ({ id }) => {
      await pluginService().uninstall(id)
      return OK
    },
    'plugins.pageFiles': ({ id, page }) => pluginService().pageFiles(id, page),
    'plugins.pageCall': ({ id, page, method, params }, connection) =>
      pluginService().pageCall(id, page, method, params, (tabId) => connection.notify('browser.showTab', { tabId })),
    'channels.list': ({ profileId }) => channelService().list(profileId),
    'channels.save': (input) => channelService().save(input),
    'channels.remove': ({ id }) => channelService().remove(id),
    'channels.requests': ({ channelId, before, limit }) => channelService().requests(channelId, before ?? null, limit),
    'channels.readiness': () => channelService().readiness(),
    'channels.toolCalls': ({ requestId }) => channelService().toolCalls(requestId),
    'channelTools.call': ({ conversationId, tool, arguments: args }, connection) => {
      if (!ownsChannelTools(connection, conversationId)) throw new Rejection('channel-tools-only', "only a channel conversation's own tools may call this")
      return channelService().callTool(conversationId, tool, args)
    },
    'sources.list': () => sources.list(),
    'sources.saveAutoInvestigation': ({ provider, instance, config }) => sources.saveAutoInvestigation(provider, instance, config),
    'sources.fix': ({ id }) => sources.automatic?.pending(id)?.fix ?? null,
    'sources.autoInvestigations': ({ provider, instance, cursor, limit }) => {
      if (!sources.automatic) throw new Rejection('source-investigate-unavailable')
      return sources.automatic.list(provider, instance, cursor, limit)
    },
    'sources.retryAutoInvestigation': ({ id }) => {
      if (!sources.automatic) throw new Rejection('source-investigate-unavailable')
      return sources.automatic.retry(id)
    },
    'sources.cancelAutoInvestigation': ({ id }) => {
      if (!sources.automatic) throw new Rejection('source-investigate-unavailable')
      return sources.automatic.cancel(id)
    },
    'sources.saveSettings': (params) => sources.saveSettings(params),
    'sources.login': ({ provider, instance, flowId }, connection) => ({
      flowId: sources.login(connection, provider, instance, flowId)
    }),
    'sources.answer': ({ flowId, promptId, value }, connection) => {
      sources.answer(connection, flowId, promptId, value)
      return OK
    },
    'sources.cancelLogin': ({ flowId }, connection) => {
      sources.cancelLogin(connection, flowId)
      return OK
    },
    'sources.disconnect': async ({ provider, instance }) => {
      await sources.disconnect(provider, instance)
      return OK
    },
    'sources.updateSummaries': () => sourceUpdates?.summaries() ?? [],
    'sources.updates': ({ target, before }) => {
      if (!sourceUpdates) throw new Rejection('source-comments-unavailable')
      return sourceUpdates.page(target, before)
    },
    'sources.refreshUpdates': ({ target }) => {
      if (!sourceUpdates) throw new Rejection('source-comments-unavailable')
      return sourceUpdates.refresh(target)
    },
    'sources.setWatching': ({ target, watching }) => {
      if (!sourceUpdates) throw new Rejection('source-comments-unavailable')
      return sourceUpdates.watching(target, watching)
    },
    'sources.markUpdatesSeen': ({ target, through }) => {
      if (!sourceUpdates) throw new Rejection('source-comments-unavailable')
      return sourceUpdates.seen(target, through)
    },
    'sources.sendUpdates': ({ target, requestId, through }) => {
      if (!sourceUpdates) throw new Rejection('source-comments-unavailable')
      const id = target.kind === 'task' ? service.get(target.id).conversationId : target.id
      if (!id) throw new Rejection('no-chat')
      return userSent(id, () => {
        profiles?.guardUser(id, true)
        squads?.guardUser(id, true)
        return sourceUpdates.send(target, requestId, through).then((delivery) => SourceDeliveryInfo.parse(delivery))
      })
    },
    'sources.inbox': () => sources.inboxes(),
    'sources.refresh': ({ provider, instance }) => sources.refresh(provider, instance),
    'sources.issue': ({ provider, instance, key, images }) => sources.issue(provider, instance, key, images),
    'sources.issueComments': ({ provider, instance, key, options }) => sources.issueComments(provider, instance, key, options),
    'sources.import': ({ provider, instance, key, agent }) => sources.import(provider, instance, key, agent ?? null),
    'sources.investigate': ({ provider, instance, key, ...options }) => sources.investigate(provider, instance, key, options),
    'sources.retryInvestigation': ({ id }) => sources.retryInvestigation(id),
    'sources.dismiss': ({ provider, instance, key }) => sources.dismiss(provider, instance, key),
    'sources.restore': ({ provider, instance, key }) => sources.restore(provider, instance, key),
    'sources.resync': ({ taskId }) => sources.resync(taskId),
    'sources.writeback': ({ target }) => writer().view(target),
    'sources.writebackTransitions': ({ target }) => writer().transitions(target),
    'sources.writebackTransition': ({ target, id }) => writer().transition(target, id),
    'sources.writebackComment': ({ target, markdown }) => writer().comment(target, markdown),
    'sources.writebackRetry': ({ id }) => writer().retry(id),
    'sources.saveWriteback': ({ provider, instance, config, lanes, options }) => sources.saveWriteback(provider, instance, config, lanes, options),
    'sources.writebackPlan': ({ target, trigger }) => writer().plan(target, trigger),
    'sources.saveReport': ({ conversationId, text, ...result }) => {
      const conversation = conversations.get(conversationId)
      return writer().saveReport(conversation.taskId ? { kind: 'task', id: conversation.taskId } : { kind: 'conversation', id: conversation.id }, text, result)
    },
    'sources.createTask': ({ id, task }) => {
      if (!sources.automatic) throw new Rejection('invalid-configuration', '自动排查尚未就绪')
      return sources.automatic.createTask(id, task)
    }
  }
}
