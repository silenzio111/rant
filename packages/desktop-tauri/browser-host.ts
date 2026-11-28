import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, rm } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { BROWSER_HOST_DECISION_WAIT_MS, BrowserConsole, BrowserDownload, BrowserPageContext, MAX_BROWSER_UPLOAD_BYTES, browserHostOf, isLocalHost, normalizeBrowserUrl, type BrowserNavigateTo } from '../protocol/src'
import { BROWSER_HOST_PROTOCOL_VERSION, BrowserHostEndpoint, writePrivateJson, type BrowserHostParsedParams, type HostTab } from '../protocol/src/node'
import { captureBrowserPage } from '../desktop/src/main/browser/browser-capture-page.js'
import { HostError } from '../desktop/src/main/browser/host-error'
import { startHostServer, type HostServer } from '../desktop/src/main/browser/host-server'
import { useSystemProxy } from '../core/src/system-proxy'

type NativeRequest = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }
type Outcome = 'done' | 'denied' | 'awaiting-host'
type Navigation = { finish(outcome: Outcome): void; fail(error: Error): void }
type Tab = { details: HostTab; navigation?: Navigation; captureKey?: string; lastInput?: number; lastPopup?: number; pluginKey?: string }
type PluginSession = BrowserHostParsedParams<'plugin.session'>
const pluginRequestHeaders = new Set(['accept', 'content-type', 'x-csrf-token', 'x-requested-with', 'x-shared-session-key', 'discourse-present', 'dont-chunk'])
const pluginResponseHeaders = new Set(['content-type', 'location', 'retry-after', 'cf-mitigated', 'cf-ray', 'discourse-rate-limit-error-code'])
const runFile = promisify(execFile)

async function start(home: string): Promise<void> {
  const file = process.env.RANT_BROWSER_HOST_FILE ?? join(home, 'browser', 'host.json')
  const remote = process.env.RANT_BROWSER_SERVER
  const prior = await readFile(file, 'utf8').then((text) => BrowserHostEndpoint.parse(JSON.parse(text)), () => null).catch(() => null)
  if (prior && prior.pid > 0) {
    try {
      process.kill(prior.pid, 0)
      throw new Error('此数据目录已有浏览器宿主')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error
    }
  }

  const input = createInterface({ input: process.stdin })
  const profileHome = remote ? `${home}\0ssh\0${remote}` : home
  const profile = [...createHash('sha256').update('Rant browser\0').update(profileHome).digest().subarray(0, 16)]
  const pluginProfile = (key: string) => [...createHash('sha256').update('Rant plugin browser\0').update(profileHome).update('\0').update(key).digest().subarray(0, 16)]
  const pluginRequests = new Map<string, Set<AbortController>>()
  const pluginWrites = new Map<string, Promise<void>>()
  const clearingPlugins = new Set<string>()
  let proxyReady: Promise<void> | undefined
  const tabs = new Map<string, Tab>()
  const downloads = new Map<string, BrowserDownload>()
  const downloadedFiles = new Map<string, string>()
  const requests = new Map<number, NativeRequest>()
  const checks = new Map<string, { tab: Tab; resolve(outcome: Outcome): void }>()
  let server: HostServer | undefined
  let nextId = 0
  let closed = false
  const list = () => [...tabs.values()].map(({ details }) => ({ ...details }))
  const changed = () => server?.emit({ event: 'tabs', tabs: list() })
  const listDownloads = () => [...downloads.values()].reverse()
  const downloadsChanged = () => server?.emit({ event: 'downloads', downloads: listDownloads() })
  const get = (tabId: string) => {
    const tab = tabs.get(tabId)
    if (!tab) throw new HostError('browser-tab-not-found', '标签页不存在')
    return tab
  }
  const touch = (tab: Tab) => {
    for (const each of tabs.values()) {
      if (each.details.conversationId === tab.details.conversationId) each.details.active = each === tab
    }
    changed()
  }
  const send = (message: unknown) => {
    if (!closed) process.stdout.write(`${JSON.stringify(message)}\n`)
  }
  const nativeRequest = (method: string, params: object, timeout = 35_000) => new Promise<unknown>((resolve, reject) => {
    if (closed) { reject(new Error('浏览器已关闭')); return }
    const id = ++nextId
    const timer = setTimeout(() => {
      requests.delete(id)
      reject(new HostError('browser-timeout', 'WebView 没有响应'))
    }, timeout)
    requests.set(id, { resolve, reject, timer })
    send({ id, method, ...params })
  })
  const native = (method: string, tab: Tab, params: object = {}, timeout?: number) => nativeRequest(method, { tabId: tab.details.id, ...params }, timeout)
  const progressRecord = BrowserDownload.pick({ id: true, receivedBytes: true, totalBytes: true }).array()
  let pollingDownloads = false
  const downloadTimer = setInterval(() => {
    if (pollingDownloads || ![...downloads.values()].some((record) => record.state === 'progressing')) return
    pollingDownloads = true
    void nativeRequest('download-progress', {}).then((response) => {
      const parsed = progressRecord.safeParse(response)
      if (!parsed.success) return
      let updated = false
      for (const { id, receivedBytes, totalBytes } of parsed.data) {
        const record = downloads.get(id)
        if (record?.state !== 'progressing') continue
        const received = Math.max(record.receivedBytes, receivedBytes)
        const total = Math.max(totalBytes, record.totalBytes)
        if (received === record.receivedBytes && total === record.totalBytes) continue
        Object.assign(record, { receivedBytes: received, totalBytes: total })
        updated = true
      }
      if (updated) downloadsChanged()
    }).catch(() => {}).finally(() => { pollingDownloads = false })
  }, 400)
  const snapshot = async (tab: Tab, method = 'snapshot', params: object = {}) => {
    if (method !== 'snapshot') await native(method, tab, params)
    const value = await native('snapshot', tab)
    if (typeof value !== 'string') throw new Error('无效的 WebView 快照')
    return { tab: { ...tab.details }, snapshot: value }
  }

  function check(tab: Tab, checkId: string, url: string): void {
    const host = browserHostOf(url)
    const { id, conversationId } = tab.details
    if (!host || isLocalHost(host) || conversationId === null) {
      send({ method: 'decision', tabId: id, checkId, allow: true })
      return
    }
    const resolve = (outcome: Outcome) => {
      clearTimeout(timer)
      checks.delete(checkId)
      const final = tab.details.conversationId === conversationId ? outcome : 'denied'
      send({ method: 'decision', tabId: id, checkId, allow: final === 'done' })
      if (final !== 'done') {
        tab.details.loading = false
        changed()
        tab.navigation?.finish(final)
      }
    }
    const timer = setTimeout(() => resolve('awaiting-host'), BROWSER_HOST_DECISION_WAIT_MS)
    checks.set(checkId, { tab, resolve })
    server?.emit({ event: 'hostCheck', checkId, tabId: id, conversationId, host, url })
  }

  const receive = (message: unknown) => {
    if (!message || typeof message !== 'object') return
    if ('method' in message && message.method === 'stop') { stop(); return }
    if ('id' in message && typeof message.id === 'number') {
      const request = requests.get(message.id)
      if (!request) return
      requests.delete(message.id)
      clearTimeout(request.timer)
      if ('error' in message && typeof message.error === 'string') request.reject(new HostError('browser-failed', message.error))
      else request.resolve('result' in message ? message.result : undefined)
      return
    }
    if (!('tabId' in message) || typeof message.tabId !== 'string' || !('event' in message)) return
    const tab = tabs.get(message.tabId)
    if ('downloadId' in message && typeof message.downloadId === 'string' && 'details' in message && message.details && typeof message.details === 'object') {
      if (message.event === 'download-started' && tab) {
        const parsed = BrowserDownload.safeParse({
          ...message.details, id: message.downloadId, tabId: tab.details.id, conversationId: tab.details.conversationId,
          path: '', receivedBytes: 0, state: 'progressing', startedAt: Date.now(), finishedAt: null, paused: false
        })
        if (parsed.success) {
          downloads.set(parsed.data.id, parsed.data)
          downloadsChanged()
        }
      } else if (message.event === 'download-finished') {
        const record = downloads.get(message.downloadId)
        const { details } = message
        if (!record || record.finishedAt !== null || downloadedFiles.has(record.id) || !('state' in details) || !['cancelled', 'completed', 'interrupted'].includes(String(details.state))) return
        const path = 'path' in details && typeof details.path === 'string' ? details.path : ''
        const parsed = BrowserDownload.safeParse({
          ...record, ...details, path, filename: path ? basename(path) : record.filename,
          receivedBytes: Math.max(record.receivedBytes, 'receivedBytes' in details && typeof details.receivedBytes === 'number' ? details.receivedBytes : 0),
          finishedAt: Date.now()
        })
        if (!parsed.success) return
        const finish = (download: BrowserDownload) => {
          downloads.set(record.id, download)
          const ended = listDownloads().filter((item) => item.finishedAt !== null)
          for (const stale of ended.slice(100)) {
            downloads.delete(stale.id)
            downloadedFiles.delete(stale.id)
          }
          downloadsChanged()
        }
        const download = parsed.data
        if (download.state === 'completed' && remote && path) {
          downloadedFiles.set(record.id, path)
          void nativeRequest('download-mirror', { path }, 135_000).then((answer) => {
            const path = answer && typeof answer === 'object' && 'kind' in answer && answer.kind === 'ok' &&
              'path' in answer && typeof answer.path === 'string' ? answer.path : ''
            finish({ ...download, path, state: path ? 'completed' : 'interrupted' })
          }, () => finish({ ...download, path: '', state: 'interrupted' }))
        } else {
          finish(download)
        }
      }
      return
    }
    if (!tab) return
    switch (message.event) {
      case 'check':
        if ('checkId' in message && typeof message.checkId === 'string' && 'url' in message && typeof message.url === 'string') check(tab, message.checkId, message.url)
        return
      case 'input':
        tab.lastInput = Date.now()
        server?.emit({ event: 'userInput', tabId: tab.details.id })
        return
      case 'popup': {
        if (!('url' in message) || typeof message.url !== 'string') return
        const now = Date.now()
        if (now - (tab.lastPopup ?? 0) < 500 || tabs.size >= 128) return
        tab.lastPopup = now
        const userOpened = now - (tab.lastInput ?? 0) < 2_000
        const url = message.url
        if (tab.pluginKey && !url.startsWith('https://')) return
        void createTab(tab.details.conversationId, null, tab.details.userOwned, tab.pluginKey).then(async (opened) => {
          if (userOpened) {
            server?.emit({ event: 'userInput', tabId: opened.details.id })
            void native('show-popup', opened).catch(() => {})
          }
          await navigate(opened, { url })
        }).catch(() => {})
        return
      }
      case 'loading':
        tab.details.loading = true
        changed()
        return
      case 'failed':
        tab.details.loading = false
        changed()
        if ('error' in message && typeof message.error === 'string') tab.navigation?.fail(new HostError('browser-navigation-failed', message.error))
        return
      case 'download-navigation':
        tab.details.loading = false
        changed()
        tab.navigation?.finish('done')
        return
      case 'page':
        if ('url' in message && typeof message.url === 'string') tab.details.url = message.url.slice(0, 4096)
        if ('title' in message && typeof message.title === 'string') tab.details.title = message.title.slice(0, 500)
        tab.details.loading = false
        changed()
        tab.navigation?.finish('done')
        return
      case 'title':
        if ('title' in message && typeof message.title === 'string') tab.details.title = message.title.slice(0, 500)
        changed()
    }
  }
  input.on('line', (line) => {
    try { receive(JSON.parse(line)) }
    catch (error) { console.error('[rant-browser] invalid WebView frame', error) }
  })

  const navigate = async (tab: Tab, to: BrowserNavigateTo) => {
    if (tab.navigation) throw new HostError('browser-busy', '此标签页正在打开页面')
    touch(tab)
    if (tab.captureKey) {
      await cancelCapture(tab)
      if (tab.navigation) throw new HostError('browser-busy', '此标签页正在打开页面')
    }
    const outcome = await new Promise<Outcome>((resolve, reject) => {
      const clear = () => { clearTimeout(timer); delete tab.navigation }
      const finish = (result: Outcome) => { clear(); resolve(result) }
      const fail = (error: Error) => { clear(); reject(error) }
      const timer = setTimeout(() => fail(new HostError('browser-timeout', '页面加载超时')), 35_000)
      tab.navigation = { finish, fail }
      const target = 'url' in to ? { url: to.url.startsWith('antumi-preview://') ? to.url : normalizeBrowserUrl(to.url) } : to
      if ('url' in target && tab.pluginKey && !target.url.startsWith('https://')) {
        fail(new HostError('plugin-site-denied', '插件登录标签页仅支持 HTTPS'))
        return
      }
      void native('navigate', tab, target).then((result) => {
        if (result === false && tab.navigation?.finish === finish) finish('done')
      }, (error: Error) => { if (tab.navigation?.fail === fail) fail(error) })
    })
    return outcome === 'done'
      ? { ...await snapshot(tab), outcome }
      : { tab: { ...tab.details }, outcome, snapshot: null }
  }

  const close = async (tab: Tab) => {
    tab.navigation?.fail(new HostError('browser-tab-not-found', '标签页已关闭'))
    tabs.delete(tab.details.id)
    for (const pending of checks.values()) if (pending.tab === tab) pending.resolve('denied')
    const remaining = [...tabs.values()].filter((each) => each.details.conversationId === tab.details.conversationId)
    const previous = remaining.at(-1)
    if (tab.details.active && previous) touch(previous)
    else changed()
    await native('close', tab)
  }
  const viewport = async (tab: Tab, value: HostTab['viewport']) => {
    await native('viewport', tab, { viewport: value })
    tab.details.viewport = value
    changed()
  }
  const screenshot = async (tab: Tab, clip?: unknown) => {
    const jpeg = await native('screenshot', tab, { clip })
    if (typeof jpeg !== 'string') throw new Error('无效的 WebView 截图')
    return { tab: { ...tab.details }, jpeg }
  }
  const cancelCapture = async (tab: Tab) => {
    if (tab.captureKey) await native('capture-cancel', tab, { key: tab.captureKey }).catch(() => {})
  }
  const createTab = async (conversationId: string | null, viewport: HostTab['viewport'], userOwned = conversationId === null, pluginKey?: string): Promise<Tab> => {
    const details: HostTab = { id: randomUUID(), conversationId, userOwned, url: 'about:blank', title: '', loading: false, active: true, viewport, createdAt: Date.now() }
    const tab: Tab = { details, ...(pluginKey ? { pluginKey } : {}) }
    tabs.set(details.id, tab)
    try { await native('create', tab, { viewport, profile: pluginKey ? pluginProfile(pluginKey) : profile, plugin: !!pluginKey }) }
    catch (error) { tabs.delete(details.id); throw error }
    touch(tab)
    return tab
  }

  const pluginSession = async ({ key, site, request }: PluginSession) => {
    if (request.site !== site.id) throw new HostError('plugin-site-denied', '插件请求与声明的站点不符')
    if (await nativeRequest('plugin-supported', {}) !== true) {
      if (request.action === 'status' || request.action === 'disconnect') return { connected: false }
      throw new HostError('browser-unsupported', '当前桌面环境不支持插件网页登录')
    }
    if (clearingPlugins.has(key)) throw new HostError('browser-busy', '正在清除插件登录')
    const store = { profile: pluginProfile(key) }
    const writeCookies = (method: 'plugin-set-cookies' | 'plugin-clear', params = {}) => {
      const operation = (pluginWrites.get(key) ?? Promise.resolve()).then(() => nativeRequest(method, { ...store, ...params }))
      const finished = operation.then(() => {}, () => {})
      pluginWrites.set(key, finished)
      void finished.then(() => {
        if (pluginWrites.get(key) === finished) pluginWrites.delete(key)
      })
      return operation
    }
    if (request.action === 'disconnect') {
      clearingPlugins.add(key)
      try {
        for (const controller of pluginRequests.get(key) ?? []) controller.abort()
        await Promise.all([...tabs.values()].filter((tab) => tab.pluginKey === key).map(close))
        await writeCookies('plugin-clear')
      } finally { clearingPlugins.delete(key) }
      return { connected: false }
    }
    if (request.action === 'open') {
      const existing = [...tabs.values()].find((tab) => tab.pluginKey === key)
      const tab = existing ?? await createTab(null, null, true, key)
      const url = new URL(site.loginPath, site.origin)
      if (url.origin !== site.origin) throw new HostError('plugin-site-denied', '无效的插件登录地址')
      if (!existing || (!tab.navigation && tab.details.url === 'about:blank')) void navigate(tab, { url: url.href }).catch(() => {})
      return { connected: true, tabId: tab.details.id }
    }
    const cookies = await nativeRequest('plugin-cookies', { ...store, url: site.origin })
    const connected = typeof cookies === 'string' && cookies.length > 0
    if (request.action === 'status') return { connected }
    if (!connected) throw new HostError('plugin-login-required', '请先在浏览器登录')
    const origin = request.origin ?? site.origin
    if (origin !== site.origin && !site.requestOrigins?.includes(origin)) throw new HostError('plugin-site-denied', '插件请求不能离开声明的站点')
    const url = new URL(request.path, origin)
    if (url.origin !== origin || clearingPlugins.has(key)) throw new HostError('plugin-site-denied', '无效的插件请求地址')
    const headers = new Headers()
    for (const [name, value] of Object.entries(request.headers)) {
      if (!pluginRequestHeaders.has(name.toLowerCase()) || /[\r\n]/.test(value)) throw new HostError('plugin-site-denied', '不允许的插件请求头')
      headers.set(name, value)
    }
    headers.set('referer', `${site.origin}/`)
    headers.set('cache-control', 'no-store')
    if (request.method === 'POST') headers.set('origin', site.origin)
    const controller = new AbortController()
    const requests = pluginRequests.get(key) ?? new Set<AbortController>()
    requests.add(controller)
    pluginRequests.set(key, requests)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(request.timeoutMs ?? 12_000)])
    try {
      proxyReady ??= useSystemProxy().catch((error: unknown) => { proxyReady = undefined; throw error })
      await proxyReady
      const cookie = await nativeRequest('plugin-cookies', { ...store, url: url.href }, request.timeoutMs ?? 12_000)
      if (typeof cookie === 'string' && cookie) headers.set('cookie', cookie)
      const body = request.bodyEncoding === 'base64' ? Buffer.from(request.body ?? '', 'base64') : request.body
      const response = await fetch(url, { headers, redirect: 'manual', method: request.method, signal, ...(body !== undefined && request.method === 'POST' ? { body } : {}) })
      const changes = response.headers.getSetCookie()
      if (changes.length > 0 && !signal.aborted) await writeCookies('plugin-set-cookies', { url: url.href, cookies: changes })
      const visible = Object.fromEntries([...response.headers].filter(([name]) => pluginResponseHeaders.has(name)))
      if (response.status >= 300 && response.status < 400) {
        if (response.body) void response.body.cancel().catch(() => {})
        return { connected: true, response: { status: response.status, headers: visible, body: '' } }
      }
      const chunks: Buffer[] = []
      let bytes = 0
      if (response.body) {
        for await (const chunk of response.body) {
          bytes += chunk.byteLength
          if (bytes > 4 * 1024 * 1024) throw new HostError('plugin-response-large', '站点响应超过 4 MiB')
          chunks.push(Buffer.from(chunk))
        }
      }
      return { connected: true, response: { status: response.status, headers: visible, body: Buffer.concat(chunks).toString('utf8') } }
    } catch (error) {
      if (error instanceof HostError) throw error
      if (signal.aborted) throw new HostError('plugin-request-cancelled', '浏览器请求已取消或超时')
      throw new HostError('plugin-request-failed', '浏览器请求失败，请检查网络或登录状态')
    } finally {
      requests.delete(controller)
      if (requests.size === 0) pluginRequests.delete(key)
    }
  }

  const shutdown = async () => {
    if (closed) return
    for (const requests of pluginRequests.values()) for (const controller of requests) controller.abort()
    closed = true
    clearInterval(downloadTimer)
    input.close()
    process.stdin.pause()
    for (const request of requests.values()) {
      clearTimeout(request.timer)
      request.reject(new Error('浏览器已关闭'))
    }
    requests.clear()
    for (const pending of checks.values()) pending.resolve('denied')
    for (const tab of tabs.values()) tab.navigation?.fail(new Error('浏览器已关闭'))
    const current = await readFile(file, 'utf8').then((text) => BrowserHostEndpoint.parse(JSON.parse(text)), () => null).catch(() => null)
    if (current?.pid === process.pid) await rm(file, { force: true })
    await server?.close()
  }
  const ready = { state: 'ready', running: true } as const
  server = await startHostServer({
    status: () => ready,
    'tabs.list': () => ({ tabs: list() }),
    'tabs.open': async ({ conversationId = null, url, viewport = null }) => {
      const tab = await createTab(conversationId, viewport)
      return url ? navigate(tab, { url }) : { tab: { ...tab.details }, outcome: 'done', snapshot: null }
    },
    'tabs.close': async ({ tabId }) => { await close(get(tabId)); return { ok: true } },
    'tabs.closeAll': async ({ conversationId }) => {
      for (const tab of tabs.values()) {
        if (tab.details.conversationId !== conversationId) continue
        if (!tab.details.userOwned) {
          await close(tab)
          continue
        }
        for (const pending of checks.values()) if (pending.tab === tab) pending.resolve('denied')
        tab.details.conversationId = null
        touch(tab)
      }
      return { ok: true }
    },
    'tabs.share': async ({ tabId, conversationId }) => {
      const tab = get(tabId)
      if (tab.pluginKey && conversationId !== null) throw new HostError('plugin-site-denied', '插件登录标签页不可共享给会话')
      if (!tab.details.userOwned) throw new HostError('browser-tab-owned', '只能共享自己打开的标签页')
      if (tab.details.loading || tab.navigation || [...checks.values()].some((pending) => pending.tab === tab)) throw new HostError('browser-busy', '请等待页面加载后再共享')
      await cancelCapture(tab)
      const previous = tab.details.conversationId
      tab.details.conversationId = conversationId
      const last = [...tabs.values()].findLast((each) => each !== tab && each.details.conversationId === previous)
      if (previous !== conversationId && tab.details.active && last) last.details.active = true
      touch(tab)
      return { ...tab.details }
    },
    navigate: async ({ tabId, to, viewport: size }) => {
      const tab = get(tabId)
      if (size !== undefined) await viewport(tab, size)
      return navigate(tab, to)
    },
    viewport: async ({ tabId, viewport: size }) => { await viewport(get(tabId), size); return { ok: true } },
    snapshot: ({ tabId }) => snapshot(get(tabId)),
    screenshot: async ({ tabId, fullPage, ref }) => {
      const tab = get(tabId)
      if (ref) return screenshot(tab, await native('element-rect', tab, { ref }))
      if (!fullPage) return screenshot(tab)
      const size = await native('page-size', tab)
      const jpeg = await native('screenshot-page', tab, { size })
      if (typeof jpeg !== 'string') throw new Error('无效的 WebView 截图')
      return { tab: { ...tab.details }, jpeg }
    },
    click: ({ tabId, ...params }) => snapshot(get(tabId), 'click', params),
    type: ({ tabId, ...params }) => snapshot(get(tabId), 'type', params),
    press: ({ tabId, ...params }) => snapshot(get(tabId), 'press', params),
    hover: ({ tabId, ...params }) => snapshot(get(tabId), 'hover', params),
    scroll: ({ tabId, ...params }) => snapshot(get(tabId), 'scroll', params),
    select: ({ tabId, ...params }) => snapshot(get(tabId), 'select', params),
    wait: ({ tabId, ...params }) => snapshot(get(tabId), 'wait', params),
    capture: async ({ tabId, mode, accent = 'Highlight' }) => {
      const tab = get(tabId)
      if (tab.captureKey) throw new HostError('browser-capture-active', '请先完成或取消当前选取')
      const key = `__rantCapture_${randomUUID()}`
      tab.captureKey = key
      try {
        const result = await native('capture', tab, {
          captureSource: captureBrowserPage.toString(), options: { mode, key, accent }
        }, 65_000)
        if (!result || typeof result !== 'object' || !('context' in result)) return null
        const context = BrowserPageContext.omit({ image: true }).parse(result.context)
        if (mode === 'selection') return context
        const { jpeg } = await screenshot(tab, 'clip' in result ? result.clip : undefined)
        return { ...context, jpeg }
      } finally {
        delete tab.captureKey
      }
    },
    'capture.cancel': async ({ tabId }) => {
      await cancelCapture(get(tabId))
      return { ok: true }
    },
    devtools: async ({ tabId }) => { await native('devtools', get(tabId)); return { ok: true } },
    console: async ({ tabId, requestId }) => {
      const result = await native('console', get(tabId), { requestId })
      const parsed = BrowserConsole.safeParse(result)
      if (!parsed.success) return { messages: [], errors: [], failedRequests: [], network: [] }
      if (requestId && !parsed.data.request) throw new HostError('browser-request-not-found', '请求已不在当前页面记录中，请刷新列表')
      return parsed.data
    },
    upload: ({ tabId, ref, files }) => {
      if (files.reduce((total, file) => total + Buffer.byteLength(file.data, 'base64'), 0) > MAX_BROWSER_UPLOAD_BYTES) {
        throw new HostError('browser-upload-too-large', '每次上传文件总大小不能超过 20 MiB')
      }
      return snapshot(get(tabId), 'upload', { ref, files })
    },
    'downloads.list': listDownloads,
    'downloads.action': async ({ id, action }) => {
      const record = downloads.get(id)
      if (!record) throw new HostError('browser-download-not-found', '找不到这项下载')
      if (action === 'cancel') {
        if (record.state === 'progressing') await nativeRequest('download-cancel', { downloadId: id })
      } else {
        const local = downloadedFiles.get(id) ?? record.path
        if (record.state !== 'completed' || !isAbsolute(local) || !(await lstat(local).catch(() => null))?.isFile()) {
          throw new HostError('browser-download-not-found', '找不到已下载的文件')
        }
        await runFile('/usr/bin/open', action === 'reveal' ? ['-R', local] : [local])
      }
      return { ok: true }
    },
    'plugin.session': pluginSession,
    'host.resolve': ({ checkId, allow }) => { checks.get(checkId)?.resolve(allow ? 'done' : 'denied'); return { ok: true } },
    shutdown: () => {
      setTimeout(stop, 100).unref()
      return { ok: true }
    }
  })
  await writePrivateJson(file, { port: server.port, token: server.token, pid: process.pid, protocolVersion: BROWSER_HOST_PROTOCOL_VERSION })
  if (remote) send({ method: 'host-ready', port: server.port, token: server.token })
  const stop = () => { void shutdown().catch(console.error).finally(() => process.exit(0)) }
  input.once('close', stop)
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  process.stdout.on('error', stop)
  if (process.stdin.readableEnded) stop()
}

const browserHome = process.env.ANTUMI_HOME
if (!browserHome || !isAbsolute(browserHome)) throw new Error('ANTUMI_HOME 必须是绝对路径')
await start(browserHome).catch((error: unknown) => {
  console.error('[rant-browser]', error)
  process.exit(1)
})
