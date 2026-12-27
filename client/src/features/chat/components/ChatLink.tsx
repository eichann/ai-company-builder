import { lazy, Suspense, useState, type ReactNode } from 'react'
import { runCommand } from '../../../shared/commands/commands'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { recordMentionOf } from '../../../../shared/record-mentions'
import { fileIsHere } from '../api'
import { companyFileInCode, companyFileOf, type CompanyFile } from '../companyFileLinks'
import { pageCardOf } from '../pageCards'
import { isOpenableImageUrl as isWebAddress } from '../remoteImage'
import { ChatPageCard } from './ChatPageCard'

const LINK = 'text-link underline underline-offset-2 hover:opacity-80'
/** True of a file that was moved, deleted or never made, and of one left out on this computer. */
const NOT_HERE = 'このファイルは、このPCには見つかりませんでした'

// Loaded with the first reply that names a record (the startup bundle's budget); until then it reads 「記録」 as while asked.
const RecordMention = lazy(() => import('./RecordMention').then(m => ({ default: m.RecordMention })))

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

/**
 * A link of a reply: a record, a page card, a file of the company folder, a web page. Any other address opens nothing
 * (main refuses it), so it is shown as the text it is, never as something to press.
 */
export function ChatLink({ href, rootPath, children }: { href?: string; rootPath: string | undefined; children?: ReactNode }) {
  const mention = recordMentionOf(href)
  if (mention) return <Suspense fallback={<span data-record-mention="pending" className="text-text-muted">記録</span>}><RecordMention recordId={mention.recordId} /></Suspense>
  const card = pageCardOf(href, rootPath)
  if (card) return <ChatPageCard card={card}>{children}</ChatPageCard>
  const file = companyFileOf(href, rootPath)
  if (file) return <FileLink file={file}>{children}</FileLink>
  if (isWebAddress(href)) return <a href={href} target="_blank" rel="noopener noreferrer" title={href} className={LINK}>{children}</a>
  return <span>{children}</span>
}

/**
 * Words in backticks that are the path of a file (companyFileLinks.ts `FILE_WORDS`): a link only once the file is known
 * to be here, asked when they come into view, so a path not made yet stays words.
 */
export function ChatFileWords({ text, rootPath, children }: { text: string; rootPath: string | undefined; children: ReactNode }) {
  const file = companyFileInCode(text, rootPath)
  const [here, setHere] = useState<string | null>(null)
  const ask = useWhenVisible<HTMLSpanElement>(() => {
    if (file) void fileIsHere(file.path).then(yes => setHere(yes ? file.path : null), () => { /* stays words */ })
  })
  return <span ref={ask} key={file?.path}>{file && here === file.path ? <FileLink file={file}>{children}</FileLink> : children}</span>
}
