import { memo, useRef, useState } from 'react'
import { ChatText } from '@phosphor-icons/react'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { Button } from '../../../shared/ui/primitives'
import { InlineText } from '../../../shared/ui/InlineText'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { NUDGE_TEXT_MAX, NUDGE_TEXT_WORDS as W, type NudgeTextCardRef } from '../../../../shared/nudge-texts'
import { readMemberName, type MemberNamePort } from '../api'

/**
 * 「ひとこと（あなたが貼る）」 (client/shared/nudge-texts.ts): the AI's draft, editable where it is shown; ［コピーする］ writes
 * the member's clipboard and nothing else — ACB sends nothing (D8 stage 1). The colleague's name is read when shown.
 */
export const NudgeTextCard = memo(function NudgeTextCard({ card, port, copy }: { card: NudgeTextCardRef; port?: MemberNamePort; copy?: (text: string) => Promise<void> }) {
  const [text, setText] = useState(card.text)
  const [name, setName] = useState<string | null>(null)
  const [state, setState] = useState<'open' | 'copied' | 'failed'>('open')
  const asked = useRef(false)
  const canOpen = useCommandAvailable('record.open')
  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current || !card.person) return
    asked.current = true
    const person = card.person
    void (port ? readMemberName(card.companyId, person, port) : readMemberName(card.companyId, person))
      .then(r => { if (r.kind === 'name') setName(r.name) }, () => undefined)
  })
  const doCopy = async () => {
    try {
      await (copy ? copy(text) : navigator.clipboard.writeText(text))
      setState('copied')
    } catch {
      setState('failed')
    }
  }
  return (
    <div ref={visibleRef} role="group" aria-label={W.heading(name)} data-nudge-text className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <ChatText size={15} weight="bold" aria-hidden className="text-text-muted" />
        {W.heading(name)}
      </div>
      <p className="mt-1 text-small text-text-muted">{W.lead}</p>
      <div className="mt-2 rounded-control bg-surface-sunken px-2 py-1.5 text-body text-text">
        <InlineText value={text} label={W.edit} fieldLabel={W.field} multiline maxLength={NUDGE_TEXT_MAX}
          onSave={async draft => { if (draft.trim()) { setText(draft); setState('open') } return null }}>
          {text}
        </InlineText>
      </div>
      <p className="mt-1 text-caption font-normal text-text-subtle">{W.editHint}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" onClick={() => void doCopy()}>{W.copy}</Button>
        {canOpen && card.recordId && <Button size="sm" variant="ghost" onClick={() => { void runCommand('record.open', { recordId: card.recordId! }) }}>{W.open}</Button>}
        {state === 'copied' && <span role="status" className="text-small text-success-text">{W.copied}</span>}
        {state === 'failed' && <span role="alert" className="text-small text-danger-text">{W.copyFailed}</span>}
      </div>
    </div>
  )
})
