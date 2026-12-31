/**
 * 「承認を追いかける」: the one writer of a やること's `chase_*` fields (shared/core/chase.ts). One call, safe to repeat: the
 * row's id comes from who asks, the site and the application, so the same application finds its row instead of making a
 * second one. Only the person with their session (no AI, plugin or run; no AI route).
 */
import { CHASE_ACTION, chaseProblem, type ChaseInput } from '../../../shared/core/chase'
import type { LedgerEntry } from '../../../shared/core/record-ledger'
import type { RecordSummary } from '../../../shared/types/records'
import { hashCanonical } from '../../lib/content-hash'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { RECORD_NOT_FOUND, RECORDS_DISABLED } from '../records'
import type { EngineContext } from './context'
import type { creating } from './create'
import { bad, conflict } from './refusals'
import type { ActorInput } from './types'
import { provenance } from './values'


const DIFFERS = { error: 'この番号の申請は、別の画面の読み方ですでに追いかけています。', code: 'CHASE_DIFFERS' } as const

const chaseId = (userId: string, c: ChaseInput) =>
  `task-${hashCanonical(JSON.stringify([userId, new URL(c.page).host, c.number, c.same])).replace(/^sha256:/, '').slice(0, 16)}`

const inputOf = (body: unknown): ChaseInput | null => {
  const b = body as Record<string, unknown> | null
  if (typeof b !== 'object' || b === null) return null
  const { title, number, page, reading, same = null } = b
  if ([title, number, page, reading].some(v => typeof v !== 'string') || (same !== null && typeof same !== 'string')) return null
  return { title, number, page, reading, same } as ChaseInput
}

export function chasing({ clock, open, changed, summaryOf }: EngineContext, create: ReturnType<typeof creating>['create']) {
  return {
    chase(member: Member, actor: ActorInput, body: unknown): Outcome<{ record: RecordSummary; reused?: true }> {
      if (actor.kind !== 'human' || actor.via) return refuse('forbidden', 'この操作は本人が画面から行ってください', { code: 'NOT_ALLOWED' })
      const input = inputOf(body)
      if (!input) return bad('title, number, page, reading (text), same (text or null)')
      const problem = chaseProblem(input)
      if (problem) return bad(problem, 'BAD_CHASE')
      const opened = open(member)
      if (!opened) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const { records, reader } = opened
      const id = chaseId(member.userId, input)

      // Nothing below awaits: two presses at once make one row.
      if (records.find(id) !== null) {
        const row = records.byIds([id])[0]
        // The member's own owner-only row, nothing less: an id that is anything else is no row of theirs.
        if (!row || row.removedAt !== null || row.personalOwner !== member.userId) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
        const kept = JSON.parse(records.states([id])[0]?.fields ?? '{}') as Record<string, unknown>
        if (kept.chase_page !== input.page || kept.chase_reading !== input.reading) return conflict(DIFFERS.error, DIFFERS.code)
        return ok({ record: summaryOf(records, id, reader), reused: true as const })
      }

      const made = create(member, actor, { type: 'task', title: input.title, personal: true, fields: { assignee: member.userId } }, { id }, {
        check: () => null,
        // In the create's own transaction: a row is never left without what it is for.
        keep: () => {
          const s = records.states([id])[0]
          const fields = { chase_number: input.number, chase_page: input.page, chase_reading: input.reading, chase_same: input.same, chase_state: 'waiting', chase_seen_at: clock.now() }
          const at = fields.chase_seen_at
          const entry: LedgerEntry = {
            recordId: id, version: s.version + 1, action: CHASE_ACTION, fromState: s.state, toState: s.state,
            actorId: member.userId, actorKind: actor.kind, actorSource: actor.source ?? null, at, note: '',
            changes: Object.entries(fields).filter(([, v]) => v !== null).map(([field, after]) => ({ field, before: null, after })),
            attachments: [], decision: null, isDecision: false, typeVersion: records.byIds([id])[0].typeVersion, reversesVersion: null, ...provenance(actor),
          }
          const all = { ...JSON.parse(s.fields) as Record<string, unknown>, ...fields }
          if (!records.writeState({ recordId: id, state: s.state, fields: JSON.stringify(all), version: entry.version, updatedAt: at }, s.version)) throw new Error('chase: the new row moved')
          records.appendLedger(entry)
        },
      })
      if (!made.ok) return made
      changed(member.companyId, id)
      return ok({ record: summaryOf(records, id, reader) })
    },
  }
}
