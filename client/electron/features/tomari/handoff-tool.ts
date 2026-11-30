// 「相談に渡す」 for とまり's AI (とまり design 2026-11-30 §3-1, §3-4, N6, piece T7): `tomari_hand_off`. Rides on the
// turn's record token, made per turn with what the turn knows (`turn.ts`, `NarrowedTurnContext`), as 「伝える」 is.
//
// - Only in a turn of the member's own words (T4's marks): an app line, a resume or a re-delivery hands nothing on, so
//   work is never started without the member's request.
// - One per turn: the turn is the member's one request; a second call in it gives the first one's answer, never a second
//   consultation (and the queue gives the same request id the same one, `handoff.ts`).
// - For the person the turn is for: the handle is taken when the turn's tools are made (`forSignedIn`), never later.
// - The AI chooses only words (title, first message) and the folder the work writes in; whether and when it starts is
//   the app's (`handoff.ts`), and the handed consultation gets the first message as the app's words.
import { randomUUID } from 'crypto'
import { z } from 'zod'
import type { ExtraRecordTools, RecordToolDescriptor, RecordToolProvider } from '../../records/tools'
import type { NarrowedTurnContext } from '../chat/narrowed-turn'
import { TOMARI_HANDOFF_LIMITS, tomariHandoffFolder } from '../../../shared/tomari-handoff'
import type { TomariHandoffs } from './handoff'
import type { TomariStore } from './store'

export const TOMARI_HAND_OFF_TOOL = 'tomari_hand_off'

export interface TomariHandoffToolDeps {
  store: Pick<TomariStore, 'forSignedIn'>
  handoffs: Pick<TomariHandoffs, 'handOff'>
  /** とまり is shown to the member in this company (T10's gate): nothing is handed off otherwise. */
  shown: (companyId: string) => Promise<boolean>
  newId?: () => string
}

const json = (v: unknown) => JSON.stringify(v)

export function createTomariHandoffTool(deps: TomariHandoffToolDeps, companyId: string, turn: Pick<NarrowedTurnContext, 'ownWords'>): ExtraRecordTools {
  // Taken now, when the turn starts: the turn writes for this person only.
  const handle = deps.store.forSignedIn(companyId)
  let answered: string | null = null
  const schema = z.object({
    title: z.string().trim().min(1).max(TOMARI_HANDOFF_LIMITS.titleChars).describe('新しい相談の名前 / the new consultation\'s title'),
    message: z.string().trim().min(1).max(TOMARI_HANDOFF_LIMITS.messageChars)
      .describe('新しい相談の最初の文：メンバーの元の言葉と、分かっていること / its first message: the member\'s own words and what you know'),
    folder: z.string().max(TOMARI_HANDOFF_LIMITS.folderChars).nullable()
      .describe('作業でファイルを書くフォルダ（会社フォルダからのパス、"" は会社フォルダ全体）。ファイルを書かないなら null / the company folder the work writes in ("" = all of it), null when it writes no files'),
  }).strict()
  const spec: RecordToolDescriptor = {
    name: TOMARI_HAND_OFF_TOOL, readOnly: false,
    display: { label: '相談に渡しました', running: '相談に渡しています' },
    schema,
    description: 'ファイル・調べもの・Skill・ブラウザ操作の仕事を、ふつうの相談に渡して裏で始める（1回の頼みに1つ）。始める時はアプリが決める。\n' +
      'Hand file work, research, Skills or browser work to an ordinary consultation started in the background (one per request). The app decides when it starts.',
  }
  return {
    specs: [spec],
    instructions: '\n資料・調べもの・Skill・ブラウザ操作の頼みは tomari_hand_off で相談に渡す。',
    async execute(name, input) {
      if (name !== spec.name) return json({ error: 'この道具はありません。' })
      if (answered) return answered
      const parsed = schema.safeParse(input ?? {})
      const folder = parsed.success ? tomariHandoffFolder(parsed.data.folder) : undefined
      if (!parsed.success || folder === undefined) return json({ error: '入力が正しくありません。' })
      if (!handle) return json({ error: 'とまりの記録を読めませんでした。' })
      if (!turn.ownWords) return json({ error: 'メンバーが頼んだときだけ相談に渡せます。' })
      if (!(await deps.shown(companyId).catch(() => false))) return json({ error: 'いまは相談に渡せません。' })
      // Asked again while the gate was read: still one per turn.
      if (answered) return answered
      const requestId = (deps.newId ?? randomUUID)()
      const result = deps.handoffs.handOff(handle, { requestId, title: parsed.data.title, message: parsed.data.message, folder })
      if (!result.ok) return json({ error: result.error })
      answered = json({ handed: true, requestId, state: result.waiting ? 'ほかの相談が終わってから始めます' : '始めました' })
      return answered
    },
  }
}

/** 「相談に渡す」 for とまり's turn (`turn.ts`): made when the turn's tools are, with what the turn knows. */
export function tomariHandoffTool(deps: TomariHandoffToolDeps, companyId: string, turn: NarrowedTurnContext): RecordToolProvider {
  return () => Promise.resolve(createTomariHandoffTool(deps, companyId, turn))
}
