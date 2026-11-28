import { cleanCommitMessage, commitContext, commitMessagePrompt } from '../commit-message'
import { findFiles, searchFiles } from '../file-search'
import { describeProjects } from '../project-choices'
import { suggestForProject } from '../project-config-suggest'
import { parsePullRequestDraft, pullRequestPrompt } from '../pull-request-draft'
import { Rejection } from '../rejection'
import type { RpcHandlers } from '../rpc-server'
import { EMPTY_BASELINE } from '../small-model-store'
import { OK, type RpcContext } from './context'

export function createGitRpcHandlers(ctx: RpcContext): Pick<
  RpcHandlers,
  | 'git.openProject'
  | 'git.status'
  | 'git.favorite'
  | 'git.history'
  | 'git.detail'
  | 'git.containing'
  | 'git.diff'
  | 'git.compare'
  | 'git.execute'
  | 'git.outgoing'
  | 'git.commitMessage'
  | 'pullRequests.check'
  | 'pullRequests.baseBranches'
  | 'pullRequests.draft'
  | 'pullRequests.create'
  | 'pullRequests.list'
  | 'pullRequests.listAll'
  | 'pullRequests.refresh'
  | 'pullRequests.unlink'
  | 'pullRequests.watch'
  | 'pullRequests.merge'
  | 'pullRequests.agentCreate'
  | 'pullRequests.handoff'
  | 'projects.branches'
  | 'projects.recent'
  | 'projects.suggestions'
  | 'projects.describe'
  | 'projects.findFile'
  | 'projects.searchFiles'
  | 'projects.forget'
  | 'projects.config'
  | 'projects.writeConfig'
  | 'projects.suggestConfig'
  | 'projects.trustConfig'
  | 'repos.recent'
  | 'repos.forget'
  | 'worktrees.list'
  | 'worktrees.clean'
> {
  const {
    service,
    conversations,
    projects,
    worktrees,
    git,
    quick,
    requirePullRequests,
    requireAgentPullRequests,
    requireProjectConfigs,
    requireRecentForPhone,
    userSent
  } = ctx

  return {
    'pullRequests.check': ({ taskId, repoPath }) => requirePullRequests().check(taskId, repoPath),
    'pullRequests.baseBranches': ({ taskId, repoPath }) => requirePullRequests().baseBranches(taskId, repoPath),
    'pullRequests.draft': async ({ taskId, repoPath, base }) => {
      const task = service.get(taskId)
      if (!task.agent) throw new Rejection('missing-agent')
      const context = await requirePullRequests().draftContext(taskId, repoPath, base)
      const { conversationId } = task
      const answer = await quick.ask(
        task.agent,
        pullRequestPrompt(context),
        undefined,
        {
          kind: 'pullRequest',
          conversationId,
          baseline: () => (conversationId ? conversations.costBaseline(conversationId) : EMPTY_BASELINE)
        },
        conversationId ? conversations.quickProvider(conversationId) : undefined
      )
      return { ...parsePullRequestDraft(answer.text, context), model: answer.model }
    },
    'pullRequests.create': (fields) => requirePullRequests().create(fields),
    'pullRequests.list': ({ taskId }) => requirePullRequests().list(taskId),
    'pullRequests.listAll': () => requirePullRequests().listAll(),
    'pullRequests.refresh': ({ taskId, repoPath }) => requirePullRequests().refresh(taskId, repoPath, true),
    'pullRequests.unlink': ({ taskId, repoPath }) => {
      requirePullRequests().unlink(taskId, repoPath)
      return OK
    },
    'pullRequests.watch': ({ taskId, open }, connection) => {
      requirePullRequests().watch(taskId, open, connection)
      return OK
    },
    'pullRequests.merge': ({ taskId, repoPath, method, expectedHeadSha }) => requirePullRequests().merge(taskId, repoPath, method, expectedHeadSha),
    'pullRequests.agentCreate': ({ conversationId, ...fields }) => requireAgentPullRequests().run(conversationId, fields),
    'pullRequests.handoff': ({ taskId, repoPath, kind, ids }) => {
      const { conversationId } = service.get(taskId)
      const run = () => requirePullRequests().handoff(taskId, repoPath, kind, ids)
      return conversationId ? userSent(conversationId, run) : run()
    },
    'git.openProject': async ({ path }) => {
      const project = await git.openProject(path)
      projects.remember([project.project])
      return project
    },
    'git.status': (target) => git.status(target),
    'git.favorite': async ({ ref, favorite, ...target }) => {
      await git.favorite(target, ref, favorite)
      return OK
    },
    'git.history': ({ ref, offset, query, tips, ...target }) => git.history(target, ref, offset, query, tips),
    'git.detail': ({ sha, parent, ...target }) => git.detail(target, sha, parent),
    'git.containing': ({ sha, ...target }) => git.containing(target, sha),
    'git.diff': ({ base, sha, file, ...target }) => git.diff(target, base, sha, file),
    'git.compare': ({ ref, direct, ...target }) => git.compare(target, ref, direct),
    'git.execute': ({ action, ...target }) => git.execute(target, action),
    'git.outgoing': ({ remote, name, ...target }) => git.outgoing(target, remote, name),
    'git.commitMessage': async ({ model, ...target }) => {
      const { agent, dir } = git.writer(target)
      const context = await commitContext(dir)
      const conversationId = target.kind === 'conversation' ? target.id : target.kind === 'task' ? service.get(target.id).conversationId : null
      const answer = await quick.ask(
        agent,
        commitMessagePrompt(context),
        model,
        {
          kind: 'commitMessage',
          conversationId,
          baseline: () => (conversationId ? conversations.costBaseline(conversationId) : EMPTY_BASELINE)
        },
        conversationId ? conversations.quickProvider(conversationId) : undefined
      )
      return { message: cleanCommitMessage(answer.text), model: answer.model }
    },
    'projects.branches': ({ path }, connection) => {
      requireRecentForPhone(connection, [path])
      return conversations.projectBranchOptions(path)
    },
    'projects.recent': () => projects.recent(),
    'projects.suggestions': () => projects.suggestions(),
    'projects.describe': ({ paths }) => describeProjects(paths, (choice) => projects.rememberChoices([choice]), projects.suggestions().choices),
    'worktrees.list': () => worktrees.list(),
    'worktrees.clean': ({ paths }) => worktrees.clean(paths),
    'projects.findFile': ({ roots, path }) => findFiles(roots, path),
    'projects.searchFiles': ({ roots, query }) => searchFiles(roots, query),
    'projects.forget': ({ path }) => {
      projects.forget(path)
      return OK
    },
    'projects.config': ({ path }) => requireProjectConfigs().info(path),
    'projects.writeConfig': ({ path, config }) => requireProjectConfigs().write(path, config),
    'projects.suggestConfig': ({ path }) => suggestForProject(path),
    'projects.trustConfig': async ({ path, hash }) => {
      await requireProjectConfigs().trust(path, hash)
      return OK
    },
    'repos.recent': () => projects.recent(),
    'repos.forget': ({ path }) => {
      projects.forget(path)
      return OK
    }
  }
}
