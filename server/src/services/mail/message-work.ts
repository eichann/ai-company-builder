/**
 * Work made from a member's incoming messages **as that member sees it** (inbox.md "返事が要る"): the one judgement
 * 「AI が済ませたもの」 (`decide-list.ts` `aiDone`, the list) and 「返事が要る」 (`inbox.ts` `needsReply`, the write) share, so
 * the list never offers a button the write refuses and a refusal never hints at a record the member cannot read.
 *
 * Counted: a live `task` / `reply_request` (`WORK_FROM_MESSAGE_TYPES`, any state, dropped included) naming the message as its
 * もとの連絡 (`interaction` link), through a link it may make (`linkAllowed`), that the member reads now (`memberReads`: their
 * reader, its type's 「使う機能」 on, not a stopped connection's record). Work only others read changes nothing — the
 * member's own 返事のお願い is always theirs to read (placed like their message, the inbox on), so a second one is still
 * never made.
 */
import { MESSAGE_TYPE } from '../../../shared/core/core-types'
import { WORK_FROM_MESSAGE_TYPES } from '../../../shared/core/interaction-closure'
import type { CompanyData } from '../../ports/company-data'
import type { RecordAccessRow } from '../../ports/records'
import type { Member } from '../access'
import { linkAllowed, recordReader, type ConcernedReading } from '../record-access'

/** What a member reads now, as 決めること reads it: their reader (with the one rule, records.md), the type's 「使う機能」 on, not a stopped connection's record. */
export function memberReads(member: Member, handle: CompanyData, typeOff: (companyId: string, type: string) => boolean, concerned: ConcernedReading | undefined): (r: RecordAccessRow) => boolean {
  const reader = recordReader(member, handle.scopes.listWithRules(), concerned)
  const old = new Set(handle.plugins.oldConnectionRecordIds())
  return r => !old.has(r.id) && !typeOff(member.companyId, r.type) && reader.record(r)
}

/** For each of `messages`, the work made from it that the member sees (`reads`); messages with none are absent. */
export function seenWorkFrom(handle: CompanyData, messages: ReadonlyArray<RecordAccessRow>, reads: (r: RecordAccessRow) => boolean): Map<string, RecordAccessRow[]> {
  const out = new Map<string, RecordAccessRow[]>()
  if (messages.length === 0) return out
  const byId = new Map(messages.map(m => [m.id, m]))
  const links = handle.records.linksTo([...byId.keys()]).filter(l => l.name === MESSAGE_TYPE && l.targetId !== null && byId.has(l.targetId))
  const sources = new Map(handle.records.byIds([...new Set(links.map(l => l.sourceId))]).map(r => [r.id, r]))
  for (const l of links) {
    const s = sources.get(l.sourceId)
    const message = byId.get(l.targetId as string)!
    if (!s || !WORK_FROM_MESSAGE_TYPES.includes(s.type) || !linkAllowed(s, message) || !reads(s)) continue
    const list = out.get(message.id) ?? []
    if (!list.some(x => x.id === s.id)) list.push(s)
    out.set(message.id, list)
  }
  return out
}
