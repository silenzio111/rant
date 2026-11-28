import { describe, expect, it, vi } from 'vitest'
import { CoreEventBus } from './core-events'

describe('CoreEventBus', () => {
  it('delivers typed payloads to registered listeners and supports unsubscribe', () => {
    const bus = new CoreEventBus()
    const seen: string[] = []
    const off = bus.on('task:deleted', ({ id }) => seen.push(id))

    bus.emit('task:deleted', { id: 'task-1' })
    off()
    bus.emit('task:deleted', { id: 'task-2' })

    expect(seen).toEqual(['task-1'])
  })

  it('safely iterates listeners even when one unsubscribes during emit', () => {
    const bus = new CoreEventBus()
    const second = vi.fn()
    let offFirst = () => {}
    offFirst = bus.on('conversation:deleted', () => offFirst())
    bus.on('conversation:deleted', second)

    bus.emit('conversation:deleted', { id: 'conv-1' })
    expect(second).toHaveBeenCalledTimes(1)
  })
})
