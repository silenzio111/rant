// Material Design 2 gives controls a ripple from the point they were pressed. The listener is
// capture-phase and global so every existing button gets one without a wrapper component.

const HOST = 'md2-ripple-host'
// Only a host that is not positioned already needs one; an absolute button must keep its place.
const STATIC_HOST = 'md2-ripple-static'
const RIPPLE = 'md2-ripple'
const RIPPLE_LAYER = 'md2-ripple-layer'

function rippleTarget(event: PointerEvent): HTMLElement | null {
  const node = event.target
  if (!(node instanceof Element)) return null
  const target = node.closest<HTMLElement>('button, .button, [role="button"], [role="tab"], [role="radio"], .menu-item')
  if (!target || target instanceof HTMLInputElement) return null
  if (target.hasAttribute('disabled') || target.getAttribute('aria-disabled') === 'true') return null
  return target
}

function addRipple(target: HTMLElement, event: PointerEvent): void {
  const rect = target.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  const size = Math.max(rect.width, rect.height) * 2
  const ripple = document.createElement('span')
  ripple.className = RIPPLE
  ripple.style.width = `${size}px`
  ripple.style.height = `${size}px`
  ripple.style.left = `${event.clientX - rect.left - size / 2}px`
  ripple.style.top = `${event.clientY - rect.top - size / 2}px`
  // The layer clips the ripple to the control's shape without hiding a tooltip the control owns.
  const layer = document.createElement('span')
  layer.className = RIPPLE_LAYER
  layer.append(ripple)
  target.classList.add(HOST)
  if (getComputedStyle(target).position === 'static') target.classList.add(STATIC_HOST)
  target.append(layer)
  const remove = () => {
    layer.remove()
    if (!target.querySelector(`.${RIPPLE}`)) target.classList.remove(HOST, STATIC_HOST)
  }
  ripple.addEventListener('animationend', remove, { once: true })
  // animationend does not fire when reduced motion suppresses the animation.
  window.setTimeout(remove, 600)
}

export function startMaterialRipple(): void {
  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || document.documentElement.dataset.design !== 'md2') return
    const target = rippleTarget(event)
    if (target) addRipple(target, event)
  }, true)
}
