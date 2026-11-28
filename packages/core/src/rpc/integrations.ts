import { Rejection } from '../rejection'
import type { RpcHandlers } from '../rpc-server'
import { OK, type RpcContext } from './context'

export function createIntegrationsRpcHandlers(ctx: RpcContext): Pick<
  RpcHandlers,
  | 'browser.tabs'
  | 'browser.open'
  | 'browser.navigate'
  | 'browser.setViewport'
  | 'browser.snapshot'
  | 'browser.screenshot'
  | 'browser.click'
  | 'browser.type'
  | 'browser.press'
  | 'browser.hover'
  | 'browser.scroll'
  | 'browser.select'
  | 'browser.wait'
  | 'browser.console'
  | 'browser.upload'
  | 'browser.downloads'
  | 'browser.downloadAction'
  | 'browser.close'
  | 'browser.status'
  | 'browser.watch'
  | 'browser.unwatch'
  | 'browser.watchAll'
  | 'browser.unwatchAll'
  | 'browser.userNavigate'
  | 'browser.userViewport'
  | 'browser.newTab'
  | 'browser.closeTab'
  | 'browser.handBack'
  | 'browser.userScreenshot'
  | 'browser.shareTab'
  | 'browser.capture'
  | 'browser.cancelCapture'
  | 'browser.devtools'
  | 'browser.userConsole'
  | 'browser.sites'
  | 'browser.forgetSite'
  | 'bookmarks.list'
  | 'bookmarks.add'
  | 'bookmarks.delete'
  | 'bookmarks.import'
  | 'browserHistory.search'
  | 'browserHistory.delete'
  | 'browserHistory.clear'
  | 'ports.list'
  | 'ports.stop'
  | 'terminals.list'
  | 'terminals.open'
  | 'terminals.run'
  | 'terminals.read'
  | 'terminals.stop'
  | 'terminals.close'
  | 'terminalCommands.list'
  | 'terminalCommands.save'
  | 'terminalCommands.delete'
  | 'chatCommands.list'
  | 'chatCommands.save'
  | 'chatCommands.delete'
  | 'chatCommands.pin'
  | 'sessions.attach'
  | 'sessions.detach'
  | 'sessions.write'
  | 'sessions.resize'
  | 'mobile.status'
  | 'mobile.setEnabled'
  | 'mobile.setPort'
  | 'mobile.setPushUrl'
  | 'mobile.setExtraHosts'
  | 'mobile.setRelay'
  | 'mobile.removeRelay'
  | 'mobile.relaySetup'
  | 'mobile.setBridge'
  | 'mobile.removeBridge'
  | 'mobile.bridgeInstallScript'
  | 'mobile.beginPairing'
  | 'mobile.cancelPairing'
  | 'mobile.confirmPairing'
  | 'mobile.setAccess'
  | 'mobile.revoke'
> {
  const {
    conversations,
    sessions,
    terminals,
    browser,
    terminalCommands,
    chatCommands,
    ports,
    agentTerminals,
    bookmarkStore,
    siteStore,
    historyStore,
    mobileService
  } = ctx

  return {
    'mobile.status': () => mobileService().status(),
    'mobile.setEnabled': ({ enabled }) => mobileService().setEnabled(enabled),
    'mobile.setPort': ({ port }) => mobileService().setPort(port),
    'mobile.setPushUrl': ({ url }) => mobileService().setPushUrl(url),
    'mobile.setExtraHosts': ({ hosts }) => mobileService().setExtraHosts(hosts),
    'mobile.setRelay': ({ server, port, bandwidth }) => mobileService().setRelay(server, port, bandwidth ?? null),
    'mobile.removeRelay': () => mobileService().removeRelay(),
    'mobile.relaySetup': () => mobileService().relaySetup(),
    'mobile.setBridge': ({ address }) => mobileService().setBridge(address),
    'mobile.removeBridge': () => mobileService().removeBridge(),
    'mobile.bridgeInstallScript': () => mobileService().bridgeInstallScript(),
    'mobile.beginPairing': () => mobileService().beginPairing(),
    'mobile.cancelPairing': () => mobileService().cancelPairing(),
    'mobile.confirmPairing': ({ pairingId, access }) => mobileService().confirmPairing(pairingId, access),
    'mobile.setAccess': ({ deviceId, access }) => mobileService().setAccess(deviceId, access),
    'mobile.revoke': ({ deviceId }) => mobileService().revoke(deviceId),
    'browser.tabs': ({ conversationId }) => browser.tabsOf(conversationId),
    'browser.open': ({ conversationId, url, viewport }) => browser.open(conversationId, url, viewport),
    'browser.navigate': ({ conversationId, tabId, to, viewport }) => browser.navigate(conversationId, tabId, to, viewport),
    'browser.setViewport': ({ conversationId, tabId, viewport }) => browser.setViewport(conversationId, tabId, viewport),
    'browser.snapshot': ({ conversationId, tabId }) => browser.snapshot(conversationId, tabId),
    'browser.screenshot': ({ conversationId, tabId, ...options }) => browser.screenshot(conversationId, tabId, options),
    'browser.click': ({ conversationId, tabId, ...params }) => browser.click(conversationId, tabId, params),
    'browser.type': ({ conversationId, tabId, ...params }) => browser.type(conversationId, tabId, params),
    'browser.press': ({ conversationId, tabId, ...params }) => browser.press(conversationId, tabId, params),
    'browser.hover': ({ conversationId, tabId, ...params }) => browser.hover(conversationId, tabId, params),
    'browser.scroll': ({ conversationId, tabId, ...params }) => browser.scroll(conversationId, tabId, params),
    'browser.select': ({ conversationId, tabId, ...params }) => browser.select(conversationId, tabId, params),
    'browser.wait': ({ conversationId, tabId, ...params }) => browser.wait(conversationId, tabId, params),
    'browser.console': ({ conversationId, tabId, sinceNavigation, requestId }) => browser.console(conversationId, tabId, sinceNavigation ?? false, requestId),
    'browser.upload': ({ conversationId, tabId, ref, files }) => browser.upload(conversationId, tabId, ref, files),
    'browser.downloads': ({ conversationId, tabId }, connection) => browser.downloads(connection, conversationId, tabId),
    'browser.downloadAction': async ({ id, action }, connection) => {
      await browser.downloadAction(connection, id, action)
      return OK
    },
    'browser.close': async ({ conversationId, tabId }) => {
      await browser.close(conversationId, tabId)
      return OK
    },
    'browser.status': () => browser.status(),
    'browser.watch': ({ conversationId }, connection) => browser.watch(connection, conversationId),
    'browser.unwatch': ({ conversationId }, connection) => {
      browser.unwatch(connection, conversationId)
      return OK
    },
    'browser.watchAll': (_params, connection) => browser.watchAll(connection),
    'browser.unwatchAll': (_params, connection) => {
      browser.unwatchAll(connection)
      return OK
    },
    'browser.userNavigate': ({ tabId, to }, connection) => browser.userNavigate(connection, tabId, to),
    'browser.userViewport': ({ tabId, viewport }, connection) => browser.userViewport(connection, tabId, viewport),
    'browser.newTab': ({ conversationId, url }, connection) => browser.newTab(connection, conversationId ?? null, url),
    'browser.closeTab': async ({ tabId }, connection) => {
      await browser.closeTab(connection, tabId)
      return OK
    },
    'browser.handBack': ({ tabId }, connection) => {
      browser.handBack(connection, tabId)
      return OK
    },
    'browser.userScreenshot': ({ tabId }, connection) => browser.userScreenshot(connection, tabId),
    'browser.shareTab': ({ tabId, conversationId }, connection) => {
      if (conversationId) {
        const target = conversations.get(conversationId)
        if (target.archivedAt != null) throw new Rejection('conversation-archived', '请先恢复会话再共享标签页')
      }
      return browser.shareTab(connection, tabId, conversationId)
    },
    'browser.capture': ({ tabId, mode, accent }, connection) => browser.capture(connection, tabId, mode, accent),
    'browser.cancelCapture': async ({ tabId }, connection) => {
      await browser.cancelCapture(connection, tabId)
      return OK
    },
    'browser.devtools': async ({ tabId }, connection) => {
      await browser.devtools(connection, tabId)
      return OK
    },
    'browser.userConsole': ({ tabId, requestId }, connection) => browser.userConsole(connection, tabId, requestId),
    'ports.list': () => ports.list(),
    'ports.stop': async (ref) => {
      await ports.stop(ref)
      return OK
    },
    'terminals.list': () => terminals.list(),
    'terminals.open': ({ cwd, colorPrompt }) => terminals.open(cwd, colorPrompt),
    'terminals.run': ({ conversationId, command, cwd }) => {
      if (conversations.get(conversationId).workspaceReadOnly) throw new Rejection('read-only-workspace')
      return agentTerminals.run(conversationId, command, cwd)
    },
    'terminals.read': ({ conversationId, id, tail }) => terminals.read(conversationId, id, tail),
    'terminals.stop': async ({ conversationId, id, close }) => {
      await terminals.stop(conversationId, id, close)
      return { ...OK, closed: close ?? false }
    },
    'terminals.close': async ({ id }) => {
      await terminals.kill(id)
      return OK
    },
    'terminalCommands.list': () => terminalCommands.list(),
    'terminalCommands.save': (params) => terminalCommands.save(params),
    'terminalCommands.delete': ({ id }) => {
      terminalCommands.delete(id)
      return OK
    },
    'bookmarks.list': () => bookmarkStore().list(),
    'bookmarks.add': (params) => bookmarkStore().add(params),
    'bookmarks.delete': ({ id }) => {
      bookmarkStore().delete(id)
      return OK
    },
    'bookmarks.import': ({ bookmarks: imported }) => bookmarkStore().import(imported),
    'browser.sites': () => siteStore().list(),
    'browser.forgetSite': ({ host }) => {
      siteStore().forget(host)
      return OK
    },
    'browserHistory.search': ({ query, agents, limit, order }) => historyStore().search(query, agents, limit, order),
    'browserHistory.delete': ({ url, conversationId }) => {
      historyStore().delete(url, conversationId)
      return OK
    },
    'browserHistory.clear': () => {
      historyStore().clear()
      return OK
    },
    'chatCommands.list': () => chatCommands.list(),
    'chatCommands.save': (params) => chatCommands.save(params),
    'chatCommands.delete': ({ id }) => {
      chatCommands.delete(id)
      return OK
    },
    'chatCommands.pin': ({ id, pinned }) => chatCommands.pin(id, pinned),
    'sessions.attach': async ({ sessionId, fromOffset }, connection) => {
      connection.attached.add(sessionId)
      try {
        const { buffer, bufferStart, endOffset, exited, io } = await sessions.request('attach', { sessionId })
        if (io === 'pipe') throw new Rejection('chat-session', 'this session runs in chat mode')
        const start = Math.max(bufferStart, Math.min(fromOffset ?? bufferStart, endOffset))
        return { buffer: buffer.slice(start - bufferStart), bufferStart: start, endOffset, exited }
      } catch (error) {
        connection.attached.delete(sessionId)
        throw error
      }
    },
    'sessions.detach': ({ sessionId }, connection) => {
      connection.attached.delete(sessionId)
      return OK
    },
    'sessions.write': async ({ sessionId, data }) => {
      if (!terminals.owns(sessionId)) throw new Rejection('chat-session', 'this session runs in chat mode')
      await sessions.request('write', { sessionId, data })
      return OK
    },
    'sessions.resize': async ({ sessionId, cols, rows }) => {
      if (!terminals.owns(sessionId)) return OK
      await sessions.request('resize', { sessionId, cols, rows })
      return OK
    }
  }
}
