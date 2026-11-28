(() => {
  const key = Symbol.for('dev.rant.browser.diagnostics')
  if (globalThis[key]) return
  const messages = []
  const errors = []
  const network = []
  const details = new WeakMap()
  const add = (items, item) => {
    items.push(item)
    if (items.length > 100) items.shift()
  }
  const secret = /authorization|cookie|token|password|passwd|secret|api[-_]?key|csrf|credential/i
  const redactText = (value) => value.replace(
    /((?:"?[\w-]*(?:password|passwd|secret|token|api[_-]?key|csrf|credential)[\w-]*"?)\s*[:=]\s*)(?:"[^"]*"|[^&,\s}\]]+)/gi,
    '$1[redacted]'
  )
  const redactUrl = (value) => {
    try {
      const url = new URL(value, location.href)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
      url.username = ''
      url.password = ''
      url.hash = ''
      for (const name of url.searchParams.keys()) if (secret.test(name)) url.searchParams.set(name, '[redacted]')
      return url.href.slice(0, 4096)
    } catch { return null }
  }
  const consoleValue = (value) => {
    try {
      const formatted = typeof value === 'object' && value !== null
        ? JSON.stringify(value, (name, item) => secret.test(name) ? '[redacted]' : item)
        : String(value)
      return redactText(formatted ?? '').slice(0, 4000)
    } catch { return '[object]' }
  }
  const bodyText = (value, limit) => {
    if (typeof value !== 'string') return null
    if (value.length <= 128 * 1024) {
      try {
        return JSON.stringify(JSON.parse(value), (name, item) => secret.test(name) ? '[redacted]' : item, 2).slice(0, limit)
      } catch {}
    }
    return redactText(value.slice(0, limit + 2048)).slice(0, limit)
  }
  const headers = (input) => {
    try {
      const pairs = Array.from(new Headers(input)).slice(0, 50)
      return Object.fromEntries(pairs.map(([name, value]) =>
        [name, secret.test(name) ? '[redacted]' : redactText(value).slice(0, 1000)]
      ))
    } catch { return {} }
  }
  for (const level of ['log', 'info', 'debug', 'warn', 'error']) {
    const original = console[level]
    if (typeof original !== 'function') continue
    console[level] = function (...args) {
      const text = args.slice(0, 20).map(consoleValue).join(' ').slice(0, 4000)
      add(messages, { level, text, at: Date.now() })
      return Reflect.apply(original, this, args)
    }
  }
  addEventListener('error', (event) => {
    if (event instanceof ErrorEvent) add(errors, consoleValue(event.message))
  })
  addEventListener('unhandledrejection', (event) => add(errors, consoleValue(event.reason?.message ?? event.reason)))
  let sequence = 0
  const id = () => `${performance.timeOrigin.toString(36)}-${++sequence}`
  const begin = (url, method, resourceType, startedAt = Date.now()) => {
    const address = redactUrl(url)
    if (!address) return null
    const entry = { id: id(), method: String(method).slice(0, 20), url: address, resourceType, status: null, statusText: '', startedAt, durationMs: null, failure: null }
    add(network, entry)
    details.set(entry, {
      id: entry.id, requestHeaders: {}, requestBody: null, responseHeaders: {}, responseBody: null, bodyNote: 'unavailable'
    })
    return entry
  }
  const finish = (entry, status, statusText, failure) => {
    if (!entry) return
    entry.status = status || null
    entry.statusText = String(statusText ?? '').slice(0, 200)
    entry.durationMs = Math.max(0, Date.now() - entry.startedAt)
    entry.failure = failure ? redactText(String(failure)).slice(0, 500) : null
  }
  const fetchPage = globalThis.fetch
  let readers = 0
  const captureFetchBody = async (result, detail) => {
    detail.responseHeaders = headers(result.headers)
    if (!result.body) return
    if (!/text\/|json|javascript|xml|svg/i.test(result.headers.get('content-type') ?? '')) {
      detail.bodyNote = 'binary'
      return
    }
    if (Number(result.headers.get('content-length')) > 128 * 1024) {
      detail.bodyNote = 'large'
      return
    }
    if (readers >= 8) return
    const stream = result.clone().body?.getReader()
    if (!stream) return
    readers++
    let bytes = 0
    let text = ''
    const decoder = new TextDecoder()
    detail.bodyNote = 'pending'
    try {
      while (true) {
        const chunk = await stream.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > 128 * 1024) {
          detail.bodyNote = 'large'
          return
        }
        text += decoder.decode(chunk.value, { stream: true })
      }
      text += decoder.decode()
      detail.responseBody = bodyText(text, 16384)
      detail.bodyNote = text.length > 16384 ? 'truncated' : null
    } catch {
      detail.bodyNote = 'unavailable'
    } finally {
      readers--
      if (detail.bodyNote) void stream.cancel().catch(() => {})
    }
  }
  globalThis.fetch = function (input, options) {
    const response = Reflect.apply(fetchPage, this, arguments)
    const isRequest = input instanceof Request
    const entry = begin(isRequest ? input.url : input, options?.method ?? (isRequest ? input.method : 'GET'), 'fetch')
    if (!entry) return response
    const detail = details.get(entry)
    detail.requestHeaders = headers(options?.headers ?? (isRequest ? input.headers : undefined))
    detail.requestBody = bodyText(options?.body, 8192)
    return response.then(
      (result) => {
        finish(entry, result.status, result.statusText, null)
        void captureFetchBody(result, detail).catch(() => {})
        return result
      },
      (error) => { finish(entry, null, '', error?.message ?? 'Fetch failed'); throw error }
    )
  }
  const requests = new WeakMap()
  const xhrOpen = XMLHttpRequest.prototype.open
  const xhrSend = XMLHttpRequest.prototype.send
  const xhrHeader = XMLHttpRequest.prototype.setRequestHeader
  XMLHttpRequest.prototype.open = function (method, url) {
    const result = Reflect.apply(xhrOpen, this, arguments)
    requests.set(this, { method, url, headers: new Headers() })
    return result
  }
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const result = Reflect.apply(xhrHeader, this, arguments)
    try { requests.get(this)?.headers.append(name, value) } catch {}
    return result
  }
  XMLHttpRequest.prototype.send = function (body) {
    const request = requests.get(this)
    if (!request) return Reflect.apply(xhrSend, this, arguments)
    const entry = begin(request.url, request.method, 'xmlhttprequest')
    if (!entry) return Reflect.apply(xhrSend, this, arguments)
    const detail = details.get(entry)
    detail.requestHeaders = headers(request.headers)
    detail.requestBody = bodyText(body, 8192)
    this.addEventListener('loadend', () => {
      finish(entry, this.status, this.statusText, this.status ? null : 'XHR failed or was cancelled')
      const pairs = this.getAllResponseHeaders().split(/\r?\n/).filter((line) => line.includes(':')).slice(0, 50).map((line) => {
        const separator = line.indexOf(':')
        return [line.slice(0, separator), line.slice(separator + 1).trim()]
      })
      detail.responseHeaders = headers(pairs)
      if (!this.status) return
      if (this.responseType !== '' && this.responseType !== 'text') {
        detail.bodyNote = 'binary'
        return
      }
      if (this.responseText.length > 128 * 1024) {
        detail.bodyNote = 'large'
        return
      }
      detail.responseBody = bodyText(this.responseText, 16384)
      detail.bodyNote = this.responseText.length > 16384 ? 'truncated' : null
    }, { once: true })
    return Reflect.apply(xhrSend, this, arguments)
  }
  try {
    new PerformanceObserver((list) => {
      for (const timing of list.getEntries()) {
        if (['fetch', 'xmlhttprequest'].includes(timing.initiatorType)) continue
        const entry = begin(timing.name, 'GET', timing.initiatorType.slice(0, 50), performance.timeOrigin + timing.startTime)
        if (!entry) continue
        entry.status = timing.responseStatus || null
        entry.durationMs = timing.duration
      }
    }).observe({ type: 'resource', buffered: true })
  } catch {}
  Object.defineProperty(globalThis, key, {
    value: (requestId) => {
      const request = network.find((entry) => entry.id === requestId)
      return {
        messages,
        errors,
        failedRequests: network.filter(({ status, failure }) => failure || (status ?? 0) >= 400)
          .map(({ method, url, failure, status }) => ({ method: method.slice(0, 10), url, failure: failure ?? `HTTP ${status}` })),
        network,
        ...(request ? { request: details.get(request) } : {})
      }
    }
  })
})()
