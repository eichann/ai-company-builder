// 「仕事の説明」の小さな入口 (client/shared/work-story-offer.ts): the small button under a reply, and the always-there
// button beside the composer. Both only send the fixed words as the member's message in this consultation; nothing is
// written or started by the press itself. The chat composes the actions in (whether the company has the feature on, and
// the conversation's ordinary send), so this module never reaches the chat or the server.
import { memo, useContext, useState } from 'react'
import { Button } from '../../shared/ui/primitives'
import { WORK_STORY_OFFER_START_MESSAGE, type WorkStoryOfferCardRef } from '../../../shared/work-story-offer'
import { WorkStoryOfferContext } from './offer-context'

const SMALL_GHOST = 'shrink-0'

/** The one small button under a reply. Not a primary action; pressing it twice sends nothing twice. */
export const WorkStoryOfferCard = memo(function WorkStoryOfferCard({ card }: { card: WorkStoryOfferCardRef }) {
  void card
  const actions = useContext(WorkStoryOfferContext)
  const [state, setState] = useState<'ready' | 'sending' | 'sent'>('ready')
  if (!actions.enabled || !actions.say) return null
  const press = () => {
    if (state !== 'ready' || !actions.say) return
    setState('sending')
    void actions.say(WORK_STORY_OFFER_START_MESSAGE)
      .then(ok => setState(ok ? 'sent' : 'ready'))
      .catch(() => setState('ready'))
  }
  return (
    <div className="my-1 flex" data-work-story-offer>
      <Button size="sm" variant="ghost" className={SMALL_GHOST} disabled={state !== 'ready'} onClick={press}>
        {state === 'sent' ? '相談に送りました' : state === 'sending' ? '送っています…' : 'この仕事を説明する'}
      </Button>
    </div>
  )
})

/** The always-there small button beside the composer. Not a primary action; it only puts the fixed words through the ordinary send. */
export function WorkStoryComposerButton({ disabled, onPress }: { disabled?: boolean; onPress: () => void }) {
  return <Button size="sm" variant="ghost" className={SMALL_GHOST} disabled={disabled} onClick={onPress}>仕事を説明する</Button>
}
