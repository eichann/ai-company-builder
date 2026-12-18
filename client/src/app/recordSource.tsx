// The task card's source slot (tasks-ui.md, RecordSourcePanel): what a connector shows for a record
// — the original mail or Slack thread and the reply draft. The tasks feature never imports the
// feature that draws it, so the screen composes it here; null keeps the slot hidden.
import type { ReactNode } from 'react'
import type { RecordViewSummary } from '../../shared/record-views'
import { RecordContactReply, type RenderContactReply } from '../features/inbox/components/RecordContactReply'

export type { RenderContactReply }
// lane A ▼
import { PreparedMailCard } from '../features/chat/components/PreparedMailCard'
import { RecordThreadPanel } from '../features/threads/components/RecordThreadPanel'
// lane A ▲

/** Types whose record can come from outside, or link the 連絡 it came from (outbound-mail.md "Replies"). */
const FROM_OUTSIDE = new Set(['interaction', 'reply_request', 'task'])
/** The 連絡 and its 返事のお願い: 「連絡」1枚's reply box under the thread, when that card would show it (inbox.md). */
const CONTACT_PARTS = new Set(['interaction', 'reply_request'])

/** `renderContactReply`: AppShell's reply box (the inbox's 「連絡」1枚 draws the same one); absent, no box. */
export function renderRecordSource(companyId: string, record: RecordViewSummary, renderContactReply?: RenderContactReply): ReactNode {
  // Lanes (ipc-and-main-process.md "Lane markers"): return your feature's part right under your lane's ▼.
  // lane A ▼
  if (FROM_OUTSIDE.has(record.type)) {
    const thread = (inBox: string | null) => <RecordThreadPanel key={record.id} companyId={companyId} recordId={record.id} inBox={inBox}
      renderReply={draftId => <PreparedMailCard key={draftId} companyId={companyId} messageId={draftId} />} />
    if (!renderContactReply || !CONTACT_PARTS.has(record.type)) return thread(null)
    return <RecordContactReply key={record.id} companyId={companyId} recordId={record.id} stamp={record.updatedAt} renderThread={thread} renderReply={renderContactReply} />
  }
  // lane A ▲
  // lane B ▼
  // lane B ▲
  // lane C ▼
  // lane C ▲
  return null
}
