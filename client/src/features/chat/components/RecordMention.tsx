import { useAppStore } from '../../../stores/appStore'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { recordMentionWords, useRecordMention } from '../recordMentions'

export { UNSEEN_RECORD_TEXT } from '../recordMentions'

/**
 * A record the AI named in a reply (`[件名](acb-record:<id>)`, client/shared/record-mentions.ts): its title now, from the
 * server, as a link that opens it like the other 「見る」 (`record.open`); the AI's words in the brackets are never shown.
 * Where nothing opens a record (a consultation's own window) the title is plain text.
 */
export function RecordMention({ recordId }: { recordId: string | null }) {
  const companyId = useAppStore(s => s.currentCompany?.id)
  const look = useRecordMention(companyId, recordId)
  const canOpen = useCommandAvailable('record.open')
  if (look.kind === 'unseen' || recordId === null) return <span data-record-mention="unseen" className="text-text-muted">{recordMentionWords({ kind: 'unseen' })}</span>
  if (look.kind === 'pending') return <span data-record-mention="pending" className="text-text-muted">{recordMentionWords(look)}</span>
  if (!canOpen) return <span data-record-mention="record">{recordMentionWords(look)}</span>
  return (
    <button type="button" data-record-mention="record" onClick={() => void runCommand('record.open', { recordId })}
      className="inline text-left text-link underline underline-offset-2 hover:text-link-hover">
      {recordMentionWords(look)}
    </button>
  )
}
