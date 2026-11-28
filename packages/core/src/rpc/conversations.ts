import { agentDescriptor } from '@antumi/protocol'
import { readCodexVisualization } from '../agents/codex/codex-visualizations'
import { SWEEP_GRACE_MS } from '../attachment-sweep'
import { fileScope } from '../conversation-files'
import { Rejection } from '../rejection'
import type { RpcHandlers } from '../rpc-server'
import { OK, type RpcContext } from './context'

export function createConversationRpcHandlers(ctx: RpcContext): Pick<
  RpcHandlers,
  | 'conversations.list'
  | 'conversations.get'
  | 'conversations.configuration'
  | 'conversations.helper'
  | 'conversations.create'
  | 'conversations.chatCatalog'
  | 'conversations.chatCatalogProblem'
  | 'conversations.translate'
  | 'conversations.setAdditionalProjects'
  | 'conversations.rename'
  | 'conversations.setPinned'
  | 'conversations.setArchived'
  | 'conversations.continue'
  | 'conversations.handoff'
  | 'conversations.fork'
  | 'conversations.setAccount'
  | 'conversations.setOption'
  | 'conversations.send'
  | 'conversations.cancelQueued'
  | 'conversations.sendQueued'
  | 'conversations.setUsageLimitAutoContinue'
  | 'conversations.retryUsageLimit'
  | 'conversations.retryTurn'
  | 'conversations.interrupt'
  | 'conversations.stopBackground'
  | 'conversations.respond'
  | 'conversations.watchChat'
  | 'conversations.unwatchChat'
  | 'conversations.chatItems'
  | 'conversations.releaseIdle'
  | 'conversations.stop'
  | 'conversations.delete'
  | 'conversations.messages'
  | 'conversations.stages'
  | 'conversations.branches'
  | 'conversations.branchOptions'
  | 'conversations.switchBranch'
  | 'conversations.createBranch'
  | 'conversations.commitPush'
  | 'conversations.commit'
  | 'conversations.push'
  | 'conversations.search'
  | 'conversations.changes'
  | 'conversations.diff'
  | 'todos.list'
  | 'todos.open'
  | 'todos.add'
  | 'todos.check'
  | 'todos.edit'
  | 'todos.remove'
  | 'attachments.begin'
  | 'attachments.append'
  | 'attachments.commit'
  | 'attachments.commitText'
  | 'attachments.stat'
  | 'attachments.read'
  | 'attachments.usage'
  | 'attachments.sweep'
  | 'files.resolve'
  | 'files.read'
  | 'files.list'
  | 'files.write'
  | 'visualizations.read'
> {
  const {
    conversations,
    sources,
    attachments,
    limits,
    chatSettings,
    squads,
    todos,
    sessionImports,
    accounts,
    profiles,
    git,
    files,
    translations,
    notChannel,
    requireRecentForPhone,
    profileService,
    todosOf,
    page,
    userActed,
    userSent
  } = ctx

  return {
    'conversations.list': ({ includeTasks, includeSquads, includeDelegates }) => conversations.list(includeTasks, includeSquads, includeDelegates),
    'conversations.get': ({ id }) => conversations.get(id),
    'conversations.configuration': ({ id }) => conversations.configuration(id),
    'conversations.helper': ({ id }) => conversations.helper(id),
    'conversations.create': ({ agent, projectPaths, worktree, branch, allowBypass, permissionMode, model, effort, deferStart, helperOf, modelProvider, profileId, account }, connection) => {
      if (connection.mobile && (helperOf || profileId)) throw new Rejection('mobile-project-not-recent', 'pick a recent project')
      requireRecentForPhone(connection, projectPaths)
      const profile = profileId ? profileService().get(profileId) : undefined
      if (profile && (profile.agent !== agent || helperOf)) throw new Rejection('invalid-params', '智能体配置与会话不匹配')
      return conversations.create(agent, projectPaths, allowBypass, {
        permissionMode: profile?.capability === 'readOnly' ? agentDescriptor(agent).readOnlyMode : permissionMode,
        model: model ?? profile?.model ?? undefined,
        effort: effort ?? profile?.effort ?? undefined,
        worktree,
        branch,
        deferStart,
        helperOf,
        modelProvider: profile?.modelProvider ?? modelProvider,
        profile,
        ...(account ? { account } : {})
      })
    },
    'conversations.chatCatalog': ({ agent, modelProvider, refresh }, connection) => conversations.chatCatalog(agent, modelProvider, !connection.mobile && refresh),
    'conversations.chatCatalogProblem': ({ agent }) => conversations.chatCatalogProblem(agent),
    'conversations.translate': ({ id, text, to, model }) =>
      translations.translate(conversations.get(id).agent, text, to, model, { kind: 'translation', conversationId: id, baseline: () => conversations.costBaseline(id) }, conversations.quickProvider(id)),
    'conversations.setAdditionalProjects': ({ id, projectPaths }) => conversations.setAdditionalProjects(id, projectPaths),
    'conversations.rename': ({ id, title }) => {
      notChannel(id)
      return conversations.rename(id, title)
    },
    'conversations.setPinned': ({ id, pinned }) => {
      notChannel(id)
      return conversations.setPinned(id, pinned)
    },
    'todos.list': ({ id }) => todosOf(id).list(id),
    'todos.open': () => {
      if (!todos) throw new Rejection('todos-unavailable')
      return todos.open()
    },
    'todos.add': ({ id, ...group }) => todosOf(id).add(id, group),
    'todos.check': ({ id, groupId, itemId, done }) => todosOf(id).check(id, groupId, itemId, done),
    'todos.edit': ({ id, groupId, itemId, text }) => todosOf(id).edit(id, groupId, itemId, text),
    'todos.remove': ({ id, groupId, itemId }) => todosOf(id).remove(id, groupId, itemId),
    'conversations.setArchived': ({ id, archived }) => {
      notChannel(id)
      return conversations.setArchived(id, archived)
    },
    'conversations.continue': ({ id, allowBypass }) => {
      notChannel(id)
      return userActed(id, () => {
        profiles?.guardUser(id, true)
        squads?.guardUser(id, true)
        return conversations.continue(id, allowBypass)
      })
    },
    'conversations.handoff': ({ id, agent, note, stopRunning, allowBypass, permissionMode, model, effort, references, images, modelProvider }) => {
      sources.automatic?.takeover(id)
      return conversations.handoff(id, agent, note, stopRunning, allowBypass, { permissionMode, model, effort, references, images, modelProvider })
    },
    'conversations.fork': ({ id, stageId, itemId }) => conversations.fork(id, stageId, itemId),
    'conversations.setAccount': ({ id, account }) => {
      notChannel(id)
      profiles?.guardUser(id, true)
      squads?.guardUser(id, true)
      return conversations.setAccount(id, account)
    },
    'conversations.setOption': async ({ id, option, value }) => {
      notChannel(id)
      profiles?.guardUser(id, true)
      squads?.guardUser(id, true)
      if (option === 'permissionMode') conversations.attend(id)
      await conversations.setOption(id, option, value)
      return OK
    },
    'conversations.send': ({ id, text, images, queue, steer, ref, references }) => {
      notChannel(id)
      return userSent(id, async () => {
        profiles?.guardUser(id, true)
        squads?.guardUser(id, true)
        await conversations.send(id, text, images, queue, steer, ref, references)
        return OK
      })
    },
    'conversations.cancelQueued': ({ id, ref }) => {
      notChannel(id)
      conversations.cancelQueued(id, ref)
      return OK
    },
    'conversations.sendQueued': ({ id, ref, now }) => {
      notChannel(id)
      return userSent(id, async () => {
        await conversations.sendQueued(id, ref, now)
        return OK
      })
    },
    'conversations.setUsageLimitAutoContinue': ({ id, stageId, itemId, autoContinue }) => {
      notChannel(id)
      if (autoContinue) sources.automatic?.takeover(id)
      limits.setAutoContinue(id, stageId, itemId, autoContinue)
      return OK
    },
    'conversations.retryUsageLimit': async ({ id, stageId, itemId }) => {
      notChannel(id)
      await limits.retry(id, stageId, itemId)
      sources.automatic?.answered(id)
      return OK
    },
    'conversations.retryTurn': async ({ id, stageId, itemId }) => {
      notChannel(id)
      await conversations.retryTurn(id, stageId, itemId)
      sources.automatic?.answered(id)
      return OK
    },
    'conversations.interrupt': async ({ id }) => {
      const child = conversations.get(id)
      if (child.agentCallId && child.parentConversationId) {
        await profiles?.cancel(child.parentConversationId, child.agentCallId)
        return OK
      }
      await profiles?.cancelForParent(id)
      const run = squads?.roster(id)
      if (run?.leaderConversationId === id && run.state === 'running') await squads?.control(run.id, 'stop')
      else await conversations.interrupt(id)
      return OK
    },
    'conversations.stopBackground': async ({ id, itemId }) => {
      notChannel(id)
      await conversations.stopBackground(id, itemId)
      return OK
    },
    'conversations.respond': async ({ id, requestId, ...answer }) => {
      notChannel(id)
      squads?.guardUser(id)
      conversations.userAnswers(id, requestId)
      await conversations.respond(id, requestId, answer)
      sources.automatic?.answered(id)
      return OK
    },
    'conversations.watchChat': async ({ id, limit }, connection) => {
      connection.watching.add(id)
      if (!connection.mobile && chatSettings.current().importedSessionSync === 'auto') await sessionImports?.syncConversations(id)
      return page(conversations.chatPage(id, undefined, limit))
    },
    'conversations.unwatchChat': ({ id }, connection) => {
      connection.watching.delete(id)
      return OK
    },
    'conversations.chatItems': ({ id, before, limit }) => page(conversations.chatPage(id, before, limit)),
    'conversations.releaseIdle': async () => ({ released: await conversations.releaseIdle(Infinity) }),
    'conversations.stop': async ({ id }) => {
      const stopped = await userActed(id, async () => {
        const child = conversations.get(id)
        if (child.agentCallId && child.parentConversationId) {
          await profiles?.cancel(child.parentConversationId, child.agentCallId)
          return conversations.get(id)
        }
        await profiles?.cancelForParent(id)
        const run = squads?.roster(id)
        if (run?.leaderConversationId === id && run.state === 'running') await squads?.control(run.id, 'stop')
        return conversations.stop(id)
      })
      sources.automatic?.takeover(id, 'user-stopped')
      return stopped
    },
    'conversations.delete': async ({ id }) => {
      profiles?.guardUser(id, true)
      await profiles?.cancelForParent(id)
      squads?.guardUser(id, true)
      await conversations.delete(id)
      return OK
    },
    'conversations.messages': ({ id }) => conversations.messages(id),
    'conversations.stages': ({ id }) => conversations.stages(id),
    'conversations.branches': ({ id }) => conversations.branches(id),
    'conversations.branchOptions': ({ id }) => conversations.branchOptions(id),
    'conversations.switchBranch': async ({ id, project, ref }) => {
      await git.execute({ kind: 'conversation', id, project }, { kind: 'switch', ref })
      return conversations.get(id)
    },
    'conversations.createBranch': async ({ id, project, name }) => {
      await git.execute({ kind: 'conversation', id, project }, { kind: 'create', name, ref: 'HEAD', checkout: true })
      return conversations.get(id)
    },
    'conversations.commitPush': async ({ id, project, message }) => {
      const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'commit', message, push: true })
      return { commit: result.commit ?? '', branch: result.branch ?? '', upstream: result.upstream ?? '' }
    },
    'conversations.commit': async ({ id, project, message }) => {
      const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'commit', message, push: false })
      return { commit: result.commit ?? '', branch: result.branch ?? '' }
    },
    'conversations.push': async ({ id, project }) => {
      const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'push' })
      return { branch: result.branch ?? '', upstream: result.upstream ?? '' }
    },
    'conversations.search': ({ query, includeTasks }) => conversations.search(query, includeTasks),
    'conversations.changes': ({ id }) => conversations.changes(id),
    'conversations.diff': ({ id, project, file }) => conversations.diff(id, project, file),
    'attachments.begin': ({ size }, connection) => ({ uploadId: attachments.uploads.begin(connection, size) }),
    'attachments.append': ({ uploadId, offset, data }, connection) => {
      attachments.uploads.append(connection, uploadId, offset, data)
      return OK
    },
    'attachments.commit': ({ uploadId }, connection) => attachments.uploads.commit(connection, uploadId),
    'attachments.commitText': async ({ uploadId, conversationId }, connection) => {
      conversations.get(conversationId)
      return { path: await attachments.uploads.commitText(connection, uploadId, conversationId) }
    },
    'attachments.stat': async ({ id }) => {
      const info = await attachments.store.info(id)
      if (!info) throw new Rejection('attachment-not-found', `no image ${id}`)
      return info
    },
    'attachments.read': async ({ id, offset, length }) => ({
      data: Buffer.from(await attachments.store.read(id, offset, length)).toString('base64')
    }),
    'attachments.usage': () => {
      if (!attachments.sweeper) throw new Rejection('unsupported', 'this core does not sweep attachments')
      return attachments.sweeper.usage(SWEEP_GRACE_MS)
    },
    'attachments.sweep': () => {
      if (!attachments.sweeper) throw new Rejection('unsupported', 'this core does not sweep attachments')
      return attachments.sweeper.sweep(SWEEP_GRACE_MS)
    },
    'files.resolve': ({ conversationId, roots, path }) => files.resolve(fileScope(conversationId, roots), path),
    'files.read': ({ conversationId, roots, path }) => files.read(fileScope(conversationId, roots), path),
    'files.list': ({ conversationId, roots, path }) => files.list(fileScope(conversationId, roots), path),
    'files.write': ({ conversationId, roots, path, text, expectedMtimeMs }) => files.write(fileScope(conversationId, roots), path, text, expectedMtimeMs),
    'visualizations.read': ({ conversationId, stageId, path }) => {
      const conversation = conversations.get(conversationId)
      const stage = conversations.stages(conversationId).find((each) => each.id === stageId)
      if (!stage || agentDescriptor(stage.agent).inlineVisualizations !== 'codex') throw new Rejection('visualization-unsupported')
      return readCodexVisualization(
        {
          roots: [...new Set([conversation.workspacePath, ...conversation.projectPaths, ...(conversation.referencePaths ?? [])])],
          threadId: stage.providerSessionId,
          startedAt: stage.startedAt,
          home: stage.account ? accounts?.home(stage.agent, stage.account) : undefined
        },
        path
      )
    }
  }
}
