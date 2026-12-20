/**
 * The state machine of an approval request (shared/core/approval-machine.ts): its closed set of states, the one
 * transition function the service asks before every write, the record engine's list and the database's check made
 * from it, and that no path writes an approval's state another way. The decisions are the test names; each guard was
 * broken once in the PR and a test here failed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { APPROVAL_ACTIONS, APPROVAL_STATES, approvalNext, approvalTransitions, parseApprovalState, type ApprovalAction, type ApprovalState } from '../../shared/core/approval-machine'
import { SERVICE_TRANSITIONS, serviceTransitionAllowed } from '../../shared/core/core-types'

const TS = '2026-12-20T00:00:00.000Z'
const moved = (from: ApprovalState, action: ApprovalAction) => { const n = approvalNext(from, action); return n.ok ? n.to : null }

describe('決まった承認のお願いは、もう動かない', () => {
  it('承認済みの承認は、もう一度承認できない（差し戻し・古くする・取り下げも）', () => {
    for (const action of ['approve', 'send_back', 'mark_stale', 'withdraw', 'same_as_existing'] as const) expect(moved('approved', action), action).toBeNull()
  })

  it('古くなった・取り下げた・うまくいかなかったお願いは、どの操作でも動かない', () => {
    for (const from of ['stale', 'withdrawn', 'failed'] as const) for (const action of APPROVAL_ACTIONS) expect(moved(from, action), `${from} × ${action}`).toBeNull()
  })

  it('承認・差し戻し・古くするのは、承認待ちのお願いだけ', () => {
    for (const from of APPROVAL_STATES) {
      expect(moved(from, 'approve') !== null, from).toBe(from === 'pending')
      expect(moved(from, 'send_back') !== null, from).toBe(from === 'pending')
      expect(moved(from, 'mark_stale') !== null, from).toBe(from === 'pending')
    }
  })

  it('差し戻されたお願いは、取り下げる（「同じもの」も）ことだけできる', () => {
    expect(APPROVAL_ACTIONS.filter(a => moved('sent_back', a) !== null).sort()).toEqual(['same_as_existing', 'withdraw'])
    expect(moved('sent_back', 'withdraw')).toBe('withdrawn')
  })

  it('うまくいかなかったと記すのは、承認待ちか承認済みのお願いだけ（承認は一度だけ使われる）', () => {
    expect(APPROVAL_STATES.filter(s => moved(s, 'mark_failed') !== null)).toEqual(['pending', 'approved'])
  })

  it('状態は6つだけ（打ち間違い・知らない言葉は状態にならない）', () => {
    for (const s of APPROVAL_STATES) expect(parseApprovalState(s)).toBe(s)
    for (const v of ['Approved', 'approve', 'sent-back', '', null, 1]) expect(parseApprovalState(v), String(v)).toBeNull()
  })
})

describe('記録の仕組みの一覧とデータベースは、同じ表から', () => {
  it('記録の仕組みが許す動きは、この表の動きとちょうど同じ', () => {
    expect(SERVICE_TRANSITIONS.approval).toEqual(approvalTransitions())
    for (const from of APPROVAL_STATES) {
      for (const to of APPROVAL_STATES) {
        if (from === to) continue
        const byTable = APPROVAL_ACTIONS.some(a => moved(from, a) === to)
        expect(serviceTransitionAllowed('approval', from, to), `${from} → ${to}`).toBe(byTable)
      }
    }
  })

  it('データベースは、6つの状態の間で表にない動き（承認済みをもう一度承認待ちに、など）を断る（会社が足した状態には口を出さない）', () => {
    const conn = new Database(':memory:')
    initDatabase(conn)
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u', TS, TS)
    let n = 0
    const request = (state: string, type = 'approval') => {
      const id = `${type}-${String(++n).padStart(10, '0')}`
      conn.prepare(`INSERT INTO records (company_id, id, type, scope_id, path, folder, personal_owner, title, created_at, updated_at)
        VALUES ('a', ?, ?, NULL, NULL, NULL, NULL, 'お願い', ?, ?)`).run(id, type, TS, TS)
      conn.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES ('a', ?, ?, '{}', 1, ?)").run(id, state, TS)
      return id
    }
    const move = (id: string, to: string) => conn.prepare("UPDATE record_state SET state = ?, version = version + 1 WHERE company_id = 'a' AND record_id = ?").run(to, id)
    for (const from of APPROVAL_STATES) {
      for (const to of [...APPROVAL_STATES, 'paused']) {
        const id = request(from)
        const allowed = to === from || to === 'paused' || APPROVAL_ACTIONS.some(a => moved(from, a) === to)
        let db = true
        try { move(id, to) } catch (e) { expect(String(e)).toMatch(/an approval request does not move so/); db = false }
        expect(db, `${from} → ${to}`).toBe(allowed)
      }
    }
    // A state a company's type added moves on as before (and back): not this table's.
    move(request('paused'), 'pending')
    // Another type's states are not this table's.
    move(request('todo', 'task'), 'done')
  })
})

describe('承認のお願いの状態を書く道は、遷移の関数を通るものだけ', () => {
  const SRC = path.resolve(__dirname, '../../src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap(d => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []))

  it('承認のお願いを動かすのは承認の係だけで、次の状態は遷移の関数の答え（文字で書いた状態を渡さない）', () => {
    const service = fs.readFileSync(path.join(SRC, 'services/approvals.ts'), 'utf8')
    // Every state change's `to` is the machine's answer (`<next>.to`), or null (no state change: a Skill placed).
    const tos = [...service.matchAll(/\bto: ([^,}\n]+)/g)].map(m => m[1].trim())
    expect(tos.length).toBeGreaterThanOrEqual(7)
    for (const to of tos) expect(to, to).toMatch(/^(?:\w+\.to|null)$/)
    expect(service).not.toMatch(/\bto: '(?:pending|approved|sent_back|stale|withdrawn|failed)'/)
    // No other server file names an approval's state change.
    const others = files(SRC).filter(f => !f.endsWith(path.join('services', 'approvals.ts')))
      .filter(f => /action: '(?:approve|send_back|mark_stale|same_as_existing|mark_failed)'/.test(fs.readFileSync(f, 'utf8')))
    expect(others.map(f => path.relative(SRC, f))).toEqual([])
  })
})
