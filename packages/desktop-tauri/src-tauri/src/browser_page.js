(() => {
  const root = globalThis
  if (root.__rantBrowserInstalled) return
  root.__rantBrowserInstalled = true

  let refs = new Map()
  const elementRefs = new WeakMap()
  const documentId = Array.from(crypto.getRandomValues(new Uint32Array(2)), value =>
    value.toString().padStart(10, '0')
  ).join('')
  const topLevel = window === window.top
  root.__rantBrowserDocument = documentId
  let nextRef = 1
  const refFor = (element) => {
    let ref = elementRefs.get(element)
    if (!ref) {
      ref = `f${documentId}e${nextRef++}`
      elementRefs.set(element, ref)
    }
    refs.set(ref, element)
    return ref
  }
  const label = (element) => {
    const aria = element.getAttribute('aria-label')
    if (aria) return aria.trim()
    const labelled = element.getAttribute('aria-labelledby')
    if (labelled) return labelled.split(/\s+/).map((id) => document.getElementById(id)?.innerText ?? '').join(' ').trim()
    if (element.labels?.length) return Array.from(element.labels, (entry) => entry.innerText).join(' ').trim()
    if (element instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(element.type)) return element.value
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element.getAttribute('placeholder') || element.name || ''
    return (element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160)
  }
  const role = (element) => {
    const explicit = element.getAttribute('role')
    if (explicit) return explicit
    if (element instanceof HTMLButtonElement) return 'button'
    if (element instanceof HTMLAnchorElement && element.hasAttribute('href')) return 'link'
    if (element instanceof HTMLTextAreaElement) return 'textbox'
    if (element instanceof HTMLInputElement) {
      const type = element.type.toLowerCase()
      if (type === 'hidden') return null
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'submit' || type === 'button') return 'button'
      return 'textbox'
    }
    if (element instanceof HTMLSelectElement) return 'combobox'
    if (element.isContentEditable && element.hasAttribute('contenteditable')) return 'textbox'
    if (/^h[1-6]$/i.test(element.tagName)) return 'heading'
    return null
  }
  const snapshot = () => {
    refs = new Map()
    const lines = []
    const nodes = document.body?.querySelectorAll('a[href],button,input,textarea,select,[role],[contenteditable],h1,h2,h3,h4,h5,h6')
    for (const element of nodes ?? []) {
      if (lines.length >= 400) break
      if (element.closest('[aria-hidden="true"]') || !element.getClientRects().length || getComputedStyle(element).visibility !== 'visible') continue
      const name = role(element)
      if (name) lines.push(`- ${name} ${JSON.stringify(label(element).slice(0, 160))} [ref=${refFor(element)}]`)
    }
    return [...lines, (document.body?.innerText ?? '').trim().slice(0, 12000)].join('\n').slice(0, 60000)
  }
  const element = (ref) => {
    const found = refs.get(ref)
    if (!found?.isConnected) throw new Error(`找不到 ref ${ref}，请先重新获取页面快照`)
    return found
  }
  const notify = (type) => {
    try { globalThis.webkit?.messageHandlers?.rantBrowser?.postMessage(type) } catch {}
  }
  if (!topLevel) {
    notify(`frame:${documentId}`)
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) notify(`frame:${documentId}`)
    })
  }
  for (const name of ['mousedown', 'touchstart']) {
    document.addEventListener(name, (event) => {
      if (event.isTrusted) notify('input')
    }, true)
  }
  window.addEventListener('keydown', (event) => {
    if (!topLevel) return
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph')) return
    const key = event.code === 'Backquote' ? 'Backquote' : event.key.length === 1 ? event.key.toLowerCase() : event.key
    const binding = root.__rantBrowserShortcuts?.find((item) => item.key === key &&
      item.meta === event.metaKey && item.ctrl === event.ctrlKey && item.alt === event.altKey && item.shift === event.shiftKey)
    if (!binding) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) notify(`shortcut:${binding.action}`)
  }, true)
  if (topLevel) {
    window.addEventListener('focus', () => notify('focus'))
    window.addEventListener('blur', () => notify('blur'))
  }

  const press = (target, key) => {
    const names = key.split('+')
    const value = names.pop()
    const options = { key: value, bubbles: true, cancelable: true, altKey: names.includes('Alt'), ctrlKey: names.includes('Control'), metaKey: names.includes('Meta'), shiftKey: names.includes('Shift') }
    if (target.dispatchEvent(new KeyboardEvent('keydown', options)) && value === 'Enter' && !names.length) {
      if (target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement) target.click()
      else if (target instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'file'].includes(target.type)) target.form?.requestSubmit()
    }
    target.dispatchEvent(new KeyboardEvent('keyup', options))
  }

  const isUploadInput = (target) => target instanceof HTMLInputElement && target.type === 'file'
  const uploadInput = (target) => {
    if (isUploadInput(target)) return target
    const label = target.closest('label')
    if (isUploadInput(label?.control)) return label.control
    const controlled = document.getElementById(target.getAttribute('aria-controls') ?? '')
    return isUploadInput(controlled) ? controlled : null
  }
  const findUploadInput = async (target) => {
    const direct = uploadInput(target)
    if (direct) return direct
    const query = () => [...document.querySelectorAll('input[type=file]')]
    const previous = new Set(query())
    return new Promise((resolve) => {
      const finish = (input) => {
        clearTimeout(timer)
        observer.disconnect()
        document.removeEventListener('click', clicked, true)
        resolve(input)
      }
      const clicked = (event) => {
        if (!isUploadInput(event.target)) return
        event.preventDefault()
        finish(event.target)
      }
      const observer = new MutationObserver(() => {
        const inputs = query().filter((input) => !previous.has(input))
        if (inputs.length === 1) finish(inputs[0])
      })
      const timer = setTimeout(() => finish(null), 3000)
      document.addEventListener('click', clicked, true)
      observer.observe(document.documentElement, { childList: true, subtree: true })
      target.click()
    })
  }
  const upload = async (target, files) => {
    const input = await findUploadInput(target)
    if (!input || input.disabled || !input.isConnected) throw new Error('找不到可用的文件上传控件')
    if (!input.multiple && files.length > 1) throw new Error('此控件只能上传一个文件')
    const transfer = new DataTransfer()
    for (const { name, mimeType, data } of files) {
      const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
      transfer.items.add(new File([bytes], name, { type: mimeType }))
    }
    input.files = transfer.files
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  const rectMessage = 'rant-browser-frame-rect'
  const clipRect = (x, y, right, bottom, width, height) => {
    const left = Math.max(0, x)
    const top = Math.max(0, y)
    const visibleWidth = Math.min(width, right) - left
    const visibleHeight = Math.min(height, bottom) - top
    if (visibleWidth <= 0 || visibleHeight <= 0) throw new Error('截图区域不在可见页面中')
    return { x: left, y: top, width: visibleWidth, height: visibleHeight }
  }
  const frameRect = (rect) => {
    if (topLevel) return Promise.resolve(rect)
    const request = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
    return new Promise((resolve, reject) => {
      const finish = (response) => {
        clearTimeout(timer)
        window.removeEventListener('message', receive)
        if (response) resolve(response)
        else reject(new Error('无法确定网页框架中的截图位置'))
      }
      const receive = (event) => {
        const data = event.data
        if (event.isTrusted && event.source === parent && data?.kind === rectMessage && data.response === request) finish(data.rect)
      }
      const timer = setTimeout(() => finish(null), 1500)
      window.addEventListener('message', receive)
      parent.postMessage({ kind: rectMessage, request, rect }, '*')
    })
  }
  window.addEventListener('message', (event) => {
    const data = event.data
    if (!event.isTrusted || data?.kind !== rectMessage || typeof data.request !== 'string') return
    const frame = Array.from(document.querySelectorAll('iframe,frame')).find(element => element.contentWindow === event.source)
    if (!frame || !event.source) return
    const { rect } = data
    if (![rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)) return
    const reply = (rect) => event.source.postMessage({ kind: rectMessage, response: data.request, rect }, '*')
    try {
      const box = frame.getBoundingClientRect()
      if (!frame.offsetWidth || !frame.offsetHeight || getComputedStyle(frame).visibility !== 'visible') throw new Error('网页框架不可见')
      const scaleX = box.width / frame.offsetWidth
      const scaleY = box.height / frame.offsetHeight
      const content = clipRect(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height, frame.clientWidth, frame.clientHeight)
      const x = box.left + (frame.clientLeft + content.x) * scaleX
      const y = box.top + (frame.clientTop + content.y) * scaleY
      const viewport = clipRect(x, y, x + content.width * scaleX, y + content.height * scaleY, innerWidth, innerHeight)
      void frameRect(viewport).then(reply, () => reply(null))
    } catch {
      reply(null)
    }
  })

  root.rantBrowserAction = async (request) => {
    const method = request.method
    if (method === 'snapshot') return snapshot()
    if (method === 'page-size') {
      const page = document.scrollingElement ?? document.documentElement
      return { width: Math.max(innerWidth, page.scrollWidth), height: Math.max(innerHeight, page.scrollHeight) }
    }
    if (method === 'capture-cancel') {
      const cancel = root[request.key]
      if (typeof cancel === 'function') cancel()
      return null
    }
    if (method === 'element-rect') {
      const target = element(request.ref)
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      const rect = target.getBoundingClientRect()
      return frameRect(clipRect(rect.x, rect.y, rect.right, rect.bottom, innerWidth, innerHeight))
    }
    if (method === 'click') {
      const target = element(request.ref)
      const modifiers = request.modifiers ?? []
      const button = request.button === 'right' ? 2 : request.button === 'middle' ? 1 : 0
      const options = { bubbles: true, cancelable: true, button, altKey: modifiers.includes('Alt'), ctrlKey: modifiers.includes('Control'), metaKey: modifiers.includes('Meta'), shiftKey: modifiers.includes('Shift') }
      target.scrollIntoView({ block: 'nearest' })
      target.dispatchEvent(new MouseEvent(button === 2 ? 'contextmenu' : button === 1 ? 'auxclick' : 'click', { ...options, detail: 1 }))
      if (request.double && button === 0) {
        target.dispatchEvent(new MouseEvent('click', { ...options, detail: 2 }))
        target.dispatchEvent(new MouseEvent('dblclick', { ...options, detail: 2 }))
      }
    } else if (method === 'type') {
      const target = element(request.ref)
      target.focus()
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        const begin = request.replace ? 0 : target.selectionStart ?? target.value.length
        const end = request.replace ? target.value.length : target.selectionEnd ?? begin
        target.value = target.value.slice(0, begin) + request.text + target.value.slice(end)
        if (target.selectionStart !== null) target.setSelectionRange(begin + request.text.length, begin + request.text.length)
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: request.text }))
      } else if (target.isContentEditable) {
        if (request.replace) window.getSelection()?.selectAllChildren(target)
        document.execCommand('insertText', false, request.text)
      } else {
        throw new Error('此元素无法输入文字')
      }
      if (request.submit) press(target, 'Enter')
    } else if (method === 'press') {
      const target = document.activeElement
      if (target) press(target, request.key)
    } else if (method === 'hover') {
      element(request.ref).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    } else if (method === 'scroll') {
      const target = request.ref ? element(request.ref) : document.scrollingElement
      const distance = (request.amount ?? 3) * 100
      const x = request.direction === 'left' ? -distance : request.direction === 'right' ? distance : 0
      const y = request.direction === 'up' ? -distance : request.direction === 'down' ? distance : 0
      target?.scrollBy({ left: x, top: y, behavior: 'instant' })
    } else if (method === 'select') {
      const target = element(request.ref)
      if (!(target instanceof HTMLSelectElement)) throw new Error('目标不是下拉框')
      for (const option of target.options) option.selected = request.values.includes(option.value)
      target.dispatchEvent(new Event('input', { bubbles: true }))
      target.dispatchEvent(new Event('change', { bubbles: true }))
    } else if (method === 'upload') {
      await upload(element(request.ref), request.files)
    } else if (method === 'wait') {
      const deadline = Date.now() + (30 - (request.seconds ?? 0)) * 1000
      for (;;) {
        const text = document.body?.innerText ?? ''
        if ((!request.text || text.includes(request.text)) && (!request.textGone || !text.includes(request.textGone))) break
        if (Date.now() >= deadline) throw new Error('等待页面文字超时')
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      if (request.seconds) await new Promise((resolve) => setTimeout(resolve, request.seconds * 1000))
    } else {
      throw new Error(`不支持的浏览器操作 ${method}`)
    }
    return null
  }

})()
