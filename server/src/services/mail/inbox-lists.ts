/**
 * The member's lists of 来た連絡 beside the AI's turn: 部署の番 (a shared address's mail nobody took yet) and 引き受ける,
 * and 「やることにしなかった一覧」.
 */
import { INBOX_ACTIONS } from '../../../shared/core/core-types'
import type { SetAsideItem, SetAsideList } from '../../../shared/types/inbox'
import type { RecordSummary } from '../../../shared/types/records'
import { type Member, ok, refuse, type Outcome, recordReader, readableRows, recordSummaries, VERSION_CONFLICT, INBOX_LIMITS, str, isObject, fieldsOf, type InboxContext } from './inbox-core'

export const NOT_UNCLAIMED = { error: 'この連絡はもう誰かが引き受けました', code: 'NOT_UNCLAIMED' }

export function createInboxLists(ctx: InboxContext) {
  const { deps, handleOf, notFound, disabled, featureOn, featureOff, readable } = ctx
  return {
    /** 「やることにしなかった一覧」: the member's own left-out messages they can read, newest first. */
    setAside(member: Member): Outcome<SetAsideList> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
      const rows = handle.records.candidates({ types: ['interaction'], states: ['excluded'], fields: [{ name: 'assignee', values: [member.userId] }] }, 500)
      const full = readableRows(reader, member, handle.records, handle.records.byIds(rows.map(r => r.id)))
      const items: SetAsideItem[] = full.map(row => {
        const { fields } = fieldsOf(handle, row.id)
        const last = [...handle.records.ledger(row.id)].reverse().find(e => e.toState === 'excluded')
        const by: SetAsideItem['by'] = last?.actorKind === 'ai' ? 'ai' : last?.actorKind === 'human' ? 'human' : 'intake'
        return {
          recordId: row.id, title: row.title, channel: str(fields.channel), from: str(fields.from_address), occurredAt: str(fields.occurred_at),
          // Intake left it out as it came in; anything later says why in its note.
          reason: last?.fromState === null ? str(fields.intake_reason) : (last?.note || null), by,
        }
      }).sort((a, b) => ((b.occurredAt ?? '') < (a.occurredAt ?? '') ? -1 : (b.occurredAt ?? '') > (a.occurredAt ?? '') ? 1 : 0))
      return ok({ items: items.slice(0, INBOX_LIMITS.setAsideList) })
    },

    /** 部署の番: messages to a shared address the member can read that nobody took yet. */
    department(member: Member): Outcome<{ records: RecordSummary[] }> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
      // In the candidates' order (newest first): `byIds` keeps none, and the list is cut at 200 below.
      const ids = handle.records.candidates({ types: ['interaction'], states: ['unclaimed'] }, 500).map(r => r.id)
      const byId = new Map(handle.records.byIds(ids).map(r => [r.id, r]))
      const rows = readableRows(reader, member, handle.records, ids.flatMap(id => byId.get(id) ?? []))
      const sums = recordSummaries(handle.records, rows, undefined, undefined, reader)
      return ok({ records: rows.map(r => sums.get(r.id)).filter((s): s is RecordSummary => !!s).slice(0, 200) })
    },

    /** 引き受ける: a member who reads a department's message takes it (it becomes their AI's turn). */
    claim(member: Member, recordId: string, body: unknown): Outcome<{ record: RecordSummary }> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      const found = readable(member, recordId, 'interaction')
      if (!found) return notFound()
      const cur = fieldsOf(handle, recordId)
      const expected = isObject(body) ? body.expectedVersion : undefined
      if (typeof expected !== 'number' || !Number.isInteger(expected)) return refuse('bad-request', 'expectedVersion が要ります', { code: 'BAD_REQUEST' })
      if (cur.state !== 'unclaimed') return refuse('conflict', NOT_UNCLAIMED.error, { code: NOT_UNCLAIMED.code })
      if (expected !== cur.version) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
      const r = deps.writer.transition(member.companyId, {
        recordId, action: INBOX_ACTIONS.claimed, expectedVersion: expected, to: 'received',
        fields: { assignee: member.userId, next_actor: member.userId }, actor: { id: member.userId, kind: 'human', source: null }, quiet: true,
      })
      if (!r.ok) return r.reason === 'stale' ? refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code }) : refuse('conflict', NOT_UNCLAIMED.error, { code: NOT_UNCLAIMED.code })
      return ok({ record: r.record })
    },
  }
}

export type InboxLists = ReturnType<typeof createInboxLists>
