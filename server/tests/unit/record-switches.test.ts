/**
 * 「画面に出す物」 (which kinds of records a member uses; shared/core/record-switches.ts, services/record-switches.ts) on the
 * real schema.
 *
 * What it protects (each mutation-checked):
 * - a company and a member that set nothing, and a damaged row: everything shown and running, as today;
 * - the member's own choice outlives the company changing its value; who never chose follows it;
 * - 会議 `hidden` is not shown and still runs, `off` neither; no other kind can be `hidden`;
 * - one member's choice is theirs alone, one company's value its own, and a leaver's row is forgotten;
 * - only the apps a change concerns are told;
 * - 「○人の画面が変わります」: per switch, the current members who never chose it — for owners / admins only.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { createRecordSwitches, type RecordSwitches } from '../../src/services/record-switches'
import type { Member } from '../../src/services/access'
import { RECORD_SWITCH_OF_TYPE, RECORD_SWITCHES, recordSwitchAnswer, type RecordSwitch } from '../../../shared/core/record-switches'
import { CORE_TYPE_FILES } from '../../../shared/core/core-types'

const TS = '2026-12-11T00:00:00.000Z'
let conn: Database.Database
let source: CompanyDataSource
let switches: RecordSwitches
let told: Array<[string, string | null]>
const m = (userId: string, co = 'a', role = 'member'): Member => ({ companyId: co, userId, role })
const owner = (co = 'a') => m('u-owner', co, 'owner')
const of = (userId: string, which: RecordSwitch, co = 'a') => {
  const s = switches.mine(m(userId, co)).switches[which]
  return [s.show, s.runs, s.chosen]
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  for (const co of ['a', 'b']) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', TS, TS)
  source = sqliteCompanyData(conn)
  told = []
  switches = createRecordSwitches({
    companyData: source, memberships: sqliteMembershipRepository(conn), accounts: { byIds: () => new Map() } as never,
    clock: { now: () => TS, nowMs: () => Date.parse(TS) }, changed: (co, u) => { told.push([co, u]) },
  })
})

describe('the rule', () => {
  it('each switch is about exactly one core type (the one map the notices and the AI\'s making read)', () => {
    expect(Object.values(RECORD_SWITCH_OF_TYPE).sort()).toEqual([...RECORD_SWITCHES].sort())
    for (const type of Object.keys(RECORD_SWITCH_OF_TYPE)) expect(Object.keys(CORE_TYPE_FILES)).toContain(type)
  })

  it('会議: hidden is not shown and still runs; off neither', () => {
    expect(recordSwitchAnswer({}, { meetings: 'hidden' }, 'meetings')).toEqual({ value: 'hidden', show: false, runs: true })
    expect(recordSwitchAnswer({}, { meetings: 'off' }, 'meetings')).toEqual({ value: 'off', show: false, runs: false })
    // The member's off stops what the company reads behind the screen.
    expect(recordSwitchAnswer({ meetings: 'hidden' }, { meetings: 'off' }, 'meetings').runs).toBe(false)
  })
})

describe('what the intake, the notices and the AI are told (`answer`)', () => {
  it('the same answer as the member\'s screen; a row nobody can read changes nothing, except that 来た連絡 reads nothing', () => {
    const tasks = source.forCompany('a').tasks
    expect(switches.answer('a', 'u-sato', 'messages')).toEqual({ show: true, runs: true })
    tasks.saveCompanyRecordSwitches('{"meetings":"hidden","tasks":"off"}', 'u-owner', TS)
    expect(switches.answer('a', 'u-sato', 'meetings')).toEqual({ show: false, runs: true })
    expect(switches.answer('a', 'u-sato', 'tasks')).toEqual({ show: false, runs: false })
    for (const bad of ['{"tasks":', '{"messages":"maybe","meetings":3}']) {
      tasks.saveMemberRecordSwitches('u-sato', bad, TS)
      // Not 「off」: the intake asks again later, and skips nothing.
      expect(switches.takesMessages('a', 'u-sato'), bad).toBeNull()
      expect(switches.answer('a', 'u-sato', 'messages'), bad).toEqual({ show: true, runs: false })
      expect(switches.answer('a', 'u-sato', 'meetings'), bad).toEqual({ show: true, runs: true })
    }
  })
})

describe('nothing set', () => {
  it('everything is on for everyone, also with a damaged row or a value no switch takes', () => {
    for (const s of RECORD_SWITCHES) expect(of('u-sato', s), s).toEqual([true, true, null])
    const tasks = source.forCompany('a').tasks
    tasks.saveMemberRecordSwitches('u-sato', '{"tasks":', TS)
    tasks.saveCompanyRecordSwitches('{"messages":"hidden","tasks":false,"nothing":"off"}', 'u-owner', TS)
    for (const s of RECORD_SWITCHES) expect(of('u-sato', s), s).toEqual([true, true, null])
  })
})

describe('the company\'s 最初の値 and the member\'s choice', () => {
  it('who never chose follows the company; a choice stays when the company changes its value', () => {
    expect(switches.setMine(m('u-sato'), { switch: 'tasks', value: 'on' }).ok).toBe(true)
    expect(switches.setDefault(owner(), { switch: 'tasks', value: 'off' }).ok).toBe(true)
    expect(of('u-sato', 'tasks')).toEqual([true, true, 'on'])
    expect(of('u-tanaka', 'tasks')).toEqual([false, false, null])
    switches.setDefault(owner(), { switch: 'tasks', value: 'on' })
    expect(of('u-tanaka', 'tasks')).toEqual([true, true, null])
  })

  it('one change keeps the others, the member\'s and the company\'s; only what was chosen is stored', () => {
    switches.setMine(m('u-sato'), { switch: 'tasks', value: 'off' })
    switches.setMine(m('u-sato'), { switch: 'meetings', value: 'hidden' })
    switches.setDefault(owner(), { switch: 'decisions', value: 'off' })
    switches.setDefault(owner(), { switch: 'projects', value: 'off' })
    expect(JSON.parse(source.forCompany('a').tasks.memberRecordSwitches('u-sato')!)).toEqual({ tasks: 'off', meetings: 'hidden' })
    expect(switches.defaults(owner()).defaults).toEqual({ tasks: 'on', meetings: 'on', messages: 'on', replyRequests: 'on', decisions: 'off', projects: 'off' })
  })

  it('a bad body or a hidden that is not 会議\'s changes nothing', () => {
    for (const body of [null, [], {}, { switch: 'nothing', value: 'off' }, { switch: 'tasks', value: false }, { switch: 'messages', value: 'hidden' }, { switch: 'toString', value: 'off' }]) {
      expect(switches.setMine(m('u-sato'), body), JSON.stringify(body)).toMatchObject({ ok: false, kind: 'bad-request' })
      expect(switches.setDefault(owner(), body), JSON.stringify(body)).toMatchObject({ ok: false, kind: 'bad-request' })
    }
    expect(source.forCompany('a').tasks.memberRecordSwitches('u-sato')).toBeNull()
    expect(source.forCompany('a').tasks.companyRecordSwitches()).toBeNull()
  })

  it('a member cannot set the company\'s value (nothing stored, nobody told)', () => {
    expect(switches.setDefault(m('u-sato'), { switch: 'tasks', value: 'off' })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(source.forCompany('a').tasks.companyRecordSwitches()).toBeNull()
    expect(told).toEqual([])
    expect([switches.defaults(m('u-sato')).canEdit, switches.defaults(m('u-x', 'a', 'admin')).canEdit]).toEqual([false, true])
  })

  it('one member\'s choice and one company\'s value reach nobody else; a change tells only those it concerns', () => {
    switches.setMine(m('u-sato'), { switch: 'tasks', value: 'off' })
    switches.setDefault(owner('b'), { switch: 'messages', value: 'off' })
    expect(of('u-tanaka', 'tasks')).toEqual([true, true, null])
    expect(of('u-sato', 'tasks', 'b')).toEqual([true, true, null])
    expect(of('u-sato', 'messages')).toEqual([true, true, null])
    expect(told).toEqual([['a', 'u-sato'], ['b', null]])
  })

  it('a member who leaves takes their choices with them, in that company only', () => {
    for (const co of ['a', 'b']) switches.setMine(m('u-sato', co), { switch: 'tasks', value: 'off' })
    source.forCompany('a').tasks.removeMember('u-sato', 'u-owner', TS)
    expect(of('u-sato', 'tasks')).toEqual([true, true, null])
    expect(of('u-sato', 'tasks', 'b')).toEqual([false, false, 'off'])
  })
})

describe('how many screens a change of the company\'s value changes', () => {
  it('counts the current members who never chose that switch; a leaver\'s or another company\'s choice is not counted', () => {
    const join = (userId: string, co = 'a', role = 'member') => conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}-${userId}`, userId, co, role, TS, TS)
    join('u-owner', 'a', 'owner'); join('u-sato'); join('u-tanaka'); join('u-sato', 'b')
    switches.setMine(m('u-sato'), { switch: 'tasks', value: 'on' })
    switches.setMine(m('u-sato', 'b'), { switch: 'meetings', value: 'off' })
    // Someone no longer a member whose row was left behind (removeMember forgets it; a damaged world may not).
    source.forCompany('a').tasks.saveMemberRecordSwitches('u-gone', '{"meetings":"off"}', TS)
    const following = switches.defaults(owner()).following!
    expect(following.tasks).toBe(2)
    expect(following.meetings).toBe(3)
    // 使わない ↔ 使う reaches everyone, those who chose included: the company's members, not who never chose.
    expect(switches.defaults(owner()).members).toBe(3)
    // The company's own value does not count as a choice.
    switches.setDefault(owner(), { switch: 'meetings', value: 'hidden' })
    expect(switches.defaults(owner()).following!.meetings).toBe(3)
  })

  it('a member does not learn how many others chose', () => {
    expect(switches.defaults(m('u-sato'))).not.toHaveProperty('following')
    expect(switches.defaults(m('u-sato'))).not.toHaveProperty('members')
    expect(switches.defaults(m('u-x', 'a', 'admin')).following).toBeDefined()
  })
})
