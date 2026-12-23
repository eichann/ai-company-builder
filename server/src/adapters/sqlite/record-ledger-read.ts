/**
 * The ledger's rows by delivery number, for an area that follows the ledger (ports/records.ts `RecordLedgerReader`;
 * the writer is ./record-ledger-write.ts). Built by the company handle source only, for one company: every statement
 * names it. The ledger's key starts (company, record), so one record's rows are found without reading anyone else's.
 */
import type Database from 'better-sqlite3'
import type { LedgerEventRow } from '../../../shared/core/jobs'
import type { RecordLedgerReader } from '../../ports/records'

interface EventDbRow {
  seq: number; record_id: string; version: number; type: string; action: string; from_state: string | null; to_state: string | null
  actor_kind: string; actor_id: string; run_id: string | null; origin: string | null; via: string | null; at: string
}

const eventOf = (r: EventDbRow): LedgerEventRow => ({
  seq: r.seq, recordId: r.record_id, version: r.version, type: r.type, action: r.action, fromState: r.from_state, toState: r.to_state,
  actorKind: r.actor_kind, actorId: r.actor_id, runId: r.run_id, origin: r.origin, via: r.via, at: r.at,
})

export function sqliteRecordLedgerReader(conn: Database.Database, companyId: string): RecordLedgerReader {
  return {
    seqNow() {
      // The counter holds the next number (records.md "Delivery order").
      const r = conn.prepare(`SELECT next_seq FROM record_ledger_seq WHERE company_id = ?`).get(companyId) as { next_seq: number } | undefined
      return r ? r.next_seq - 1 : 0
    },
    eventsOf(recordId, afterSeq, upToSeq, limit) {
      // Delivery order: a row written later with an earlier time is never passed by.
      return (conn.prepare(`SELECT l.delivery_seq AS seq, l.record_id, l.version, r.type, l.action, l.from_state, l.to_state, l.actor_kind, l.actor_id,
          l.run_id, l.origin, l.via, l.at
          FROM record_ledger l JOIN records r ON r.company_id = l.company_id AND r.id = l.record_id
          WHERE l.company_id = ? AND l.record_id = ? AND l.delivery_seq IS NOT NULL AND l.delivery_seq > ? AND l.delivery_seq <= ?
          ORDER BY l.delivery_seq LIMIT ?`)
        .all(companyId, recordId, afterSeq, upToSeq, limit) as EventDbRow[]).map(eventOf)
    },
    eventsInto(type, toState, afterSeq, upToSeq, limit) {
      return (conn.prepare(`SELECT l.delivery_seq AS seq, l.record_id, l.version, r.type, l.action, l.from_state, l.to_state, l.actor_kind, l.actor_id,
          l.run_id, l.origin, l.via, l.at
          FROM record_ledger l JOIN records r ON r.company_id = l.company_id AND r.id = l.record_id
          WHERE l.company_id = ? AND l.to_state = ? AND l.delivery_seq IS NOT NULL AND l.delivery_seq > ? AND l.delivery_seq <= ?
            AND (l.from_state IS NULL OR l.from_state <> l.to_state) AND r.type = ?
          ORDER BY l.delivery_seq LIMIT ?`)
        .all(companyId, toState, afterSeq, upToSeq, type, limit) as EventDbRow[]).map(eventOf)
    },
    actionsIn(type, state, action, afterSeq, upToSeq, limit) {
      // The same index as eventsInto (company, to_state, delivery_seq): the rows stayed in `state`.
      return (conn.prepare(`SELECT l.delivery_seq AS seq, l.record_id, l.version, r.type, l.action, l.from_state, l.to_state, l.actor_kind, l.actor_id,
          l.run_id, l.origin, l.via, l.at
          FROM record_ledger l JOIN records r ON r.company_id = l.company_id AND r.id = l.record_id
          WHERE l.company_id = ? AND l.to_state = ? AND l.delivery_seq IS NOT NULL AND l.delivery_seq > ? AND l.delivery_seq <= ?
            AND l.from_state = l.to_state AND l.action = ? AND r.type = ?
          ORDER BY l.delivery_seq LIMIT ?`)
        .all(companyId, state, afterSeq, upToSeq, action, type, limit) as EventDbRow[]).map(eventOf)
    },
    changedOfType(type, afterSeq, upToSeq, limit) {
      // The next `limit` rows in delivery order (a row written later with an earlier time is never passed by), then
      // each record once with the newest of its numbers among them.
      return (conn.prepare(`SELECT record_id, MAX(seq) AS seq FROM (
          SELECT l.record_id, l.delivery_seq AS seq FROM record_ledger l JOIN records r ON r.company_id = l.company_id AND r.id = l.record_id
          WHERE l.company_id = ? AND l.delivery_seq IS NOT NULL AND l.delivery_seq > ? AND l.delivery_seq <= ? AND r.type = ?
          ORDER BY l.delivery_seq LIMIT ?) GROUP BY record_id ORDER BY seq`)
        .all(companyId, afterSeq, upToSeq, type, limit) as Array<{ record_id: string; seq: number }>).map(r => ({ recordId: r.record_id, seq: r.seq }))
    },
    firstSeq(recordId, state) {
      const r = (state === null
        ? conn.prepare(`SELECT delivery_seq AS seq FROM record_ledger WHERE company_id = ? AND record_id = ? ORDER BY version LIMIT 1`).get(companyId, recordId)
        : conn.prepare(`SELECT delivery_seq AS seq FROM record_ledger WHERE company_id = ? AND record_id = ? AND to_state = ?
            AND (from_state IS NULL OR from_state <> to_state) ORDER BY version LIMIT 1`).get(companyId, recordId, state)) as { seq: number | null } | undefined
      return r ? { seq: r.seq } : null
    },
  }
}
