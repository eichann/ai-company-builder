import { useState } from 'react'
import { CircleNotch, FileText } from '@phosphor-icons/react'
import type { MailAttachmentPagesResult } from '../../../../shared/outbound-mail'
import type { MailAttachmentView } from '../../../../../shared/types/outbound-mail'
import { ATTACHMENT_NOT_THE_SAME } from '../../../../shared/outbound-mail'
import { useOnOpen } from '../hooks/useOutboundMail'

const WORDS = {
  loading: '中身を読み込んでいます。出たら、送れるようになります。',
  none: '中身をここに出せませんでした。「開いて確かめる」で見てください。',
  notTheSame: '送るファイルと同じ物か、確かめられませんでした。このままでは送れません。',
  again: '読み直す',
  region: (name: string, pages: number) => `${name}の中身（${pages}ページ）`,
  page: (name: string, n: number, of: number) => `${name}の${n}ページ目（全${of}ページ）`,
  count: (n: number) => `全${n}ページ。送るファイルそのものの中身です。`,
}

/**
 * What a file of the mail says, read where the send is pressed: main reads the very file that will be sent (its sha256 is
 * the one the draft lists and the send carries) and answers a picture of each page. `onRead`: the send may be pressed as far
 * as this file goes — its pages are here, or they cannot be shown and ［開いて確かめる］ is the way, as before. Never
 * while it is read, nor when what was read is not that file. Key it by the draft and the file's sha256.
 */
export function MailAttachmentPages({ file, read, onRead, onNotTheSame }: {
  file: MailAttachmentView
  read: () => Promise<MailAttachmentPagesResult>
  onRead: () => void
  /** The draft is to be read again: what it lists may have changed. */
  onNotTheSame: () => void
}) {
  const [answer, setAnswer] = useState<MailAttachmentPagesResult | null>(null)
  const load = async () => {
    setAnswer(null)
    // No answer at all is a file that cannot be shown, never one waited for.
    const r = await read().catch(() => undefined) ?? { success: false as const, offline: true, error: WORDS.none }
    setAnswer(r)
    if (!r.success && r.code === ATTACHMENT_NOT_THE_SAME) onNotTheSame()
    else onRead()
  }
  useOnOpen(() => { void load() })

  if (answer === null) return <div role="status" className="flex h-96 w-full items-center justify-center gap-1.5 rounded-control border border-border bg-surface-sunken text-small text-text-muted">
    <CircleNotch size={14} className="animate-spin" aria-hidden />{WORDS.loading}
  </div>
  if (!answer.success && answer.code === ATTACHMENT_NOT_THE_SAME) return <div role="alert" className="flex w-full flex-wrap items-center gap-2 text-small text-warning-text">
    {WORDS.notTheSame}
    <button type="button" onClick={() => void load()} className="rounded-control border border-border-control px-3 py-1.5 text-small text-text hover:bg-surface-sunken">{WORDS.again}</button>
  </div>
  const pages = answer.success ? answer.pages : null
  if (!pages) return <p className="flex w-full items-center gap-1 text-caption text-text-muted"><FileText size={13} aria-hidden />{WORDS.none}</p>
  return <div className="w-full">
    <div role="region" aria-label={WORDS.region(file.name, pages.length)} tabIndex={0} data-attachment-pages className="max-h-96 space-y-2 overflow-y-auto rounded-control border border-border bg-surface-sunken p-2">
      {pages.map((p, i) => <img key={i} src={p.src} width={p.width} height={p.height} alt={WORDS.page(file.name, i + 1, pages.length)} draggable={false} className="h-auto w-full bg-white" />)}
    </div>
    <p className="mt-1 text-caption text-text-muted">{WORDS.count(pages.length)}</p>
  </div>
}
