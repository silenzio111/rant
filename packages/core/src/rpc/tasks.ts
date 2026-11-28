import { Rejection } from '../rejection'
import type { RpcHandlers } from '../rpc-server'
import { OK, type RpcContext } from './context'

export function createTaskRpcHandlers(ctx: RpcContext): Pick<
  RpcHandlers,
  | 'tasks.list'
  | 'tasks.get'
  | 'tasks.create'
  | 'tasks.update'
  | 'tasks.startOptions'
  | 'tasks.move'
  | 'tasks.redo'
  | 'tasks.cancel'
  | 'tasks.reopen'
  | 'tasks.start'
  | 'tasks.resumeChat'
  | 'tasks.submit'
  | 'tasks.handoff'
  | 'tasks.savePlan'
  | 'tasks.delete'
  | 'tasks.addImages'
  | 'tasks.updateImage'
  | 'tasks.removeImage'
  | 'tasks.branches'
  | 'tasks.changes'
  | 'tasks.diff'
> {
  const { service, squads, requireRecentForPhone, userTask, userActed } = ctx

  return {
    'tasks.list': ({ status }) => service.list(status),
    'tasks.get': ({ id }) => service.get(id),
    'tasks.create': (params, connection) => {
      if (connection.mobile && params.squadId) throw new Rejection('mobile-not-allowed', 'squads are set up on the computer')
      requireRecentForPhone(connection, params.repos ?? [])
      return service.createTask(params)
    },
    'tasks.update': (params) => userTask(params.id, () => service.update(params)),
    'tasks.startOptions': ({ id }) => service.startOptions(id),
    'tasks.move': async ({ id, status }) => {
      if (service.isLaunching(id)) throw new Rejection('run-in-progress')
      if (service.get(id).squadId && status === 'done') await squads?.cancel(id)
      return userTask(id, () => service.move(id, status))
    },
    'tasks.redo': ({ id, reason }) => userTask(id, () => service.redo(id, reason)),
    'tasks.cancel': ({ id, reason }) => userTask(id, () => service.cancel(id, reason)),
    'tasks.reopen': ({ id }) => userTask(id, () => service.reopen(id)),
    'tasks.start': ({ id, allowBypass, ...options }) => userTask(id, () => service.start(id, allowBypass, undefined, options)),
    'tasks.resumeChat': ({ id, allowBypass }) => {
      const { conversationId } = service.get(id)
      return conversationId ? userActed(conversationId, () => service.resumeChat(id, allowBypass)) : service.resumeChat(id, allowBypass)
    },
    'tasks.submit': ({ id }) => userTask(id, () => service.submitChecked(id)),
    'tasks.handoff': ({ id, agent, note, allowBypass, permissionMode, model, effort, references, images, modelProvider }) =>
      service.handoff(id, agent, note, allowBypass, { permissionMode, model, effort, references, images, modelProvider }),
    'tasks.savePlan': ({ id, stageId, requestId }) => service.savePlan(id, stageId, requestId),
    'tasks.delete': async ({ id }) => {
      await service.delete(id)
      return OK
    },
    'tasks.addImages': ({ id, images }) => service.addImages(id, images),
    'tasks.updateImage': ({ id, attachmentId, name }) => service.updateImage(id, attachmentId, name),
    'tasks.removeImage': ({ id, attachmentId }) => service.removeImage(id, attachmentId),
    'tasks.branches': ({ id }) => service.branches(id),
    'tasks.changes': ({ id }) => service.changes(id),
    'tasks.diff': ({ id, repo, file }) => service.diff(id, repo, file)
  }
}
