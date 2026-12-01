import { getLocale } from '../i18n'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { toolInputLanguage } from '../chat-tools'
import { shellTokens, type ShellTokenKind } from '../shell-highlight'
import { ChatCopyRegion } from './ChatCopyRegion'

// The same languages rehype-highlight brings to the replies, so nothing more is bundled. Read when
// a tool card first shows, not when the app starts.
type LowlightModule = typeof import('lowlight')
type Lowlight = ReturnType<LowlightModule['createLowlight']>
type Root = ReturnType<Lowlight['highlight']>
type Node = Root['children'][number]

let lowlight: Lowlight | null = null
let loading: Promise<Lowlight> | null = null
function loadLowlight(): Promise<Lowlight> {
  loading ??= import('lowlight').then(({ common, createLowlight }) => (lowlight = createLowlight(common)))
  return loading
}

// highlight.js marks tokens with spans of hljs-* classes alone, which the stylesheet colours.
function render(nodes: readonly Node[]): ReactNode[] {
  return nodes.map((node, index) => {
    if (node.type === 'text') return node.value
    if (node.type !== 'element') return null
    const className = node.properties.className
    return <span key={index} className={Array.isArray(className) ? className.join(' ') : undefined}>{render(node.children)}</span>
  })
}

// A command's pieces in the colours highlight.js gives the like in code.
const SHELL_CLASS: Record<ShellTokenKind, string> = {
  command: 'hljs-title',
  flag: 'hljs-attr',
  string: 'hljs-string',
  variable: 'hljs-variable',
  assignment: 'hljs-variable',
  operator: 'hljs-keyword',
  comment: 'hljs-comment'
}

function shell(input: string): ReactNode[] {
  return shellTokens(input).map((token, index) => (token.kind ? <span key={index} className={SHELL_CLASS[token.kind]}>{token.text}</span> : token.text))
}

// What a call was given, coloured as the language it is written in.
export function ChatToolInput({ name, input }: { name: string; input: string }) {
  const language = toolInputLanguage(name, input)
  const [syntax, setSyntax] = useState<Lowlight | null>(lowlight)
  useEffect(() => {
    // Shells are coloured from their own tokens; only other languages need the bundle.
    if (!syntax && language && language !== 'bash') void loadLowlight().then(setSyntax, () => {})
  }, [syntax, language])
  const content = useMemo(() => (language === 'bash' ? shell(input) : language && syntax ? render(syntax.highlight(language, input).children) : input), [language, input, syntax, getLocale()])
  return <ChatCopyRegion text={input}><pre className="chat-tool-io" data-language={language ?? undefined}>{content}</pre></ChatCopyRegion>
}
