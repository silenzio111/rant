import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCROLL_QUIET_MS, bufferStreamingText, createChatStream, streamBeat } from './stream-text'

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
afterEach(() => vi.useRealTimers())

describe('streaming text', () => {
  it('updates longer replies less often', () => {
    expect(streamBeat(1_999)).toBe(40)
    expect(streamBeat(2_000)).toBe(70)
    expect(streamBeat(5_999)).toBe(70)
    expect(streamBeat(6_000)).toBe(90)
  })

  it('publishes the latest of several deltas and stops scheduling when they stop', () => {
    const publish = vi.fn()
    const buffer = bufferStreamingText(publish, null)
    buffer.queue('first')
    vi.advanceTimersByTime(0)
    buffer.queue('first second')
    vi.advanceTimersByTime(20)
    buffer.queue('first second third')
    expect(publish.mock.calls).toEqual([['first']])
    vi.advanceTimersByTime(20)
    expect(publish.mock.calls).toEqual([['first'], ['first second third']])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits for the last scroll without holding up another chat', () => {
    const first = createChatStream()
    const second = createChatStream()
    const publish = vi.fn()
    const other = vi.fn()
    const buffer = bufferStreamingText(publish, first)
    first.scrolled()
    buffer.queue('reply')
    bufferStreamingText(other, second).queue('other reply')
    vi.advanceTimersByTime(SCROLL_QUIET_MS - 1)
    expect(other).toHaveBeenCalledWith('other reply')
    expect(publish).not.toHaveBeenCalled()
    first.scrolled()
    buffer.queue('full reply')
    vi.advanceTimersByTime(SCROLL_QUIET_MS - 1)
    expect(publish).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(publish).toHaveBeenCalledExactlyOnceWith('full reply')
  })

  it('discards queued previews when a reply completes or leaves the view', () => {
    const stream = createChatStream()
    const publish = vi.fn()
    const buffer = bufferStreamingText(publish, stream)
    stream.scrolled()
    buffer.queue('preview')
    buffer.cancel()
    vi.advanceTimersByTime(SCROLL_QUIET_MS)
    expect(publish).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
