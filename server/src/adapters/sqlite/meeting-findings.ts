/**
 * SQLite storage of 「会議で分かったこと」 (ports/meeting-findings.ts, db/schema/meetings.ts), limited to one company.
 *
 * Its texts are rows of the content store with their own numbers. A record's other texts are one row per distinct text
 * (./record-contents.ts), which would tie a finding to whatever says the same words: erasing or expiring one would erase
 * the other, and a quote could land on a row kept for good. So both the row's id and its hash are taken over the finding
 * and the part (the finding's number is random): another text with the same words never has them, and never inherits a quote's expiry.
 */
import type Database from 'better-sqlite3'
import { contentExpiry, type RetentionClass } from '../../../shared/core/record-contents'
import { hashCanonical } from '../../lib/content-hash'
import type { MeetingFindingRow, MeetingFindingsRepository } from '../../ports/meeting-findings'

type Part = 'text' | 'quote' | 'speaker'
/** The words of the meeting and who said them go after three years; the statement stays until an operator erases it. */
const RETENTION: Readonly<Record<Part, RetentionClass>> = { text: 'standard', quote: 'incoming_3y', speaker: 'incoming_3y' }

interface DbRow {
  id: string; record_id: string; read_version: number; doc_version: string; read_by: string; created_at: string; hidden_at: string | null
  text_content: string; quote_content: string; speaker_content: string | null
  text: string | null; quote: string | null; speaker: string | null
}
const SELECT = `SELECT f.id, f.record_id, f.read_version, f.doc_version, f.read_by, f.created_at, f.hidden_at, f.text_content, f.quote_content, f.speaker_content,
    t.text AS text, q.text AS quote, s.text AS speaker
  FROM meeting_findings f
  LEFT JOIN record_contents t ON t.company_id = f.company_id AND t.id = f.text_content AND t.record_id = f.record_id
  LEFT JOIN record_contents q ON q.company_id = f.company_id AND q.id = f.quote_content AND q.record_id = f.record_id
  LEFT JOIN record_contents s ON s.company_id = f.company_id AND s.id = f.speaker_content AND s.record_id = f.record_id
  WHERE f.company_id = ?`

const rowOf = (r: DbRow): MeetingFindingRow => ({
  id: r.id, recordId: r.record_id, readVersion: r.read_version, docVersion: r.doc_version, readBy: r.read_by, createdAt: r.created_at,
  text: r.text, quote: r.quote, speaker: r.speaker, hiddenAt: r.hidden_at,
  contentIds: [r.text_content, r.quote_content, r.speaker_content].filter((x): x is string => x !== null),
})

export function sqliteMeetingFindingsRepository(conn: Database.Database, companyId: string): MeetingFindingsRepository {
  function putContent(recordId: string, findingId: string, part: Part, text: string, at: string): string {
    const id = hashCanonical(`meeting-finding\u0000${recordId}\u0000${findingId}\u0000${part}`).slice('sha256:'.length, 'sha256:'.length + 32)
    const hash = hashCanonical(`meeting-finding\u0000${findingId}\u0000${part}\u0000${text}`)
    const retention = RETENTION[part]
    conn.prepare(`INSERT INTO record_contents (company_id, id, record_id, hash, text, retention_class, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(companyId, id, recordId, hash, text, retention, at, contentExpiry(retention, at))
    return id
  }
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
  }
}
