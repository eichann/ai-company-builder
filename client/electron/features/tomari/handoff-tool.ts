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
// - About a 件 (`recordId`, memo 62): a consultation of that 件 already on this PC is used, never a second one — nothing
//   is started and the answer names it (the words go there through 「伝える」, the chat draws the link); with none, the
//   new consultation takes the record as its main topic, so the next 「この件を相談する」 finds it. The record is read
//   with the turn's token: one the member cannot read now is the same as none given.
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import type { ChatSessionSummary } from '../../../shared/chat-history'
import { originLineage } from '../../../shared/record-lineage'
import type { RecordTurnAccess } from '../../records/api'
import type { ExtraRecordTools, RecordToolDescriptor, RecordToolProvider } from '../../records/tools'
import { consultationsOfMatter, readForLineage, TOMARI_CANNOT_LOOK_NOW } from './consultations-tool'
import type { NarrowedTurnContext } from '../chat/narrowed-turn'
import { TOMARI_HANDOFF_LIMITS, tomariHandoffFolder } from '../../../shared/tomari-handoff'
import type { TomariHandoffs } from './handoff'
import type { TomariStore } from './store'

export const TOMARI_HAND_OFF_TOOL = 'tomari_hand_off'

export interface TomariHandoffToolDeps {
  store: Pick<TomariStore, 'forSignedIn'>
  handoffs: Pick<TomariHandoffs, 'handOff' | 'followingAbout'>
  /** とまり is shown to the member in this company (T10's gate): nothing is handed off otherwise. */
  shown: (companyId: string) => Promise<boolean>
  /** This company's consultations on this PC (memo 62: a 件's consultation is used, not a second one). Absent: none known. */
  summaries?: (companyId: string) => readonly ChatSessionSummary[]
  newId?: () => string
}

const json = (v: unknown) => JSON.stringify(v)

export function createTomariHandoffTool(deps: TomariHandoffToolDeps, companyId: string, turn: Pick<NarrowedTurnContext, 'ownWords'>, access?: RecordTurnAccess, signal?: AbortSignal): ExtraRecordTools {
  // Taken now, when the turn starts: the turn writes for this person only.
  const handle = deps.store.forSignedIn(companyId)
  let answered: string | null = null
  // The 件's consultations, the record read with the turn's token (null: not readable now, or no list to look in).
  // `unknown`: a read failed and nothing was found — the 件 could not be checked.
  async function matterOf(recordId: string, turnAccess: RecordTurnAccess): Promise<{ found: ChatSessionSummary[]; handed?: string } | 'unknown' | null> {
    const lineage = await originLineage(recordId, id => readForLineage(turnAccess, id, signal))
    if (lineage.ids.length === 0) return lineage.failed ? 'unknown' : null
    // Handed on already and not in the history yet (waiting for a slot, just started): that one.
    const handed = handle ? deps.handoffs.followingAbout(handle, lineage.ids) : null
    if (handed) return { found: [], handed }
    let summaries: readonly ChatSessionSummary[]
    try { summaries = deps.summaries?.(companyId) ?? [] } catch { return 'unknown' }
    const found = consultationsOfMatter(summaries, recordId, lineage.ids)
    return found.length === 0 && lineage.failed ? 'unknown' : { found }
  }
  const schema = z.object({
    title: z.string().trim().min(1).max(TOMARI_HANDOFF_LIMITS.titleChars).describe('新しい相談の名前 / the new consultation\'s title'),
    message: z.string().trim().min(1).max(TOMARI_HANDOFF_LIMITS.messageChars)
      .describe('新しい相談の最初の文：メンバーの元の言葉と、分かっていること / its first message: the member\'s own words and what you know'),
    folder: z.string().max(TOMARI_HANDOFF_LIMITS.folderChars).nullable()
      .describe('作業でファイルを書くフォルダ（会社フォルダからのパス、"" は会社フォルダ全体）。ファイルを書かないなら null / the company folder the work writes in ("" = all of it), null when it writes no files'),
    recordId: z.string().regex(RECORD_ID_RE).optional()
      .describe('その仕事がある件（記録）についてなら、その記録の id。その件の相談がすでにあれば新しく作らず、それを返す / the record the work is about: an existing consultation of that matter is returned instead of starting another'),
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
      const matter = parsed.data.recordId && access ? await matterOf(parsed.data.recordId, access) : null
      if (answered) return answered
      // Not known whether the 件 has a consultation: nothing is started rather than one tied to nothing (a second one).
      if (matter === 'unknown') return json({ error: TOMARI_CANNOT_LOOK_NOW })
      if (matter?.handed) {
        answered = json({ handed: false, requestId: matter.handed, reason: 'この件はもう相談に渡してあります（始まるのを待っているか、始めたところです）。新しく渡しません。' })
        return answered
      }
      if (matter && matter.found.length > 0) {
        answered = json({
          handed: false, outsideNote: OUTSIDE_VALUE_NOTE,
          reason: 'この件の相談がすでにあります。新しく作らず、tomari_relay_tell でその相談に伝えるか、その相談を開くよう伝えてください。',
          consultations: matter.found.map(s => ({ id: s.id, title: outsideValue(s.title), updatedAt: s.updatedAt })),
        })
        return answered
      }
      const requestId = (deps.newId ?? randomUUID)()
      const result = deps.handoffs.handOff(handle, {
        requestId, title: parsed.data.title, message: parsed.data.message, folder,
        ...(matter && parsed.data.recordId ? { topicRecordId: parsed.data.recordId } : {}),
      })
      if (!result.ok) return json({ error: result.error })
      answered = json({ handed: true, requestId, state: result.waiting ? 'ほかの相談が終わってから始めます' : '始めました' })
      return answered
    },
  }
}

/** 「相談に渡す」 for とまり's turn (`turn.ts`): made when the turn's tools are, with what the turn knows. */
export function tomariHandoffTool(deps: TomariHandoffToolDeps, companyId: string, turn: NarrowedTurnContext): RecordToolProvider {
  return (access, signal) => Promise.resolve(createTomariHandoffTool(deps, companyId, turn, access, signal))
}
