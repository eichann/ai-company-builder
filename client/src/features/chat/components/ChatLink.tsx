import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { defaultUrlTransform } from 'react-markdown'
import { runCommand } from '../../../shared/commands/commands'
import { keepRecordMentions, recordMentionOf } from '../../../../shared/record-mentions'
import { fileIsHere } from '../api'
import { chatMarkdownSafety } from '../chatMarkdownSafety'
import { companyFileInCode, companyFileOf, keepCompanyFiles, linksWithSpaces, type CompanyFile } from '../companyFileLinks'
import { pageCardOf } from '../pageCards'
import { isOpenableImageUrl as isWebAddress } from '../remoteImage'
import { ChatPageCard } from './ChatPageCard'

const LINK = 'text-link underline underline-offset-2 hover:opacity-80'
/** True of a file that was moved, deleted or never made, and of one left out on this computer. */
const NOT_HERE = 'このファイルは、このPCには見つかりませんでした'

// Loaded with the first reply that names a record (the startup bundle's budget); until then it reads 「記録」 as while asked.
const RecordMention = lazy(() => import('./RecordMention').then(m => ({ default: m.RecordMention })))
const MENTION_LOADING = <span data-record-mention="pending" className="text-text-muted">記録</span>

/** A file of the company folder: pressing it opens it like any other file link (`file.open`), or says it is not here. */
function FileLink({ file, children }: { file: CompanyFile; children: ReactNode }) {
  const [gone, setGone] = useState(false)
  const open = async () => {
    const here = await fileIsHere(file.path).catch(() => false)
    setGone(!here)
    if (here) await runCommand('file.open', { path: file.path })
  }
  return (
    <>
      <button type="button" data-company-file={file.rel} title={file.rel} onClick={() => void open()} className={`inline text-left ${LINK}`}>
        {children}
      </button>
      {gone && <span role="status" className="text-small text-text-muted">（{NOT_HERE}）</span>}
    </>
  )
}

/** A path in backticks: a link only once the file is known to be here, so a word that looks like a path stays a word. */
function CodeFile({ file, children }: { file: CompanyFile; children: ReactNode }) {
  const [here, setHere] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    fileIsHere(file.path).then(yes => { if (current) setHere(yes ? file.path : null) }, () => { /* stays a word */ })
    return () => { current = false }
  }, [file.path])
  return here === file.path ? <FileLink file={file}>{children}</FileLink> : children
}

/**
 * What the links of a reply are, for react-markdown: a record, a page card, a file of the company folder, a web page.
 * Any other address opens nothing (main refuses it), so it is shown as the text it is, never as something to press.
 */
export function chatLinks(rootPath: string | undefined) {
  return {
    remarkPlugins: [...chatMarkdownSafety.remarkPlugins, linksWithSpaces(rootPath)],
    // A record's address and a company file's reach `a`; every other one is checked as react-markdown does.
    urlTransform: keepCompanyFiles(rootPath, keepRecordMentions(defaultUrlTransform)),
    a: ({ href, children }: { href?: string; children?: ReactNode }) => {
      const mention = recordMentionOf(href)
      if (mention) return <Suspense fallback={MENTION_LOADING}><RecordMention recordId={mention.recordId} /></Suspense>
      const card = pageCardOf(href, rootPath)
      if (card) return <ChatPageCard card={card}>{children}</ChatPageCard>
      const file = companyFileOf(href, rootPath)
      if (file) return <FileLink file={file}>{children}</FileLink>
      if (isWebAddress(href)) return <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}>{children}</a>
      return <span>{children}</span>
    },
    inCode: (text: string, code: ReactNode) => {
      const file = companyFileInCode(text, rootPath)
      return file ? <CodeFile file={file}>{code}</CodeFile> : code
    },
  }
}
