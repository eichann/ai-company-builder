// とまり's one-line offer of 「仕事の説明」 (client/shared/tomari-work-story-line.ts): when the member speaks of their own
// work as a bother, the AI asks this tool before adding the fixed line. The app — never the AI — keeps the once-a-day
// guard and the declined works in とまり's own file on this PC. Nothing here calls the server: the note never leaves it.
// The provider is handed in only for とまり's ordinary turn (`turn.ts`); the read-only summing turn and the consultations
// とまり handed on never get it.
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'
import {
  TOMARI_WORK_STORY_LINE, TOMARI_WORK_STORY_LINE_NAME_MAX, tomariWorkStoryLineDay,
  type TomariWorkStoryLineDeclined,
} from '../../../shared/tomari-work-story-line'
import type { RecordToolDescriptor, RecordToolProvider } from '../../records/tools'
import type { TomariStore } from './store'

export const TOMARI_WORK_STORY_LINE_TOOL = 'tomari_work_story_line'

const SPEC: RecordToolDescriptor = {
  name: TOMARI_WORK_STORY_LINE_TOOL, readOnly: false,
  display: recordToolDisplay(TOMARI_WORK_STORY_LINE_TOOL),
  schema: z.object({
    do: z.enum(['offer', 'declined']).describe('offer: 1行を出してよいか確かめる。declined: 本人が断った仕事を控える'),
    work: z.string().min(1).max(TOMARI_WORK_STORY_LINE_NAME_MAX * 2).optional().describe('declined の時だけ、その仕事の短い名前（本人の文の全文は入れない）'),
  }).strict(),
  description: '本人が自分の仕事を「面倒」「毎回」「手間」などと話した時だけ、「仕事の説明」を勧める1行を出してよいか、アプリの控えで確かめる。offer の答えに line がある時だけ、その文を返事の最後に1行だけそのまま添える。答えの declined は前に断った仕事（短い名前と日付）なので、同じ仕事だと思う時は添えない。本人が断った時は declined と短い名前で控える。サーバーには何も送らない。\n' +
    'Ask before adding the one-line "work story" offer when the member calls their own work bothersome or repetitive. Add only a returned `line`, exactly once; never write your own. `declined` names earlier refusals (short names and dates only); you judge whether the work is the same. Record a refusal with `declined`. Nothing reaches the server.',
}

export const TOMARI_WORK_STORY_LINE_INSTRUCTIONS = '\n本人が自分の仕事を「面倒」「毎回」「手間」「繰り返し」と話した時だけ、返事を書く前に tomari_work_story_line を do: offer で呼ぶ。line がある時だけ、その文を返事の最後に1行だけそのまま添える。line が無い時や、declined に同じ仕事があると思う時は何も添えない（同じ仕事かはあなたが決める）。この1行を自分で作ったり言い換えたりしない。ほかの人の仕事や、手間と話していない仕事には使わない。本人が断ったら、do: declined に短い仕事名を渡して控える。本人が「やる」と言ったら、この番にある work_story_write で書き始める。'

export interface TomariWorkStoryLineToolDeps {
  store: Pick<TomariStore, 'forSignedIn'>
  /** Whether the company turned 「仕事の説明」 on, decided by the composition root from the record tools' turn. */
  workStoriesOn: (turn: { features: { workStories: boolean } } | undefined) => boolean
  now?: () => number
}

const declinedJson = (declined: readonly TomariWorkStoryLineDeclined[]) => declined.map(({ name, day }) => ({ name: outsideValue(name), day }))

export function tomariWorkStoryLineProvider(deps: TomariWorkStoryLineToolDeps): (companyId: string) => RecordToolProvider {
  const now = deps.now ?? (() => Date.now())
  return companyId => (access, _signal, turn) => {
    // The work-story tools' own shape (features/work-stories/tools.ts): not in a run, and writing needs an act token.
    if (access.boundToRun === true || access.scope !== 'act' || !deps.workStoriesOn(turn)) return Promise.resolve(null)
    return Promise.resolve({
      specs: [SPEC],
      instructions: TOMARI_WORK_STORY_LINE_INSTRUCTIONS,
      async execute(name, raw) {
        if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
        const parsed = SPEC.schema.safeParse(raw ?? {})
        if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。', code: 'BAD_INPUT' })
        const input = parsed.data as { do: 'offer' | 'declined'; work?: string }
        const handle = deps.store.forSignedIn(companyId)
        if (!handle) return JSON.stringify({ error: '控えを確かめられないので、この1行は添えないでください。', code: 'NOTE_UNREADABLE' })
        const day = tomariWorkStoryLineDay(now())
        if (input.do === 'declined') {
          if (input.work === undefined) return JSON.stringify({ error: '短い仕事名を渡してください。', code: 'BAD_INPUT' })
          const written = handle.declineWorkStoryLine(input.work, day)
          return written
            ? JSON.stringify({ noted: true })
            : JSON.stringify({ error: '断った仕事を控えられませんでした。', code: 'NOTE_UNWRITABLE' })
        }
        const offer = handle.offerWorkStoryLine(day)
        if (!offer) return JSON.stringify({ error: '控えを確かめられないので、この1行は添えないでください。', code: 'NOTE_UNREADABLE' })
        if (!offer.offered) {
          return JSON.stringify({
            outsideNote: OUTSIDE_VALUE_NOTE, error: '今日はもう出しているので、この1行は添えないでください。', code: 'ALREADY_TODAY', declined: declinedJson(offer.note.declined),
          })
        }
        return JSON.stringify({ outsideNote: OUTSIDE_VALUE_NOTE, line: TOMARI_WORK_STORY_LINE, declined: declinedJson(offer.note.declined) })
      },
    })
  }
}
