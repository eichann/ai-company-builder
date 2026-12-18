/**
 * 「確認した」 on a 気づき card (owner decision 2026-12-15; notifications.md "気づき"): `POST …/me/insights/:key/checked`.
 *
 * Guards (each fails when its check is removed or inverted — mutation-checked):
 * - it puts the insight away exactly as 要らない does (gone from the panel, until its material changes);
 * - it asks no reason (a body with anything in it is refused, nothing written) and is counted as its own event
 *   (`checked`), never as 要らない; a second press counts nothing more;
 * - the same checks as every mark: the key must parse, the record must be one the member reads (someone's owner-only
 *   record is not found), the member's switch on;
 * - a database made before keeps its figures and takes the new event (`migrateInsightCheckedEvent`).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase, migrateInsightCheckedEvent } from '../../src/db'
import { BAD_INSIGHT_BODY, INSIGHT_NOT_FOUND } from '../../src/services/insights'
import { insightsWorld, type InsightsWorld } from '../helpers/insights-world'

let world: InsightsWorld
const code = (r: { ok: boolean }) => (r.ok ? 'ok' : (r as unknown as { body: { code?: string } }).body.code)

beforeEach(async () => {
  world = insightsWorld({ 'u-owner': 'owner', 'u-alice': 'member', 'u-bob': 'member' })
  await world.turnOn('u-alice')
  world.ask('見積もりの確認', 'u-alice', 'u-bob')
  world.ask('契約書の確認', 'u-alice', 'u-bob')
  world.setNow('2026-11-09T10:00')
})

const keys = () => world.insights.list(world.m('u-alice')).items.map(i => i.key)
const figures = () => world.source.forCompany('a').insights.dailyCounts('2026-11-01', '2026-11-30')
  .filter(r => r.event !== 'surfaced').map(r => `${r.event}:${r.count}`)

describe('確認した', () => {
  it('puts the insight away like 要らない, counted as its own event, never as 要らない; once', () => {
    world.insights.review(world.m('u-alice'))
    const [first, second] = keys()
    expect(first && second).toBeTruthy()
    expect(code(world.insights.checked(world.m('u-alice'), first, undefined))).toBe('ok')
    expect(keys()).toEqual([second])
    expect(figures()).toEqual(['checked:1'])
    // The same press again (another PC): nothing more counted.
    expect(code(world.insights.checked(world.m('u-alice'), first, {}))).toBe('ok')
    expect(figures()).toEqual(['checked:1'])
    expect(code(world.insights.dismiss(world.m('u-alice'), second, {}))).toBe('ok')
    expect(keys()).toEqual([])
    expect(figures().sort()).toEqual(['checked:1', 'dismissed:1'])
    const marks = world.source.forCompany('a').insights.marks('u-alice')
    expect(marks.find(m => m.key === first)).toMatchObject({ state: 'dismissed', dismissReason: 'checked' })
    expect(marks.find(m => m.key === second)).toMatchObject({ state: 'dismissed', dismissReason: null })
  })

  it('asks no reason: a body with anything in it is refused, nothing written', () => {
    world.insights.review(world.m('u-alice'))
    const [first] = keys()
    for (const body of [{ reason: 'done_already' }, { note: 'x' }, 'checked', []]) {
      expect(code(world.insights.checked(world.m('u-alice'), first, body))).toBe(BAD_INSIGHT_BODY.checked.code)
    }
    expect(keys()).toContain(first)
    expect(world.source.forCompany('a').insights.marks('u-alice').some(m => m.state === 'dismissed')).toBe(false)
  })

  it('the checked reason is never one a member may send to 要らない', () => {
    world.insights.review(world.m('u-alice'))
    const [first] = keys()
    expect(code(world.insights.dismiss(world.m('u-alice'), first, { reason: 'checked' }))).toBe(BAD_INSIGHT_BODY.dismiss.code)
  })

  it('a record the member does not read is not found (someone\'s owner-only record); a bad key is refused', () => {
    const id = world.ask('鈴木さんだけ', 'u-alice', 'u-bob')
    world.source.forCompany('a').records.setPlace(id, { folder: null, personalOwner: 'u-bob' }, '2026-11-01T00:00:00.000Z')
    expect(code(world.insights.checked(world.m('u-alice'), `asked_not_accepted:${id}:v1`, undefined))).toBe(INSIGHT_NOT_FOUND.code)
    expect(code(world.insights.checked(world.m('u-alice'), 'not a key', undefined))).toBe('BAD_INSIGHT_KEY')
  })
})

describe('the admin\'s figures', () => {
  it('確認した is its own figure beside 要らない, from 5 members like every figure', async () => {
    const people = ['u-1', 'u-2', 'u-3', 'u-4', 'u-5']
    const w = insightsWorld({ 'u-owner': 'owner', 'u-bob': 'member', ...Object.fromEntries(people.map(u => [u, 'member'])) })
    for (const u of people) { await w.turnOn(u); w.ask(`${u} の確認`, u, 'u-bob') }
    w.setNow('2026-11-09T10:00')
    for (const u of people) {
      w.insights.review(w.m(u))
      const [key] = w.insights.list(w.m(u)).items.map(i => i.key)
      expect(code(w.insights.checked(w.m(u), key, undefined))).toBe('ok')
    }
    w.setNow('2026-11-10T10:00')
    const answer = w.insights.counts(w.m('u-owner'))
    expect(answer.ok && answer.value.rows.find(r => r.day === '2026-11-09')).toMatchObject({ checked: 5, dismissed: null })
  })
})

describe('a database made before 確認した', () => {
  it('keeps its figures and takes the new event', () => {
    const conn = new Database(':memory:')
    initDatabase(conn)
    conn.exec(`
      DROP TABLE insight_daily_counts;
      CREATE TABLE insight_daily_counts (
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE, day TEXT NOT NULL, kind TEXT NOT NULL,
        event TEXT NOT NULL CHECK (event IN ('surfaced', 'acted', 'snoozed', 'dismissed')),
        count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0), members INTEGER NOT NULL DEFAULT 0 CHECK (members >= 0),
        PRIMARY KEY (company_id, day, kind, event));
      INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES ('a', 'a', 'a', 'u', 't', 't');
      INSERT INTO insight_daily_counts VALUES ('a', '2026-11-02', 'reply_overdue', 'dismissed', 7, 5);
    `)
    const add = () => conn.prepare("INSERT INTO insight_daily_counts VALUES ('a', '2026-11-02', 'reply_overdue', 'checked', 1, 1)").run()
    expect(add).toThrow()
    migrateInsightCheckedEvent(conn)
    migrateInsightCheckedEvent(conn)
    add()
    expect(conn.prepare('SELECT event, count, members FROM insight_daily_counts ORDER BY event').all())
      .toEqual([{ event: 'checked', count: 1, members: 1 }, { event: 'dismissed', count: 7, members: 5 }])
  })
})
