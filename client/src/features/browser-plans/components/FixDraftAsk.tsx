import { useState } from 'react'
import { Button } from '../../../shared/ui/primitives'
import { DRAFT_FIX_WORDS as W, draftFixMessage } from '../../../../shared/browser-operator-trail'

/**
 * A run of the member's own draft that stopped where the draft can be mended (`fixDraft` on its card): one press hands
 * that to the AI in this consultation — fixed words through the chat's ordinary send (`say`), nothing to the site. Outside
 * a consultation (no `say`) the ask is said instead of a button.
 */
export function FixDraftAsk({ say, beside = false }: { say?: (text: string) => void; /** The card asks something else first: not its main button. */ beside?: boolean }) {
  const [asked, setAsked] = useState(false)
  return (
    <div data-fix-draft className="mt-3">
      <p className="text-body text-text">{W.line}</p>
      {say
        ? (asked
          ? <p role="status" className="mt-1 text-small text-text-muted">{W.asked}</p>
          : <div className="mt-1.5"><Button variant={beside ? 'secondary' : 'primary'} onClick={() => { setAsked(true); say(draftFixMessage()) }}>{W.press}</Button></div>)
        : <p className="mt-1 text-small text-text-muted">{W.askHere}</p>}
    </div>
  )
}
