// 「仕事の説明」の小さな提案ボタン (client/shared/work-story-offer.ts). When the member speaks of their own work as a
// bother, the AI reads the declined works and may put one small button under its reply. The app — never the AI — keeps
// those works on this PC. Nothing here calls the ACB server; the note's short names and days go only to this turn's AI. The provider is handed in by the
// composition root both for とまり and for an ordinary consultation; a read-only turn, a handed consultation and an
// unattended run never get it.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { appCardPart, type AppCardSink } from '../../../shared/app-card'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'
import {
  WORK_STORY_OFFER_CARD, WORK_STORY_OFFER_NAME_MAX, workStoryOfferDay, workStoryOfferName,
  type WorkStoryOfferDeclined,
} from '../../../shared/work-story-offer'
import type { RecordToolDescriptor, RecordToolProvider } from '../../records/tools'
import type { WorkStoryOfferStore } from './offer-store'

export const WORK_STORY_OFFER_TOOL = 'work_story_offer'

const SPEC: RecordToolDescriptor = {
  name: WORK_STORY_OFFER_TOOL, readOnly: false,
  display: recordToolDisplay(WORK_STORY_OFFER_TOOL),
  schema: z.object({
    do: z.enum(['read', 'offer', 'declined']).describe('read: 断った仕事を読む。offer: 小さなボタンを出す。declined: 本人が断った仕事を控える'),
    work: z.string().min(1).max(WORK_STORY_OFFER_NAME_MAX * 2).optional().describe('offer / declined の時だけ、その仕事の短い名前（本人の文の全文は入れない）'),
  }).strict(),
  description: '本人が自分の仕事を「面倒」「毎回」「手間」などと話した時に、「仕事の説明」を始める小さなボタンを返事の下に出す。まず read で前に断った仕事（短い名前と日付）を読み、同じ仕事だと思う時は出さない。出す時は offer に短い仕事名を渡す。ボタンは文章ではないので、勧める1行を自分で書かない。本人が断った時は declined と短い名前で控える。サーバーには何も送らない。\n' +
    'Offer one small button that starts a work story when the member calls their own work bothersome or repetitive. Read earlier refusals first; you judge whether the work is the same. Never write your own promotional sentence. Record a refusal with `declined`. Nothing reaches the server.',
}

export const WORK_STORY_OFFER_INSTRUCTIONS = '\n本人が自分の仕事を「面倒」「毎回」「手間」「繰り返し」と話した時だけ、返事を書く前に work_story_offer を do: read で呼び、前に断った仕事と比べる。同じ仕事だと思う時は出さない（同じ仕事かはあなたが決める）。出してよいと思う時は do: offer に短い仕事名を渡す。すると返事の下に小さなボタンが1つ出る。勧める文章や同じ意味の1行を自分で書かない。回数の上限はないが、同じ仕事で繰り返し出さない。ほかの人の仕事や、手間と話していない仕事には使わない。本人が断ったら、do: declined に短い仕事名を渡して控える。ボタンが押されて「仕事の説明」を作りたいという文が来たら、この番にある work_story_write で書き始める。'

export interface WorkStoryOfferToolDeps {
  store: Pick<WorkStoryOfferStore, 'forSignedIn'>
  /** Whether the company turned 「仕事の説明」 on, decided by the composition root from the record tools' turn. */
  workStoriesOn: (turn: { features: { workStories: boolean } } | undefined) => boolean
  now?: () => number
  newId?: () => string
}

/** What the provider needs of the turn it is made for. */
export interface WorkStoryOfferTurnPlace {
  conversationId?: string | null
  onAppCard?: AppCardSink
}

export type WorkStoryOfferProviderFactory = (companyId: string, place: WorkStoryOfferTurnPlace) => RecordToolProvider

const declinedJson = (declined: readonly WorkStoryOfferDeclined[]) => declined.map(({ name, day }) => ({ name: outsideValue(name), day }))

export function workStoryOfferProvider(deps: WorkStoryOfferToolDeps): WorkStoryOfferProviderFactory {
  const now = deps.now ?? (() => Date.now())
  const newId = deps.newId ?? randomUUID
  return (companyId, place) => (access, _signal, turn) => {
    const onAppCard = place.onAppCard
    // The work-story tools' own shape (tools.ts): not in a run, writing needs an act token, and without the reply's card
    // place there is no button to offer — so no tool or instructions either.
    if (access.boundToRun === true || access.scope !== 'act' || !onAppCard || !deps.workStoriesOn(turn)) return Promise.resolve(null)
    // Bound once, as the turn's tools are made: a sign-in change in the middle never becomes another account's note here.
    const handle = deps.store.forSignedIn(companyId)
    if (!handle) return Promise.resolve(null)
    let offered = false
    return Promise.resolve({
      specs: [SPEC],
      instructions: WORK_STORY_OFFER_INSTRUCTIONS,
      async execute(name, raw) {
        if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
        const parsed = SPEC.schema.safeParse(raw ?? {})
        if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。', code: 'BAD_INPUT' })
        const input = parsed.data as { do: 'read' | 'offer' | 'declined'; work?: string }
        const note = handle.read()
        if (!note) return JSON.stringify({ error: '控えを確かめられないので、このボタンは出さないでください。', code: 'NOTE_UNREADABLE' })
        if (input.do === 'read') return JSON.stringify({ outsideNote: OUTSIDE_VALUE_NOTE, declined: declinedJson(note.declined) })
        const work = workStoryOfferName(input.work)
        if (!work) return JSON.stringify({ error: '短い仕事名を渡してください。', code: 'BAD_INPUT' })
        if (input.do === 'declined') {
          const written = handle.decline(work, workStoryOfferDay(now()))
          return written
            ? JSON.stringify({ noted: true })
            : JSON.stringify({ error: '断った仕事を控えられませんでした。', code: 'NOTE_UNWRITABLE' })
        }
        // Exact sameness is a fact the app can check even when the AI skips read; resemblance stays the AI's call.
        if (input.do === 'offer' && note.declined.some(entry => entry.name === work)) return JSON.stringify({ offered: false, code: 'DECLINED_WORK' })
        if (!offered) {
          onAppCard(appCardPart(WORK_STORY_OFFER_CARD, {
            id: `wso-${newId()}`, companyId, conversationId: place.conversationId ?? null, at: new Date(now()).toISOString(),
          }))
          offered = true
        }
        return JSON.stringify({ offered: true })
      },
    })
  }
}
