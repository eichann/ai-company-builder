// 「あの件どうなった？」 for とまり's AI (owner decision 2026-12-02, memo 62): `tomari_consultations_about`, read only. とまり
// does not follow every consultation; asked about a 件, it finds the record (records_find / records_get) and then the
// member's consultation of that 件 with this tool, and answers with it — the chat draws the answer as a link that opens
// it (`consultation-reference.ts`). Rides on the turn's record token, handed in with とまり's turn only (`turn.ts` `reads`).
//
// - 「同じ件」 is `record-lineage.ts` (origin links only), read with the turn's token: the member's permissions now. A
//   record the member cannot read gives the same answer as one with no consultation.
// - The consultations are this company's on this PC (the chat history, as search_consultations and 「伝える」 read them);
//   which one is the 件's is `consultationAbout`'s rule (the record's own first, else a lineage record as main topic).
// - Writes nothing, starts nothing. Titles are outside values.
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import type { RecordDetail } from '../../../../shared/types/records'
import type { ChatSessionSummary } from '../../../shared/chat-history'
import { originLineage } from '../../../shared/record-lineage'
import { consultationAbout } from '../../../shared/task-consult'
import { RecordsApiError, type RecordTurnAccess } from '../../records/api'
import type { ExtraRecordTools, RecordToolDescriptor, RecordToolProvider } from '../../records/tools'

export const TOMARI_CONSULTATIONS_TOOL = 'tomari_consultations_about'
/** Consultations handed per call (the first is the 件's). */
export const TOMARI_CONSULTATIONS_MAX = 5

export interface TomariConsultationsDeps {
  /** This company's consultations on this PC (no message bodies); throws or [] when they cannot be read. */
  summaries: (companyId: string) => readonly ChatSessionSummary[]
  /** Read once before the list is asked (the consultations put away: their index). Fails → the tool says it cannot look now. */
  summariesReady?: (companyId: string) => Promise<void>
}

const json = (v: unknown) => JSON.stringify(v)

/** The server's answers that mean "no such record for this member" (missing, not allowed, records off): nothing there. */
const NOT_THERE = new Set(['RECORD_NOT_FOUND', 'RECORDS_DISABLED', 'HTTP_404', 'HTTP_403'])
export const TOMARI_CANNOT_LOOK_NOW = 'いまは調べられません。少し待ってから、もう一度ためしてください。'

/**
 * One record read with the turn's token for 「同じ件」: null only when the server says it is not there for this member;
 * anything else (offline, a server error, the turn ended) throws, so the lineage says it does not know (`failed`).
 */
export async function readForLineage(access: RecordTurnAccess, id: string, signal?: AbortSignal): Promise<RecordDetail | null> {
  try {
    return ((await access.call('GET', `/item/${encodeURIComponent(id)}`, undefined, signal)) as RecordDetail | undefined) ?? null
  } catch (error) {
    if (error instanceof RecordsApiError && NOT_THERE.has(error.code)) return null
    throw error
  }
}

/** The 件's consultations, the one 「この件を相談する」 would open first, then the others about the same 件 (newest first). */
export function consultationsOfMatter(summaries: readonly ChatSessionSummary[], recordId: string, sameMatter: readonly string[]): ChatSessionSummary[] {
  const first = consultationAbout(summaries, recordId, sameMatter)
  if (!first) return []
  const matter = new Set([recordId, ...sameMatter])
  const others = summaries
    .filter(s => s.id !== first && ((s.topicRecordId && matter.has(s.topicRecordId)) || s.links?.some(l => l.kind === 'record' && l.id === recordId)))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  return [summaries.find(s => s.id === first)!, ...others].slice(0, TOMARI_CONSULTATIONS_MAX)
}

export function createTomariConsultationsTool(deps: TomariConsultationsDeps, companyId: string, access: RecordTurnAccess, signal?: AbortSignal): ExtraRecordTools {
  const schema = z.object({
    recordId: z.string().regex(RECORD_ID_RE).describe('件の記録の id（records_find / records_get で見つけたもの） / the record id of the matter'),
  }).strict()
  const spec: RecordToolDescriptor = {
    name: TOMARI_CONSULTATIONS_TOOL, readOnly: true, pureRead: true,
    display: { label: 'この件の相談を探しました', running: 'この件の相談を探しています', many: 'この件の相談を {n} 回探しました' },
    schema,
    description: 'ある件（記録）について、メンバーがこの PC でしている相談を探す。同じ件＝その記録の出どころでつながる記録（来た連絡→返事のお願い→やること、会議→そこからのやること）。最初のものが「この件を相談する」で開く相談。\n' +
      'Find the member\'s consultations (on this PC) about a matter: the record and the records its origin links connect it to. The first one is what 「この件を相談する」 opens.',
  }
  return {
    specs: [spec],
    instructions: '\n「あの件どうなった？」と聞かれたら、records_find などで件の記録を見つけ、tomari_consultations_about でその件の相談を探して、その相談の様子を答える（相談へのリンクは画面に出る）。頼んだことは tomari_requests_list。',
    async execute(name, input) {
      if (name !== spec.name) return json({ error: 'この道具はありません。' })
      const parsed = schema.safeParse(input ?? {})
      if (!parsed.success) return json({ error: '入力が正しくありません。' })
      const recordId = parsed.data.recordId
      const lineage = await originLineage(recordId, id => readForLineage(access, id, signal))
      // Could not ask (offline, the server's error): said so, never taken for "nothing there".
      if (lineage.ids.length === 0 && lineage.failed) return json({ error: TOMARI_CANNOT_LOOK_NOW })
      // Not readable now: the same answer as nothing found.
      if (lineage.ids.length === 0) return json({ outsideNote: OUTSIDE_VALUE_NOTE, consultations: [] })
      let summaries: readonly ChatSessionSummary[] = []
      try { await deps.summariesReady?.(companyId); summaries = deps.summaries(companyId) } catch { return json({ error: '相談の一覧を読めませんでした。' }) }
      const found = consultationsOfMatter(summaries, recordId, lineage.ids)
      return json({
        outsideNote: OUTSIDE_VALUE_NOTE,
        consultations: found.map(s => ({
          id: s.id, title: outsideValue(s.title), updatedAt: s.updatedAt,
          about: s.topicRecordId === recordId || s.links?.some(l => l.kind === 'record' && l.id === recordId) ? 'this-record' : 'same-matter',
        })),
        ...(lineage.complete ? {} : { incomplete: true }),
      })
    },
  }
}

/** The provider of 「この件の相談」 for とまり's turn (`turn.ts` `reads`), on the turn's record token. */
export function tomariConsultationsProvider(deps: TomariConsultationsDeps): (companyId: string) => RecordToolProvider {
  return companyId => (access, signal) => Promise.resolve(createTomariConsultationsTool(deps, companyId, access, signal))
}
