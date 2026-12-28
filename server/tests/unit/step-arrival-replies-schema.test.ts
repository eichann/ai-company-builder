/**
 * The migration carrying answers already taken into `step_arrival_replies` (db/schema/step-arrivals.ts): one row for
 * a send × Message-ID, made of ids alone, so an answer from before the table starts nothing again. Idempotent.
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase, migrateStepArrivalReplies } from '../../src/db'

const TS = '2026-12-24T00:00:00.000Z'
const arrival = (conn: Database.Database, id: string, sourceId: unknown, kind = 'mail_reply', at = TS) =>
  conn.prepare('INSERT INTO step_arrivals (company_id, id, plugin_id, step, kind, source_id, occurred_at, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('co-a', id, 'plugin-a', 'step-a', kind, typeof sourceId === 'string' ? sourceId : JSON.stringify(sourceId), at, at)

describe('step arrival replies migration', () => {
  it('carries the send and Message-ID of answers already taken, once, and nothing malformed or of another kind', () => {
    const conn = new Database(':memory:')
    initDatabase(conn)
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-a', 'co-a', 'co-a', 'u-owner', TS, TS)
    arrival(conn, 'arr-1', ['send-1', 'gmail:old-1', '<answer-1@outside.example>'], 'mail_reply', '2026-12-24T00:00:02.000Z')
    arrival(conn, 'arr-2', ['send-1', 'gmail:old-2', '<answer-1@outside.example>'], 'mail_reply', '2026-12-24T00:00:01.000Z')
    arrival(conn, 'arr-3', ['send-2', 'gmail:old-3', '<answer-1@outside.example>'])
    arrival(conn, 'arr-4', 'not-json')
    arrival(conn, 'arr-5', ['send-3', 'gmail:old-5', '<answer-1@outside.example>'], 'outside')
    arrival(conn, 'arr-6', ['send-4', 2, '<answer-4@outside.example>'])

    migrateStepArrivalReplies(conn)
    migrateStepArrivalReplies(conn)

    const rows = conn.prepare('SELECT company_id, send_id, message_id, arrival_id FROM step_arrival_replies ORDER BY send_id').all() as Array<Record<string, string>>
    expect(rows.length).toBe(2)
    expect(rows[0]).toMatchObject({ company_id: 'co-a', send_id: 'send-1', message_id: '<answer-1@outside.example>' })
    expect(rows[0].arrival_id).toBe('arr-2')
    expect(rows[1]).toEqual({ company_id: 'co-a', send_id: 'send-2', message_id: '<answer-1@outside.example>', arrival_id: 'arr-3' })
    // The older rows themselves are history and stay as they were; the key alone says the answer was taken.
    expect(conn.prepare('SELECT COUNT(*) AS n FROM step_arrivals').get()).toEqual({ n: 6 })
    conn.close()
  })
})
