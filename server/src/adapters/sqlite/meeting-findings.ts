/**
 * SQLite storage of 「会議で分かったこと」 (ports/meeting-findings.ts, db/schema/meetings.ts), limited to one company.
 *
 * Its texts are rows of the content store with their own numbers (`insertOwnContent`), the finding's number being random.
 */
import type Database from 'better-sqlite3'
import type { RetentionClass } from '../../../shared/core/record-contents'
import type { MeetingFindingRow, MeetingFindingsRepository } from '../../ports/meeting-findings'

type Part = 'text' | 'quote' | 'speaker'
/** The words of the meeting and who said them go after three years; the statement stays until an operator erases it. */
const RETENTION: Readonly<Record<Part, RetentionClass>> = { text: 'standard', quote: 'incoming_3y', speaker: 'incoming_3y' }

interface DbRow {
  id: string; record_id: string; read_version: number; doc_version: string; read_by: string; created_at: string; hidden_at: string | null; hidden_by: string | null
  text_content: string; quote_content: string; speaker_content: string | null
  text: string | null; quote: string | null; speaker: string | null
}
const SELECT = `SELECT f.id, f.record_id, f.read_version, f.doc_version, f.read_by, f.created_at, f.hidden_at, f.hidden_by, f.text_content, f.quote_content, f.speaker_content,
    t.text AS text, q.text AS quote, s.text AS speaker
  FROM meeting_findings f
  LEFT JOIN record_contents t ON t.company_id = f.company_id AND t.id = f.text_content AND t.record_id = f.record_id
  LEFT JOIN record_contents q ON q.company_id = f.company_id AND q.id = f.quote_content AND q.record_id = f.record_id
  LEFT JOIN record_contents s ON s.company_id = f.company_id AND s.id = f.speaker_content AND s.record_id = f.record_id
  WHERE f.company_id = ?`

const rowOf = (r: DbRow): MeetingFindingRow => ({
  id: r.id, recordId: r.record_id, readVersion: r.read_version, docVersion: r.doc_version, readBy: r.read_by, createdAt: r.created_at,
  text: r.text, quote: r.quote, speaker: r.speaker, hiddenAt: r.hidden_at, hiddenBy: r.hidden_by,
  contentIds: [r.text_content, r.quote_content, r.speaker_content].filter((x): x is string => x !== null),
})

/** Puts a text into the content store with a row of its own; the row's id (./record-contents.ts `insertOwnContent`, handed in). */
type PutOwnContent = (c: { recordId: string; owner: string; part: string; text: string; retention: RetentionClass; at: string }) => string

export function sqliteMeetingFindingsRepository(conn: Database.Database, companyId: string, putOwn: PutOwnContent): MeetingFindingsRepository {
  const putContent = (recordId: string, findingId: string, part: Part, text: string, at: string): string =>
    putOwn({ recordId, owner: `meeting-finding\u0000${findingId}`, part, text, retention: RETENTION[part], at })
  return {
    add(recordId, reading, findings) {
      const insert = conn.prepare(`INSERT INTO meeting_findings
        (company_id, id, record_id, read_version, position, text_content, quote_content, speaker_content, doc_version, read_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      findings.forEach((f, i) => {
        insert.run(
          companyId, f.id, recordId, reading.version, i + 1,
          putContent(recordId, f.id, 'text', f.text, reading.at), putContent(recordId, f.id, 'quote', f.quote, reading.at),
          f.speaker === null ? null : putContent(recordId, f.id, 'speaker', f.speaker, reading.at),
          reading.docVersion, reading.readBy, reading.at,
        )
      })
    },
    list(recordId) {
      return (conn.prepare(`${SELECT} AND f.record_id = ? ORDER BY f.read_version, f.position`).all(companyId, recordId) as DbRow[]).map(rowOf)
    },
    find(id) {
      const r = conn.prepare(`${SELECT} AND f.id = ?`).get(companyId, id) as DbRow | undefined
      return r ? rowOf(r) : null
    },
    hide(ids, by, at) {
      conn.prepare('UPDATE meeting_findings SET hidden_at = ?, hidden_by = ? WHERE company_id = ? AND hidden_at IS NULL AND id IN (SELECT value FROM json_each(?))')
        .run(at, by, companyId, JSON.stringify(ids))
    },
    putBack(ids, by) {
      conn.prepare('UPDATE meeting_findings SET hidden_at = NULL, hidden_by = NULL WHERE company_id = ? AND hidden_by = ? AND id IN (SELECT value FROM json_each(?))')
        .run(companyId, by, JSON.stringify(ids))
    },
  }
}
