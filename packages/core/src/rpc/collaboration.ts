import { Rejection } from '../rejection'
import type { RpcHandlers } from '../rpc-server'
import { OK, type RpcContext } from './context'

export function createCollaborationRpcHandlers(ctx: RpcContext): Pick<
  RpcHandlers,
  | 'agentProfiles.list'
  | 'agentProfiles.save'
  | 'agentProfiles.archive'
  | 'agentProfiles.available'
  | 'agentCalls.list'
  | 'agentCalls.targets'
  | 'agentCalls.dispatch'
  | 'agentCalls.cancel'
  | 'agentCalls.resumeCheck'
  | 'agentCalls.resume'
  | 'squadCalls.targets'
  | 'squadCalls.dispatch'
  | 'squadCalls.list'
  | 'squadCalls.cancel'
  | 'squads.list'
  | 'squads.create'
  | 'squads.update'
  | 'squads.archive'
  | 'squads.activeRuns'
  | 'squads.runs'
  | 'squads.start'
  | 'squads.control'
  | 'squads.retry'
  | 'squads.roster'
  | 'squads.dispatch'
  | 'squads.finish'
  | 'discussions.list'
  | 'discussions.get'
  | 'discussions.create'
  | 'discussions.suggestFormat'
  | 'discussions.posts'
  | 'discussions.post'
  | 'discussions.newTopic'
  | 'discussions.control'
  | 'discussions.rename'
  | 'discussions.addMember'
  | 'discussions.removeMember'
  | 'discussions.setProjects'
  | 'discussions.setPinned'
  | 'discussions.setArchived'
  | 'discussions.delete'
> {
  const { discussions, formatSuggestions, profileService, teamCalls, squadService } = ctx

  return {
    'agentProfiles.list': () => profileService().list(),
    'agentProfiles.save': ({ id, ...fields }) => profileService().save(fields, id),
    'agentProfiles.archive': ({ id, archived }) => profileService().archive(id, archived),
    'agentProfiles.available': ({ id }) => profileService().available(id),
    'agentCalls.list': ({ id, read }) => (read ? profileService().read(id) : profileService().calls(id)),
    'agentCalls.targets': ({ id }) => profileService().targets(id),
    'agentCalls.dispatch': ({ id, profileId, agent, model, effort, capability, instruction, ref, workspace }) => {
      const target = profileId && !agent ? profileId : agent && !profileId ? { agent, model, effort, capability } : null
      if (!target) throw new Rejection('invalid-params', '请指定 profileId 或 agent 之一')
      return profileService().dispatch(id, target, instruction, ref, workspace)
    },
    'agentCalls.cancel': ({ id, callId }) => profileService().cancel(id, callId),
    'agentCalls.resumeCheck': ({ id, callId }) => profileService().resumeCheck(id, callId),
    'agentCalls.resume': ({ id, callId, note }) => profileService().resume(id, callId, note),
    'squadCalls.targets': ({ id }) => teamCalls().targets(id),
    'squadCalls.dispatch': ({ id, squadId, instruction, ref, images }) => teamCalls().dispatch(id, squadId, instruction, ref, images),
    'squadCalls.list': ({ id, read }) => teamCalls().list(id, read),
    'squadCalls.cancel': ({ id, callId }) => teamCalls().cancel(id, callId),
    'squads.list': () => squadService().list(),
    'squads.create': (fields) => squadService().create(fields),
    'squads.update': ({ id, ...fields }) => squadService().update(id, fields),
    'squads.archive': ({ id, archived }) => squadService().archive(id, archived),
    'squads.activeRuns': () => squadService().activeRuns(),
    'squads.runs': ({ id }) => squadService().runs(id),
    'squads.start': ({ id, squadId, plan, planFirst, permissionMode, allowBypass }) =>
      squadService().start(id, allowBypass, { permissionMode }, squadId, plan, planFirst),
    'squads.control': ({ id, action }) => squadService().control(id, action),
    'squads.retry': ({ id, workId }) => squadService().retry(id, workId),
    'squads.roster': ({ id }) => squadService().roster(id),
    'squads.dispatch': ({ id, memberId, instruction, capability, retryOf }) => squadService().dispatch(id, memberId, instruction, capability, retryOf),
    'squads.finish': async ({ id, summary }) => {
      await squadService().finish(id, summary)
      return OK
    },
    'discussions.list': () => discussions.list(),
    'discussions.get': ({ id }) => discussions.get(id),
    'discussions.create': (fields) => discussions.create(fields),
    'discussions.suggestFormat': (ask) => formatSuggestions.suggest(ask),
    'discussions.posts': ({ id }) => discussions.posts(id),
    'discussions.post': ({ id, text, mentions }) => discussions.post(id, text, mentions),
    'discussions.newTopic': ({ id, text }) => discussions.newTopic(id, text),
    'discussions.control': ({ id, action }) => discussions.control(id, action),
    'discussions.rename': ({ id, title }) => discussions.rename(id, title),
    'discussions.addMember': ({ id, member }) => discussions.addMember(id, member),
    'discussions.removeMember': ({ id, memberId }) => discussions.removeMember(id, memberId),
    'discussions.setProjects': ({ id, projectPaths }) => discussions.setProjects(id, projectPaths),
    'discussions.setPinned': ({ id, pinned }) => discussions.setPinned(id, pinned),
    'discussions.setArchived': ({ id, archived }) => discussions.setArchived(id, archived),
    'discussions.delete': async ({ id }) => {
      await discussions.delete(id)
      return OK
    }
  }
}
