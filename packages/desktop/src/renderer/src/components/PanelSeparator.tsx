import { t } from '../i18n'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { MAX_SIDE_PANEL_RATIO, MIN_SIDE_PANEL_RATIO, sidePanelRatioAtPointer } from './side-panel-size'

// The drag handle before a side panel. `ratio` is the panel's share of the width; the arrow keys
// nudge it as well.
export function PanelSeparator({ panelName, ratio, onRatioChange, onReset, disabled = false, minRatio = MIN_SIDE_PANEL_RATIO, maxRatio = MAX_SIDE_PANEL_RATIO }: {
  panelName: string
  ratio: number
  onRatioChange: (ratio: number) => void
  // A double click puts the width back where it starts.
  onReset?: () => void
  disabled?: boolean
  // A panel beside a narrow column may keep a narrower range than the default share.
  minRatio?: number
  maxRatio?: number
}) {
  const separator = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    if (!dragging) {
      return
    }
    document.body.classList.add('side-panel-resizing')
    return () => document.body.classList.remove('side-panel-resizing')
  }, [dragging])

  const resizeAtPointer = (event: PointerEvent<HTMLDivElement>) => {
    const element = separator.current
    const container = element?.parentElement
    if (!element || !container) {
      return
    }
    const bounds = container.getBoundingClientRect()
    onRatioChange(sidePanelRatioAtPointer(event.clientX, bounds.left, bounds.width, element.offsetWidth))
  }
  const stopDragging = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDragging(false)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowRight' ? -1 : 0
    if (direction === 0) {
      return
    }
    event.preventDefault()
    onRatioChange(Math.min(maxRatio, Math.max(minRatio, ratio + direction * 0.02)))
  }

  return (
    <div
      ref={separator}
      className="side-panel-separator"
      data-dragging={dragging}
      data-closing={disabled}
      role="separator"
      aria-label={t('PanelSeparator.resize', { panelName: panelName })}
      aria-orientation="vertical"
      aria-valuemin={Math.round(minRatio * 100)}
      aria-valuemax={Math.round(maxRatio * 100)}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuetext={t('PanelSeparator.uses', { panelName: panelName, value2: Math.round(ratio * 100) })}
      tabIndex={disabled ? -1 : 0}
      onKeyDown={handleKeyDown}
      onDoubleClick={onReset}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) {
          return
        }
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragging(true)
        resizeAtPointer(event)
      }}
      onPointerMove={(event) => dragging && resizeAtPointer(event)}
      onPointerUp={stopDragging}
      onPointerCancel={stopDragging}
      onLostPointerCapture={() => setDragging(false)}
    />
  )
}
