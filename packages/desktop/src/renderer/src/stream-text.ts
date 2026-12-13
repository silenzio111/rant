import { createContext, startTransition, useContext, useEffect, useMemo, useState } from 'react'

// Give scrolling and momentum a chance to finish before parsing another growing reply.
export const SCROLL_QUIET_MS = 140

export function createChatStream() {
  let resumeAt = 0
  return {
    scrolled: () => { resumeAt = performance.now() + SCROLL_QUIET_MS },
    resumeAt: () => resumeAt
  }
}

export const ChatStream = createContext<ReturnType<typeof createChatStream> | null>(null)

// A streaming reply re-parses its markdown as it grows. Leave more time to paint between
// updates to longer replies, without delaying the individual words of a short one as much.
export function streamBeat(length: number): number {
  if (length < 2_000) return 40
  if (length < 6_000) return 70
  return 90
}

export function bufferStreamingText(publish: (text: string) => void, stream: ReturnType<typeof createChatStream> | null) {
  let pending: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = Number.NEGATIVE_INFINITY
  const delayFor = (text: string, now: number) => Math.max(last + streamBeat(text.length), stream?.resumeAt() ?? 0) - now
  const flush = () => {
    const text = pending
    if (text === undefined) return
    const now = performance.now()
    const delay = delayFor(text, now)
    if (delay > 0) {
      timer = setTimeout(flush, delay)
      return
    }
    timer = undefined
    pending = undefined
    last = now
    publish(text)
  }
  return {
    queue(text: string) {
      pending = text
      // Keep the existing deadline when more deltas arrive. The flush picks up the newest text.
      timer ??= setTimeout(flush, delayFor(text, performance.now()))
    },
    cancel() {
      clearTimeout(timer)
      timer = undefined
      pending = undefined
    }
  }
}

export function useStreamingText(text: string, streaming: boolean): string {
  const stream = useContext(ChatStream)
  const [shown, setShown] = useState(text)
  const buffer = useMemo(() => bufferStreamingText((next) => startTransition(() => setShown(next)), stream), [stream])
  useEffect(() => () => buffer.cancel(), [buffer, streaming])
  useEffect(() => {
    // The final revision is returned directly, including when a scroll suspended updates.
    if (!streaming) setShown(text)
    else if (text !== shown) buffer.queue(text)
    else buffer.cancel()
  }, [text, shown, streaming, buffer])
  return streaming ? shown : text
}
