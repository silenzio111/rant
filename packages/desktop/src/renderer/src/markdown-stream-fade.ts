import type { ExtraProps } from 'react-markdown'

type Element = NonNullable<ExtraProps['node']>
type Parent = Pick<Element, 'children'>

export function rehypeStreamFade(source: string, from: number) {
  // A large batch usually arrives after scrolling or switching back to the window.
  if (from >= source.length || source.length - from > 240) return
  const walk = (parent: Parent): void => {
    for (let index = 0; index < parent.children.length; index++) {
      const node = parent.children[index]
      if (!node) continue
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start === undefined || end === undefined || end <= from) continue
      if (node.type === 'element') {
        if (node.tagName !== 'pre' && node.tagName !== 'code') walk(node)
        continue
      }
      if (node.type !== 'text') continue
      const fadeStart = Math.max(from, start)
      const suffix = source.slice(fadeStart, end)
      // Escapes, entities and incomplete markup can change the rendered text at the seam.
      if (!/\S/.test(suffix) || !node.value.endsWith(suffix)) continue
      const prefix = node.value.slice(0, node.value.length - suffix.length)
      const fade: Element = {
        type: 'element',
        tagName: 'span',
        properties: { dataChatStreamFrom: fadeStart },
        children: [{ type: 'text', value: suffix }]
      }
      if (prefix) {
        parent.children.splice(index, 1, { ...node, value: prefix }, fade)
        index++
      } else {
        parent.children[index] = fade
      }
    }
  }
  return walk
}
