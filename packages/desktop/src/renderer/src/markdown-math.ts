import 'katex/dist/katex.min.css'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import type { Options } from 'react-markdown'

// LaTeX in the replies: inline `$…$` and display `$$…$$`. A malformed formula shows its source
// in red instead of taking the reply down with it.
export const mathRemarkPlugins: NonNullable<Options['remarkPlugins']> = [remarkMath]
export const mathRehypePlugins: NonNullable<Options['rehypePlugins']> = [[rehypeKatex, { throwOnError: false, strict: 'ignore' }]]
