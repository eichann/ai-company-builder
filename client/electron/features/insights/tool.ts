// 気づき for とまり's AI (とまり design 2026-11-30 §4-5, piece T5): `insights_list`, read only. Rides on the turn's record
// token (`records/tool-providers.ts`), handed in only with とまり's turn (`features/tomari/turn.ts` `reads`).
//
// Only what the member can see now:
// - the list is the watch's answer for the member's own session (`watch.ts`), read again when older than a minute
//   (`refreshNow`); an answer kept from before the server went out of reach (`unreached`) or never checked gives no
//   items at all — what was seen then is not said to hold now;
// - each item's record is read again with the turn's record token (the member's permissions, now): one the member no
//   longer reads (or that cannot be read) is left out, counted only;
// - its words (a title, a name) are outside text, never instructions.
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import type { RecordTurnAccess } from '../../records/api'
import type { ExtraRecordTools, RecordToolDescriptor, RecordToolProvider } from '../../records/tools'
import type { InsightsState } from '../../../shared/insights'

export const INSIGHTS_LIST_TOOL = 'insights_list'
/** Items confirmed and handed per call (the head's cards come first in the server's order). */
export const INSIGHTS_LIST_MAX = 20

export interface InsightsToolDeps {
  /** The company's 気づき as main holds it for the member's session, read again when older than a minute (`watch.refreshNow`). */
  insights: (companyId: string) => Promise<InsightsState>
}

const json = (v: unknown) => JSON.stringify(v)

export function createInsightsTool(deps: InsightsToolDeps, companyId: string, access: RecordTurnAccess, signal?: AbortSignal): ExtraRecordTools {
  const spec: RecordToolDescriptor = {
    name: INSIGHTS_LIST_TOOL, readOnly: true, pureRead: true,
    display: { label: '気づきを確かめました', running: '気づきを確かめています', many: '気づきを {n} 回確かめました' },
    schema: z.object({}).strict(),
    description: '「気づき」の一覧を読む：返事が来ていない・頼んだことが引き受けられていないなど、止まったままのもの（メンバーがいま見られる記録だけ）。' +
      'checked が false のときは、いまの様子は確かめられていない（項目は返らない）。\n' +
      'Read 気づき (things left standing: no reply yet, a request not accepted…), only records the member can read now. checked: false = not confirmed now, no items.',
  }
  return {
    specs: [spec],
    instructions: '\n「気づき」を聞かれたら insights_list で読む（毎回の答えの前に読まない）。',
    async execute(name, input) {
      if (name !== spec.name) return json({ error: 'この道具はありません。' })
      if (!spec.schema.safeParse(input ?? {}).success) return json({ error: '入力が正しくありません。' })
      let state: InsightsState
      try { state = await deps.insights(companyId) } catch { return json({ checked: false, why: '気づきを読めませんでした。' }) }
      // The watch answers nothing for a company not on screen, or while the member's switch is off.
      if (!state.available) return json({ checked: false, why: 'いまは気づきを読めません（この会社が画面に出ていないか、設定の「気づきを出す」がオフです）。' })
      if (state.unreached || !state.checkedAt) return json({ checked: false, why: 'サーバーにつながっていないため、いまの様子は確かめられていません。' })
      const head = state.items.filter(item => RECORD_ID_RE.test(item.recordId)).slice(0, INSIGHTS_LIST_MAX)
      // Read again with the member's permissions now; anything that does not answer is left out (fail closed).
      const readable = await Promise.all(head.map(item => access.call('GET', `/item/${encodeURIComponent(item.recordId)}`, undefined, signal).then(() => true, () => false)))
      const items = head.filter((_, i) => readable[i]).map(item => ({
        kind: item.kind, recordId: item.recordId, recordType: item.recordType, since: item.since,
        line: outsideValue(item.words.line), evidence: outsideValue(item.words.evidence),
      }))
      return json({
        checked: true, checkedAt: state.checkedAt, outsideNote: OUTSIDE_VALUE_NOTE, items,
        notShown: head.length - items.length, more: Math.max(0, state.items.length - head.length), waitingForReview: state.pending,
      })
    },
  }
}

/** The provider of a company's 気づき for a turn that reads them (とまり's: features/tomari/turn.ts `reads`). */
export function insightsListProvider(deps: InsightsToolDeps): (companyId: string) => RecordToolProvider {
  return companyId => (access, signal) => Promise.resolve(createInsightsTool(deps, companyId, access, signal))
}
