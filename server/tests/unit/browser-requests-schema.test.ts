// The browser_requests table (db/schema/browser-frames.ts `migrateBrowserRequests`): one application as one operation
// is kept as made — born drafted, moving only forward (unknown never back to sending), a new version only before
// admission, admitted once, one per origin × capability, never deleted while its company exists.
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'

let conn: Database.Database
const T = '2026-12-23T00:00:00.000Z'
const insert = (over: Record<string, unknown> = {}) => {
  const row = {
    company_id: 'co-1', id: 'br_1', user_id: 'u-1', origin: 'step-run-1', capability: 'submit_request', item: 'line-1', host: 'forms.example.test', pages: 2, version: 1,
    payload_digest: 'hmac:p1', parts: '["hmac:a","hmac:b"]', state: 'drafted', page_states: '["none","none"]', created_at: T, ...over,
  }
  const keys = Object.keys(row)
  conn.prepare(`INSERT INTO browser_requests (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row))
}
const set = (sql: string) => conn.prepare(`UPDATE browser_requests SET ${sql} WHERE id = 'br_1'`).run()
const press = "state = 'approved', pressed_version = version, pressed_by = 'u-1', pressed_at = 'now', pressed_mono_ms = 1, pressed_boot = 'b'"
const admit = "state = 'sending', sending_run_id = 'bf_1', admitted_at = 'now'"

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-1', 'co-1', 'co-1', 'u-owner', T, T)
})

describe('browser_requests', () => {
  it('starts drafted at version 1, one per origin × capability', () => {
    expect(() => insert({ state: 'approved' })).toThrow(/starts drafted/)
    expect(() => insert({ version: 2 })).toThrow(/starts drafted/)
    insert()
    expect(() => insert({ id: 'br_2' })).toThrow(/UNIQUE/)
    insert({ id: 'br_2', capability: 'other' })
    // Several applications of one run: one operation each.
    insert({ id: 'br_3', item: 'line-2' })
  })

  it('moves only forward: pressed, admitted once, a result; unknown never back to sending', () => {
    insert()
    // Never approved, admitted or later without a press (a NULL comparison would pass a plain CHECK).
    expect(() => set("state = 'approved'")).toThrow(/CHECK/)
    set(press)
    expect(() => set('pressed_version = NULL, pressed_by = NULL, pressed_at = NULL, pressed_mono_ms = NULL, pressed_boot = NULL')).toThrow(/CHECK/)
    set("press_batch = 'pb_1'")
    set(admit)
    expect(() => set("press_batch = 'pb_2'")).toThrow(/only moves forward/)
    expect(() => set("sending_run_id = 'bf_2'")).toThrow(/only moves forward/)
    expect(() => set("pressed_version = 2")).toThrow()
    set("state = 'unknown'")
    expect(() => set("state = 'sending'")).toThrow(/only moves forward/)
    set("state = 'done', ended_at = 'now'")
    expect(() => set("state = 'not_sent'")).toThrow(/only moves forward/)
    expect(() => conn.prepare("DELETE FROM browser_requests").run()).toThrow(/kept as made/)
  })

  it('a new version only before admission, one up, back to drafted; the contents change only with it', () => {
    insert()
    expect(() => set("payload_digest = 'hmac:p2'")).toThrow(/only moves forward/)
    set(press)
    expect(() => set("state = 'drafted', pressed_version = NULL, pressed_by = NULL, pressed_at = NULL, pressed_mono_ms = NULL, pressed_boot = NULL")).toThrow(/only moves forward/)
    set("state = 'drafted', version = 2, payload_digest = 'hmac:p2', pressed_version = NULL, pressed_by = NULL, pressed_at = NULL, pressed_mono_ms = NULL, pressed_boot = NULL")
    // An approved row's press is of its own version (an old press never stands for a new version).
    expect(() => set("state = 'approved', pressed_version = 1, pressed_by = 'u-1', pressed_at = 'now', pressed_mono_ms = 1, pressed_boot = 'b'")).toThrow(/CHECK/)
    set(press)
    set(admit)
    expect(() => set("state = 'drafted', version = 3")).toThrow(/only moves forward/)
  })
})
