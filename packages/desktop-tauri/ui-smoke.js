function smokeUi(action, value) {
  const all = (selector) => [...document.querySelectorAll(selector)]
  const find = (selector, pattern) => all(selector).find((element) => !pattern ||
    RegExp(pattern, 'i').test([element.textContent, element.title, element.getAttribute('aria-label')].join(' ')))
  if (action === 'click') {
    const target = find(value.selector, value.pattern)
    if (!target || target.disabled) return false
    target.click()
    return true
  }
  if (action === 'type') {
    const field = document.querySelector('.chat-input-field [contenteditable="true"]')
    if (!field) return false
    field.focus()
    document.execCommand('insertText', false, value)
    return field.textContent.includes(value)
  }
  if (action === 'read') {
    const element = find(value.selector, value.pattern)
    return element?.innerText ?? null
  }
  if (action === 'list') {
    return all(value).map((element) => ({ text: element.innerText, label: element.getAttribute('aria-label'), title: element.title }))
  }
  if (action === 'requestPopup') return window.antumi.requestPopup(true)
  throw new Error(`Unknown smoke action ${action}`)
}
