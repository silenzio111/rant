import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import type {} from 'remark-parse'
import type { Processor } from 'unified'
import type { Options } from 'react-markdown'

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  data?: { hProperties?: Record<string, unknown> }
  position?: { start: { offset?: number } }
}

// `$100 元` is a price, not the opening of a formula.
const PRICE_IN_PROSE = /^\$\d+(?:[.,]\d+)*[\p{Script=Han}，。！？；：、（）]/u

// LaTeX in replies: inline `$…$` and display `$$…$$`. remark-math's own rules read `$100 and $200`
// as math and let an unclosed `$$` while streaming swallow the rest of the reply; these rules keep
// the prose where it was. A display fence needs its closing fence.
export function remarkMathSyntax(this: Processor) {
  remarkMath.call(this)
  const math = this.data().micromarkExtensions?.at(-1)
  const dollar = math?.text?.[36]
  if (dollar && !Array.isArray(dollar)) {
    const tokenize = dollar.tokenize
    dollar.tokenize = function (effects, ok, nok) {
      const start = this.events.length
      return tokenize.call(this, effects, (next) => {
        const raw = this.sliceSerialize(this.events[start]![1])
        // A closing dollar can instead be the start of the next price or formula.
        if (/[\r\n]/.test(raw) || /(?<!\\)(?:\\\\)*\\\$$/.test(raw)) return nok(next)
        if (!raw.startsWith('$$') && (/^\$\s|\s\$$/.test(raw) || PRICE_IN_PROSE.test(raw) || (next !== null && next >= 48 && next <= 57))) return nok(next)
        return ok(next)
      }, nok)
    }
  }
  const fence = math?.flow?.[36]
  if (math?.flow && fence && !Array.isArray(fence)) {
    // micromark shares this construct between processors; patch this slot, not the construct.
    math.flow[36] = {
      ...fence,
      tokenize(effects, ok, nok) {
        const start = this.events.length
        return fence.tokenize.call(this, effects, (next) => {
          if (this.interrupt) return ok(next)
          const fences = this.events.slice(start).filter(([event, token]) =>
            event === 'enter' && String(token.type) === 'mathFlowFence')
          return fences.length === 2 ? ok(next) : nok(next)
        }, nok)
      }
    }
  }
  return (tree: MarkdownNode, file: { toString(): string }) => {
    const source = file.toString()
    const walk = (node: MarkdownNode): void => {
      const offset = node.position?.start.offset
      if (node.type === 'inlineMath' && offset !== undefined && source.startsWith('$$', offset)) {
        node.data = { ...node.data, hProperties: { className: ['language-math', 'math-display'] } }
      }
      for (const child of node.children ?? []) walk(child)
    }
    walk(tree)
  }
}

// MathML draws with the browser's fonts, so KaTeX's stylesheet and fonts stay out of the bundle.
// A formula too long to be a real one stays as its source, and ```math fences stay copyable code.
export function rehypeMath() {
  const render = rehypeKatex({ output: 'mathml', trust: false, maxSize: 50 })
  type Root = Parameters<typeof render>[0]
  return (tree: Root, file: Parameters<typeof render>[1]) => {
    const skipped: (() => void)[] = []
    const walk = (node: Root | Root['children'][number]): void => {
      if (node.type === 'element' && node.tagName === 'code') {
        const classes = node.properties.className
        if (Array.isArray(classes)) {
          const math = classes.includes('math-inline') || classes.includes('math-display')
          const source = node.children[0]
          // Keep code fences copyable and bound the input sent to KaTeX.
          if ((!math && classes.includes('language-math')) ||
              (math && (node.children.length !== 1 || source?.type !== 'text' || source.value.length > 4096))) {
            node.properties.className = []
            skipped.push(() => { node.properties.className = classes })
          }
        }
      }
      if ('children' in node) for (const child of node.children) walk(child)
    }
    walk(tree)
    render(tree, file)
    for (const restore of skipped) restore()
  }
}

export const mathRemarkPlugins: NonNullable<Options['remarkPlugins']> = [remarkMathSyntax]
export const mathRehypePlugins: NonNullable<Options['rehypePlugins']> = [rehypeMath]
