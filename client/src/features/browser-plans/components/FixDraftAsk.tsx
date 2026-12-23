import { useState } from 'react'
import { Button } from '../../../shared/ui/primitives'
import { DRAFT_FIX_WORDS as W, draftFixMessage } from '../../../../shared/browser-operator-trail'

/**
 * A run of the member's own draft that stopped where the draft can be mended (`fixDraft` on its card): one press hands
 * that to the AI in this consultation — fixed words through the chat's ordinary send (`say`), nothing to the site. Outside
 * a consultation (no `say`) the ask is said instead of a button.
 */
export function FixDraftAsk({ wrote, say }: { wrote: boolean; say?: (text: string) => void }) {
  const [asked, setAsked] = useState(false)
  return (
    <div data-fix-draft className="mt-2">
      <p className="text-small text-text">{W.line}</p>
      {say
        ? (asked
          ? <p role="status" className="mt-1 text-small text-text-muted">{W.asked}</p>
          : <div className="mt-1.5"><Button size="sm" variant="secondary" onClick={() => { setAsked(true); say(draftFixMessage(wrote)) }}>{W.press}</Button></div>)
        : <p className="mt-1 text-small text-text-muted">{W.askHere}</p>}
    </div>
  )
}
