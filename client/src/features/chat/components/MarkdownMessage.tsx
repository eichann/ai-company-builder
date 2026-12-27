import React, { memo, useMemo } from 'react'
import Markdown from 'react-markdown'
import { useAppStore } from '../../../stores/appStore'
import { chatMarkdownSafety } from '../chatMarkdownSafety'
import { splitMarkdownBlocks } from '../markdownBlocks'
import { CodeHighlighter, PlainCodeBlock } from './codeHighlighter'
import { ChatDiagram } from './ChatDiagram'
import { diagramOf } from '../diagrams'
import { ChatFileWords, ChatLink } from './ChatLink'
import { chatLinkReading } from '../chatLinkReading'
import { FILE_WORDS } from '../companyFileLinks'
import { CHAT_MARKDOWN_CLASS } from '../richReply'

interface MarkdownMessageProps {
  content: string
}

type Components = Record<string, unknown>

function makeComponents(isDark: boolean, highlight: boolean, rootPath: string | undefined): Components {
  return {
    ...chatMarkdownSafety.components,
    a: ({ href, children }: { href?: string; children?: React.ReactNode }) => <ChatLink href={href} rootPath={rootPath}>{children}</ChatLink>,
    code({ className, children, ...props }: React.HTMLAttributes<HTMLElement> & { className?: string }) {
      const match = /language-(\w+)/.exec(className || '')
      const lang = match?.[1]
      const codeText = String(children).replace(/\n$/, '')
      // react-markdown v10 no longer passes `inline`. Detect block code by:
      // (a) explicit language class (fenced ```lang) or
      // (b) presence of newline in the content (fenced ``` without language).
      const isBlock = !!match || codeText.includes('\n')

      if (!isBlock) {
        const words = (
          <code
            className="px-1 py-0.5 rounded-small bg-gray-200/70 dark:bg-zinc-700/70 text-[0.85em] font-mono text-gray-900 dark:text-zinc-100"
            {...props}
          >
            {children}
          </code>
        )
        return FILE_WORDS in props ? <ChatFileWords text={codeText} rootPath={rootPath}>{words}</ChatFileWords> : words
      }
      // A code block still being streamed is shown plain; it is highlighted
      // once, when its closing fence arrives.
      if (!highlight) {
        return <PlainCodeBlock isDark={isDark}>{codeText}</PlainCodeBlock>
      }
      // Fenced block: Prism (curated languages, codeHighlighter.ts). Unknown languages render plain.
      const code = <CodeHighlighter isDark={isDark} language={lang || 'text'}>{codeText}</CodeHighlighter>
      // A ```mermaid / ```svg block is drawn as a picture once its fence closes (diagramRenderer.ts), whatever 「返事の形」.
      const diagram = diagramOf(lang, codeText)
      return diagram ? <ChatDiagram diagram={diagram} isDark={isDark} code={code} /> : code
    },
    pre({ children }: { children?: React.ReactNode }) {
      // SyntaxHighlighter renders its own container; wrap with margin only
      return <div className="my-2">{children}</div>
    },
  }
}

/** One top-level block; unchanged blocks of a streaming reply are not parsed again. */
const MarkdownBlockView = memo(function MarkdownBlockView({ text, components, reading }: { text: string; components: Components; reading: ReturnType<typeof chatLinkReading> }) {
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    <Markdown remarkPlugins={reading.remarkPlugins} skipHtml={chatMarkdownSafety.skipHtml} urlTransform={reading.urlTransform} components={components as any}>
      {text}
    </Markdown>
  )
})

// Renders assistant message text as decorated markdown with GFM and Prism syntax highlighting.
// Links open what they name (ChatLink.tsx); code blocks get themed syntax colors.
// Images are never loaded (see chatMarkdownImages.tsx) and raw HTML is skipped.
// The text is rendered block by block (markdownBlocks.ts) so a streaming reply
// re-parses only its last block.
export const MarkdownMessage = memo(function MarkdownMessage({ content }: MarkdownMessageProps) {
  const theme = useAppStore((s) => s.theme)
  const isDark = theme === 'dark'
  const rootPath = useAppStore((s) => s.currentCompany?.rootPath)

  const reading = useMemo(() => chatLinkReading(rootPath), [rootPath])
  const components = useMemo(() => makeComponents(isDark, true, rootPath), [isDark, rootPath])
  const streamingComponents = useMemo(() => makeComponents(isDark, false, rootPath), [isDark, rootPath])
  const blocks = useMemo(() => splitMarkdownBlocks(content), [content])

  return (
    // One class list with the rich reply's frame (richReplyFrame.ts), so a reply there reads like this one.
    <div className={CHAT_MARKDOWN_CLASS}>
      {blocks.map((block, index) => (
        <MarkdownBlockView key={index} text={block.text} components={block.openFence ? streamingComponents : components} reading={reading} />
      ))}
    </div>
  )
})
