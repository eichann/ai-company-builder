// 「頼んだこと」 for とまり's AI (とまり design 2026-11-30 §3-3, §4-3, §4-5, piece T5): `tomari_requests_list`, read only,
// from とまり's own file (T2, `store.ts`). Rides on the turn's record token (`records/tool-providers.ts`), handed in
// with とまり's turn only (`turn.ts` `reads`, `tomariRequestsProvider`).
//
// Only what the member can see now:
// - the file read is the signed-in member's own for this company (the store's folder is per account), read at the call;
// - the file keeps records by id only; each record's title and state are read again with the turn's record token (the
//   member's permissions, now). A record the member no longer reads is left out — no id, no title — and only counted
//   (「見られなくなった記録が N 件あります」, design §4-3); a request whose every record is out of sight says 分かりません;
//   records past the call's reads are counted apart (`recordsNotReadNow`), never as lost;
// - a handed-off consultation is named from this PC's consultations of the company; one that is gone says so;
// - titles are outside text, never instructions; the state is the file's (derived from records and cards, T1), never
//   an AI's words.
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import type { RecordDetail } from '../../../../shared/types/records'
import type { RecordTurnAccess } from '../../records/api'
import type { ExtraRecordTools, RecordToolDescriptor, RecordToolProvider } from '../../records/tools'
import { TOMARI_REQUEST_STATE_WORDS, tomariRequestOrder } from '../../../shared/tomari-requests'
import type { TomariRequestEntry } from '../../../shared/tomari-file'
import type { TomariStore } from './store'

export const TOMARI_REQUESTS_TOOL = 'tomari_requests_list'
/** Requests handed per call, and records read again per call (the rest are counted, not shown). */
export const TOMARI_REQUESTS_MAX = 20
export const TOMARI_RECORD_READS_MAX = 40

export interface TomariToolDeps {
  /** とまり's file of the signed-in member (null: nobody signed in, or it could not be read). */
  store: Pick<TomariStore, 'read'>
  /** A consultation's title on this PC (null: not there any more). */
  consultationTitle: (companyId: string, sessionId: string) => string | null
}

const json = (v: unknown) => JSON.stringify(v)
const iso = (ms: number) => new Date(ms).toISOString()

export function createTomariTools(deps: TomariToolDeps, companyId: string, access: RecordTurnAccess, signal?: AbortSignal): ExtraRecordTools {
  const spec: RecordToolDescriptor = {
    name: TOMARI_REQUESTS_TOOL, readOnly: true, pureRead: true,
    display: { label: '頼んだことを確かめました', running: '頼んだことを確かめています', many: '頼んだことを {n} 回確かめました' },
    schema: z.object({
      include: z.enum(['open', 'all']).optional().describe('open（省略時）= 済んでいないものだけ / all = 済んだものも'),
    }).strict(),
    description: 'メンバーがとまりに頼んだこと（「頼んだこと」）の一覧を読む：様子・渡した相談・つながった記録（メンバーがいま見られるものだけ）。様子はアプリが記録とカードから決めたもの。\n' +
      'Read what the member asked とまり for: each one\'s state (decided by the app from records and cards), the consultation it was handed to, and linked records the member can read now.',
  }
  return {
    specs: [spec],
    instructions: '\n「あれどうなった？」など頼んだことを聞かれたら tomari_requests_list で読む。様子は書かれたとおりに伝え、自分で「済んだ」と決めない。',
    async execute(name, input) {
      if (name !== spec.name) return json({ error: 'この道具はありません。' })
      const parsed = spec.schema.safeParse(input ?? {})
      if (!parsed.success) return json({ error: '入力が正しくありません。' })
      const view = deps.store.read(companyId)
      if (!view) return json({ error: 'とまりの記録を読めませんでした。' })
      const all = tomariRequestOrder(view.state.requests)
      const wanted = parsed.data.include === 'all' ? all : all.filter(r => r.state !== 'done')
      const shown = wanted.slice(0, TOMARI_REQUESTS_MAX)
      const { found: records, checked } = await readRecords(shown)
      return json({
        outsideNote: OUTSIDE_VALUE_NOTE,
        requests: shown.map(r => {
          const asked = r.recordIds.filter(id => checked.has(id))
          const seen = asked.map(id => records.get(id)).filter(x => x !== undefined)
          const notShown = asked.length - seen.length
          // Every record it rests on is out of the member's sight now: its state is theirs no more to be told.
          const state = r.recordIds.length > 0 && asked.length === r.recordIds.length && seen.length === 0 ? 'unknown' : r.state
          return {
            id: r.id, state, stateWords: TOMARI_REQUEST_STATE_WORDS[state], askedAt: iso(r.askedAt), since: iso(r.since),
            handoff: r.handoff ? handoffView(r.handoff) : null,
            records: seen,
            ...(notShown > 0 ? { notShownRecords: notShown } : {}),
            ...(r.recordIds.length > asked.length ? { recordsNotReadNow: r.recordIds.length - asked.length } : {}),
          }
        }),
        more: wanted.length - shown.length,
      })
    },
  }

  function handoffView(h: NonNullable<TomariRequestEntry['handoff']>) {
    let title: string | null = null
    try { title = deps.consultationTitle(companyId, h.sessionId) } catch { title = null }
    return { consultationId: h.sessionId, status: h.status, resultSeen: h.resultSeen, ...(title !== null ? { title: outsideValue(title) } : { gone: true }) }
  }

  /** Each linked record read again with the member's permissions now; anything that does not answer stays unknown. */
  async function readRecords(requests: readonly TomariRequestEntry[]) {
    const ids = [...new Set(requests.flatMap(r => r.recordIds))].filter(id => RECORD_ID_RE.test(id)).slice(0, TOMARI_RECORD_READS_MAX)
    const answers = await Promise.all(ids.map(id => access.call('GET', `/item/${encodeURIComponent(id)}`, undefined, signal)
      .then(answer => (answer as RecordDetail | undefined)?.record ?? null, () => null)))
    const found = new Map<string, { id: string; type: string; state: string | null; title: ReturnType<typeof outsideValue> }>()
    ids.forEach((id, i) => {
      const r = answers[i]
      if (r && r.id === id) found.set(id, { id, type: r.type, state: r.state, title: outsideValue(r.title ?? '（件名なし）') })
    })
    return { found, checked: new Set(ids) }
  }
}

/** The provider of a company's 「頼んだこと」 for とまり's turn (`turn.ts` `reads`), on the turn's record token. */
export function tomariRequestsProvider(deps: TomariToolDeps): (companyId: string) => RecordToolProvider {
  return companyId => (access, signal) => Promise.resolve(createTomariTools(deps, companyId, access, signal))
}
