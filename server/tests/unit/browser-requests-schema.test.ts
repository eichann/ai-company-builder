// The browser_requests table (db/schema/browser-frames.ts `migrateBrowserRequests`): one application as one operation
// is kept as made — born drafted, moving only forward (unknown never back to sending), a press made once by the row's own
// person and fixed, a new version only before admission, admitted once, each page forward only, the read-back once after
// the earlier pages, digests only, one per origin × capability × item, never deleted while its company exists.
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'

let conn: Database.Database
const T = '2026-12-23T00:00:00.000Z'
const H = (c: string) => `hmac:${c.repeat(64)}`
const insert = (over: Record<string, unknown> = {}) => {
  const row = {
    company_id: 'co-1', id: 'br_1', user_id: 'u-1', origin: 'step-run-1', capability: 'submit_request', item: 'line-1', host: 'forms.example.test', pages: 2, version: 1,
    payload_digest: H('a'), parts: JSON.stringify([H('b'), H('c')]), state: 'drafted', page_states: '["none","none"]', created_at: T, ...over,
  }
  const keys = Object.keys(row)
  conn.prepare(`INSERT INTO browser_requests (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row))
}
const on = (id: string) => (sql: string) => conn.prepare(`UPDATE browser_requests SET ${sql} WHERE id = ?`).run(id)
const set = on('br_1')
const register = "press_token_hash = 'tok-1'"
const PRESS = "pressed_version = version, pressed_by = 'u-1', pressed_at = 'now', pressed_mono_ms = 1, pressed_boot = 'b'"
const press = `state = 'approved', ${PRESS}`
const unpress = 'pressed_version = NULL, pressed_by = NULL, pressed_at = NULL, pressed_mono_ms = NULL, pressed_boot = NULL, press_token_hash = NULL'
const admit = "state = 'sending', sending_run_id = 'bf_1', admitted_at = 'now'"

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-1', 'co-1', 'co-1', 'u-owner', T, T)
})

describe('browser_requests: born, keyed, digests only', () => {
  it('starts drafted at version 1 with no press and every page untouched; one per origin × capability × item', () => {
    expect(() => insert({ state: 'approved' })).toThrow(/starts drafted|CHECK/)
    expect(() => insert({ version: 2 })).toThrow(/starts drafted/)
    expect(() => insert({ press_token_hash: 'tok' })).toThrow(/starts drafted/)
    expect(() => insert({ page_states: '["done","none"]' })).toThrow(/starts drafted/)
    expect(() => insert({ page_states: '["none"]' })).toThrow(/CHECK/)
    insert()
    expect(() => insert({ id: 'br_2' })).toThrow(/UNIQUE/)
    insert({ id: 'br_2', capability: 'other' })
    insert({ id: 'br_3', item: 'line-2' })
  })

  it('keeps digests only, never a value', () => {
    expect(() => insert({ payload_digest: '冬のクーポン' })).toThrow(/CHECK/)
    expect(() => insert({ parts: JSON.stringify([H('b'), 'コピー用紙']) })).toThrow(/digests only/)
    expect(() => insert({ parts: JSON.stringify([H('b')]) })).toThrow(/CHECK/)
    insert()
    expect(() => set(`version = 2, payload_digest = '${H('d')}', parts = '${JSON.stringify([H('b'), '12000'])}'`)).toThrow(/digests only/)
    expect(() => set("state = 'lapsed', ended_at = 'now', end_reason = '山田さんが止めた'")).toThrow(/CHECK/)
  })

  it('fixes who, where, what and how many pages', () => {
    insert()
    for (const col of ["user_id = 'u-2'", "origin = 'x'", "capability = 'x'", "item = 'x'", "host = 'x'", 'pages = 3', "created_at = 'x'"]) {
      expect(() => set(col), col).toThrow(/only moves forward|CHECK/)
    }
  })
})

describe('browser_requests: the press', () => {
  it('is never there without approval, is the row\'s own person\'s, and needs the registration', () => {
    insert()
    expect(() => set(PRESS)).toThrow(/CHECK|only moves forward/)
    expect(() => set(press)).toThrow(/only moves forward/)
    set(register)
    // Registered but not pressed: approved still needs the press (a NULL comparison would pass a plain CHECK).
    expect(() => set("state = 'approved'")).toThrow(/CHECK/)
    expect(() => set(`state = 'approved', ${PRESS.replace("'u-1'", "'u-2'")}`)).toThrow(/CHECK/)
    set(press)
  })

  it('is fixed once made: no refresh of its time, no other value, while approved or after', () => {
    insert(); set(register); set(press)
    for (const col of ['pressed_mono_ms = 99', "pressed_at = 'later'", "press_token_hash = 'tok-2'", "pressed_boot = 'b2'", "press_batch = 'pb_9'"]) {
      expect(() => set(col), col).toThrow(/only moves forward|CHECK/)
    }
    set(admit)
    for (const col of ["pressed_at = 'later'", "press_token_hash = 'tok-2'", "press_batch = 'pb_9'", 'pressed_mono_ms = 99']) {
      expect(() => set(col), col).toThrow(/only moves forward|CHECK/)
    }
  })

  it('lapses back to drafted at the same version with the press cleared (the model\'s Lapse); then pressed again', () => {
    insert(); set(register); set(press)
    expect(() => set("state = 'drafted'")).toThrow(/CHECK|only moves forward/)
    set(`state = 'drafted', ${unpress}`)
    set("press_token_hash = 'tok-2'")
    set(press)
  })

  it('a new version clears the press and the registration; an old registration never presses the new version', () => {
    insert(); set(register); set(press)
    expect(() => set(`state = 'drafted', version = 2, payload_digest = '${H('d')}', pressed_version = NULL, pressed_by = NULL, pressed_at = NULL, pressed_mono_ms = NULL, pressed_boot = NULL`)).toThrow(/only moves forward/)
    set(`state = 'drafted', version = 2, payload_digest = '${H('d')}', ${unpress}`)
    expect(() => set(press)).toThrow(/only moves forward/)
    set(register)
    // Registered (not pressed) for version 2: version 3 drops that registration too.
    expect(() => set(`version = 3, payload_digest = '${H('e')}'`)).toThrow(/only moves forward/)
    set(press)
    // The contents change only with a new version, and never after admission.
    expect(() => set(`payload_digest = '${H('e')}'`)).toThrow(/only moves forward/)
    set(admit)
    expect(() => set(`state = 'drafted', version = 3, ${unpress}`)).toThrow(/only moves forward|CHECK/)
  })

  it('one press for several: the batch is kept with each press and fixed', () => {
    insert(); set(register); set(`${press}, press_batch = 'pb_1'`)
    expect(() => set("press_batch = 'pb_2'")).toThrow(/only moves forward/)
    expect(() => insert({ id: 'br_2', item: 'line-2', press_batch: 'pb_1' })).toThrow(/CHECK/)
  })
})

describe('browser_requests: admission, pages and the read-back', () => {
  it('names its sending run only from admission on, once', () => {
    insert()
    expect(() => set("sending_run_id = 'bf_1', admitted_at = 'now'")).toThrow(/CHECK/)
    set(register); set(press); set(admit)
    expect(() => set("sending_run_id = 'bf_2'")).toThrow(/only moves forward/)
  })

  it('moves only forward: unknown never back to sending; done, not_sent, partial and lapsed are final', () => {
    insert(); set(register); set(press); set(admit)
    set("state = 'unknown'")
    expect(() => set("state = 'sending'")).toThrow(/only moves forward/)
    set("state = 'partial', ended_at = 'now'")
    expect(() => set("state = 'done'")).toThrow(/only moves forward/)
    expect(() => set("end_reason = 'x'")).toThrow(/only moves forward/)
    expect(() => conn.prepare('DELETE FROM browser_requests').run()).toThrow(/kept as made/)
    insert({ id: 'br_2', item: 'line-2' })
    on('br_2')("state = 'lapsed', ended_at = 'now'")
    expect(() => on('br_2')("state = 'drafted', ended_at = NULL")).toThrow(/only moves forward|CHECK/)
    // Handed goes on to a result, never back to sending.
    insert({ id: 'br_3', item: 'line-3' })
    const s3 = on('br_3')
    s3(register); s3(press); s3(admit); s3("state = 'handed'")
    expect(() => s3("state = 'sending'")).toThrow(/only moves forward/)
    s3("state = 'not_sent', ended_at = 'now'")
    expect(() => s3("state = 'done'")).toThrow(/only moves forward/)
  })

  it('pages are untouched until sending, then each moves forward only; a page unknown never with sending', () => {
    insert(); set(register); set(press)
    expect(() => set("page_states = '[\"done\",\"done\"]'")).toThrow(/page only moves forward/)
    set(admit)
    expect(() => set("page_states = '[\"done\",\"none\"]'")).toThrow(/page only moves forward/)
    set("page_states = '[\"permitted\",\"none\"]'")
    set("page_states = '[\"done\",\"none\"]'")
    expect(() => set("page_states = '[\"none\",\"none\"]'")).toThrow(/page only moves forward/)
    expect(() => set("page_states = '[\"done\",\"hello\"]'")).toThrow(/page only moves forward/)
    expect(() => set("page_states = 'hello'")).toThrow(/CHECK|JSON/)
    set("page_states = '[\"done\",\"permitted\"]'")
    expect(() => set("page_states = '[\"done\",\"unknown\"]'")).toThrow(/page only moves forward/)
    set("page_states = '[\"done\",\"unknown\"]', state = 'unknown'")
  })

  it('the read-back: never before sending, once, only after every page before the last is done', () => {
    insert()
    expect(() => set("read_back = 'same'")).toThrow(/CHECK|only moves forward/)
    set(register); set(press); set(admit)
    expect(() => set("read_back = 'same'")).toThrow(/only moves forward/)
    set("page_states = '[\"permitted\",\"none\"]'")
    set("page_states = '[\"done\",\"none\"]'")
    set("read_back = 'differ'")
    expect(() => set("read_back = 'same'")).toThrow(/only moves forward/)
  })
})

describe('browser_request_cards: a list\'s card', () => {
  const card = (hash: string, list: number | null) => conn.prepare(`INSERT INTO browser_request_cards (company_id, token_hash, user_id, registered_mono_ms, registered_boot, created_at, list_approval_seq)
    VALUES ('co-1', ?, 'u-1', 0, 'b', ?, ?)`).run(hash, T, list)
  it('is a list\'s from its registration only: a card of 1 to 5 never becomes one (the longer time and the larger number)', () => {
    card('each', null); card('list', 7)
    expect(() => card('bad', 0)).toThrow(/CHECK/)
    expect(() => conn.prepare("UPDATE browser_request_cards SET list_approval_seq = 7 WHERE token_hash = 'each'").run()).toThrow(/kept as made/)
  })
  it('a database made before the column gets it, its cards staying cards of 1 to 5', () => {
    conn.exec('DROP TABLE browser_request_cards')
    conn.exec('CREATE TABLE browser_request_cards (company_id TEXT NOT NULL, token_hash TEXT NOT NULL, user_id TEXT NOT NULL, registered_mono_ms REAL NOT NULL, registered_boot TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (company_id, token_hash))')
    conn.exec("INSERT INTO browser_request_cards VALUES ('co-1', 'old', 'u-1', 0, 'b', 'now')")
    initDatabase(conn); initDatabase(conn)
    expect(conn.prepare('SELECT token_hash, list_approval_seq FROM browser_request_cards').all()).toEqual([{ token_hash: 'old', list_approval_seq: null }])
  })
})
