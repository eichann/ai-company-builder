/**
 * The state machine of an execution run of 「AI の番」 (shared/core/ai-run-machine.ts): which columns each state has
 * (one table, which the TS type, the reader and the database's triggers are made from), the one transition function,
 * and that every write of a run's state goes through it. The decisions are the test names; each guard was broken once
 * in the PR and a test here failed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { AI_RUN_STATES, AI_RUN_FAILURE_CLASSES, AI_RUN_TEMPORARY_LIMIT, type AiRunState } from '../../shared/core/ai-runs'
import { AI_RUN_SHAPES, nextRun, parseAiRunPhase, startRun, type AiRunHappening, type AiRunPhase } from '../../shared/core/ai-run-machine'
import type { AiRunRow } from '../../src/ports/ai-runs'

const T0 = Date.parse('2026-12-20T00:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const MIN = 60_000

/** A new run claimed by `pc-a` until T0 + 5 minutes (the machine's own start). */
function claimed(): AiRunRow {
  return startRun<AiRunRow>({
    id: 'run-1', subject: { kind: 'record', id: 'task-1' }, step: 'minutes-reading', userId: 'u-alice', conversationId: 'conv-1',
    pluginVersion: null, stepsVersion: null, procedure: null, createdAt: iso(T0),
  }, { deviceId: 'pc-a', expiresAt: iso(T0 + 5 * MIN) }, iso(T0)).after
}
const take = { userId: 'u-alice', conversationId: 'conv-2', pluginVersion: null, stepsVersion: null, procedure: null }
/** The run after `e`, which must move. */
function moved(run: AiRunRow, e: AiRunHappening): AiRunRow {
  const next = nextRun(run, e)
  if (!next.ok) throw new Error(`refused: ${next.refused}`)
  return next.move.after
}
const finish = (run: AiRunRow, failure: { class: typeof AI_RUN_FAILURE_CLASSES[number]; code: string | null } | null, nowMs = T0 + MIN, unsettled = false) =>
  nextRun(run, { kind: 'finish', generation: run.generation, nowMs, at: iso(nowMs), failure, unsettled })

describe('クラウドへの手渡し（クラウド実行 Level 2）', () => {
  it('手渡しは持っている今の世代でだけ。実行権を返して誰も持たない状態になり、世代は次の引き受けで上がる', () => {
    const run = claimed()
    expect(nextRun(run, { kind: 'hand_over', generation: 2, nowMs: T0 + MIN, at: iso(T0 + MIN), unsettled: false })).toEqual({ ok: false, refused: 'superseded' })
    expect(nextRun(run, { kind: 'hand_over', generation: 1, nowMs: T0 + 5 * MIN, at: iso(T0 + 5 * MIN), unsettled: false })).toEqual({ ok: false, refused: 'superseded' })
    const handed = moved(run, { kind: 'hand_over', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), unsettled: false })
    expect(handed).toMatchObject({ state: 'open', deviceId: null, claimExpiresAt: null, generation: 1 })
    // The old holder's renew and finish are refused from here.
    expect(nextRun(handed, { kind: 'renew', generation: 1, nowMs: T0 + 2 * MIN, at: iso(T0 + 2 * MIN), expiresAt: iso(T0 + 7 * MIN) })).toEqual({ ok: false, refused: 'superseded' })
    expect(finish(handed, null, T0 + 2 * MIN)).toEqual({ ok: false, refused: 'superseded' })
    const cloud = moved(handed, { kind: 'claim', deviceId: 'cloud-runner-a', nowMs: T0 + 3 * MIN, at: iso(T0 + 3 * MIN), expiresAt: iso(T0 + 8 * MIN), unsettled: false, take })
    expect(cloud).toMatchObject({ state: 'running', deviceId: 'cloud-runner-a', generation: 2 })
  })

  it('手渡しは一時的な失敗の回数を消さない（人の「もう一度」ではない）', () => {
    const run = { ...claimed(), attempts: 2 }
    expect(moved(run, { kind: 'hand_over', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), unsettled: false })).toMatchObject({ state: 'open', attempts: 2 })
  })

  it('外の操作が途中なら、手渡しにせず人が確かめるまで待つ', () => {
    expect(moved(claimed(), { kind: 'hand_over', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), unsettled: true })).toMatchObject({ state: 'waiting_reconcile', failureClass: 'unknown-result' })
  })
})

describe('実行の完了は、権利を持っている間だけ', () => {
  it('権利の切れた実行は、完了に移れない（だれも引き受け直していなくても）', () => {
    const run = claimed()
    expect(finish(run, null, T0 + 5 * MIN)).toEqual({ ok: false, refused: 'superseded' })
    expect(finish(run, null, T0 + 6 * MIN)).toEqual({ ok: false, refused: 'superseded' })
    expect(finish(run, null, T0 + 4 * MIN).ok).toBe(true)
  })

  it('ほかの世代（引き受け直される前）の実行は、完了に移れない', () => {
    const run = claimed()
    expect(nextRun(run, { kind: 'finish', generation: 2, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: null, unsettled: false }))
      .toEqual({ ok: false, refused: 'superseded' })
  })

  it('権利の切れた実行は、延長もできない', () => {
    const run = claimed()
    expect(nextRun(run, { kind: 'renew', generation: 1, nowMs: T0 + 5 * MIN, at: iso(T0 + 5 * MIN), expiresAt: iso(T0 + 10 * MIN) })).toEqual({ ok: false, refused: 'superseded' })
    expect(moved(run, { kind: 'renew', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), expiresAt: iso(T0 + 6 * MIN) }).claimExpiresAt).toBe(iso(T0 + 6 * MIN))
  })

  it('結果の分からない外への操作が残っていれば、「終わった」と言われても確かめ待ちになる', () => {
    const next = moved(claimed(), { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: null, unsettled: true })
    expect(next).toMatchObject({ state: 'waiting_reconcile', failureClass: 'unknown-result', failureCode: 'RESULT_UNKNOWN', closedAt: null, deviceId: null })
  })
})

describe('失敗は、その種類の行き先へ', () => {
  it('権限が足りない失敗は設定待ち、入力の不足は人の確認待ち、結果が分からないものは確かめ待ち', () => {
    const run = claimed()
    const to = (cls: typeof AI_RUN_FAILURE_CLASSES[number]) => { const n = finish(run, { class: cls, code: 'X' }); if (!n.ok) throw new Error(n.refused); return n.move.after.state }
    expect(to('permission')).toBe('waiting_setup')
    expect(to('bad-input')).toBe('waiting_person')
    expect(to('unknown-result')).toBe('waiting_reconcile')
    expect(to('temporary')).toBe('retry_later')
  })

  it(`一時的な失敗が ${AI_RUN_TEMPORARY_LIMIT} 回続くと、もう自動では試さず人の確認待ちになる`, () => {
    let run = claimed()
    for (let i = 1; i < AI_RUN_TEMPORARY_LIMIT; i++) {
      run = moved(run, { kind: 'finish', generation: run.generation, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: { class: 'temporary', code: 'BUSY' }, unsettled: false })
      expect(run.state).toBe('retry_later')
      run = moved(run, { kind: 'claim', deviceId: 'pc-a', nowMs: T0 + 24 * 60 * MIN, at: iso(T0 + 24 * 60 * MIN), expiresAt: iso(T0 + 24 * 60 * MIN + 5 * MIN), unsettled: false, take })
    }
    const last = moved(run, { kind: 'finish', generation: run.generation, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: { class: 'temporary', code: 'BUSY' }, unsettled: false })
    expect(last).toMatchObject({ state: 'waiting_person', failureClass: 'temporary', failureCode: 'REPEATED_TEMPORARY', retryAt: null })
  })
})

describe('待つために終わる回と、待っていた物が来た時', () => {
  const wait = (run: AiRunRow, at = T0 + MIN, more: { generation?: number; unsettled?: boolean } = {}) =>
    nextRun(run, { kind: 'wait', generation: 1, nowMs: at, at: iso(at), unsettled: false, code: 'WAITING_ANSWER', ...more })
  const waiting = () => moved(claimed(), { kind: 'wait', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), unsettled: false, code: 'WAITING_ANSWER' })
  const came = (run: AiRunRow, more: { generation?: number; code?: string } = {}) => nextRun(run, { kind: 'waited', generation: 1, at: iso(T0 + 2 * MIN), code: 'WAITING_ANSWER', ...more })

  it('待てるのは、持っている今の世代だけ。結果の分からない外の操作が残っていれば待てない', () => {
    expect(waiting()).toMatchObject({ state: 'waiting_person', deviceId: null, claimExpiresAt: null, failureCode: 'WAITING_ANSWER' })
    expect(wait(claimed(), T0 + 5 * MIN)).toEqual({ ok: false, refused: 'superseded' })
    expect(wait(claimed(), T0 + MIN, { generation: 2 })).toEqual({ ok: false, refused: 'superseded' })
    expect(wait(claimed(), T0 + MIN, { unsettled: true })).toEqual({ ok: false, refused: 'needs_reconcile' })
  })

  it('続けられるのは、その待ちのまま止まっている時だけ（ほかの理由の停止・別の世代・もう動いた実行は、そのまま）', () => {
    expect(came(waiting())).toMatchObject({ ok: true, move: { after: { state: 'open', generation: 1, failureCode: null } } })
    const stopped = moved(claimed(), { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: { class: 'bad-input', code: 'NO_FILE' }, unsettled: false })
    for (const [run, more] of [[stopped, {}], [waiting(), { generation: 2 }], [waiting(), { code: 'ANOTHER' }], [claimed(), {}], [moved(waiting(), { kind: 'asked_again', at: iso(T0 + 2 * MIN) }), {}]] as const) {
      expect(came(run, more)).toEqual({ ok: false, refused: 'unchanged' })
    }
  })
})

describe('引き受けは、だれも持っていない実行だけ', () => {
  const done = () => moved(claimed(), { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: null, unsettled: false })
  const claim = (run: AiRunRow, deviceId: string, nowMs: number, unsettled = false) =>
    nextRun(run, { kind: 'claim', deviceId, nowMs, at: iso(nowMs), expiresAt: iso(nowMs + 5 * MIN), unsettled, take })

  it('ほかの PC が持っている（期限内の）実行は、引き受けられない', () => {
    expect(claim(claimed(), 'pc-b', T0 + MIN)).toEqual({ ok: false, refused: 'claimed' })
    const taken = claim(claimed(), 'pc-b', T0 + 6 * MIN)
    expect(taken.ok && taken.move.after).toMatchObject({ state: 'running', generation: 2, deviceId: 'pc-b' })
  })

  it('終わった実行は、もう一度引き受けられない', () => {
    expect(claim(done(), 'pc-a', T0 + 2 * MIN)).toEqual({ ok: false, refused: 'done' })
  })

  it('再試行の時刻より前の実行は、引き受けられない', () => {
    const later = moved(claimed(), { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: { class: 'temporary', code: null }, unsettled: false })
    expect(claim(later, 'pc-a', T0 + 2 * MIN)).toEqual({ ok: false, refused: 'waiting' })
    expect(claim(later, 'pc-a', T0 + 7 * MIN).ok).toBe(true)
  })

  it('人を待っている実行は、引き受けられない（「もう一度」が先）', () => {
    const waiting = moved(claimed(), { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: { class: 'bad-input', code: null }, unsettled: false })
    expect(claim(waiting, 'pc-a', T0 + 2 * MIN)).toEqual({ ok: false, refused: 'waiting' })
  })

  it('前の PC の操作の結果が分からない実行は、引き受けると確かめ待ちになる（AI は進めない）', () => {
    const next = claim(claimed(), 'pc-b', T0 + 6 * MIN, true)
    expect(next.ok && next.move.after).toMatchObject({ state: 'waiting_reconcile', deviceId: null, claimExpiresAt: null, generation: 1 })
  })
})

describe('人の「もう一度」と確かめ', () => {
  it('終わった実行に「もう一度」は押せない', () => {
    const done = moved(claimed(), { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: null, unsettled: false })
    expect(nextRun(done, { kind: 'give_back', nowMs: T0 + 2 * MIN, at: iso(T0 + 2 * MIN), unsettled: false })).toEqual({ ok: false, refused: 'done' })
  })

  it('PC が持っている（期限内の）実行に「もう一度」は押せない', () => {
    expect(nextRun(claimed(), { kind: 'give_back', nowMs: T0 + MIN, at: iso(T0 + MIN), unsettled: false })).toEqual({ ok: false, refused: 'claimed' })
  })

  it('結果の分からない操作が残る実行は、全部確かめるまで AI の番に戻らない', () => {
    const waiting = moved(claimed(), { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: null, unsettled: true })
    expect(nextRun(waiting, { kind: 'reconciled', at: iso(T0 + 2 * MIN), unsettled: true, mayGoOn: true })).toEqual({ ok: false, refused: 'unchanged' })
    expect(nextRun(waiting, { kind: 'give_back', nowMs: T0 + 2 * MIN, at: iso(T0 + 2 * MIN), unsettled: true })).toEqual({ ok: false, refused: 'needs_reconcile' })
    expect(moved(waiting, { kind: 'reconciled', at: iso(T0 + 2 * MIN), unsettled: false, mayGoOn: true })).toMatchObject({ state: 'open', failureClass: null })
  })

  it('閉じるのは終わっていない実行だけ（終わった実行はそのまま）', () => {
    const done = moved(claimed(), { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure: null, unsettled: false })
    expect(nextRun(done, { kind: 'closed', at: iso(T0 + 2 * MIN) })).toEqual({ ok: false, refused: 'unchanged' })
    expect(moved(claimed(), { kind: 'closed', at: iso(T0 + 2 * MIN) })).toMatchObject({ state: 'done', closedAt: iso(T0 + 2 * MIN), deviceId: null })
  })
})

/** Every value each column takes in the combinations below. */
const COLUMN_VALUES = {
  deviceId: [null, 'pc-a'],
  claimExpiresAt: [null, iso(T0)],
  failureClass: [null, ...AI_RUN_FAILURE_CLASSES, 'not-a-class'],
  retryAt: [null, iso(T0)],
  closedAt: [null, iso(T0)],
} as const
function* combinations(): Generator<{ state: string; deviceId: string | null; claimExpiresAt: string | null; failureClass: string | null; retryAt: string | null; closedAt: string | null }> {
  for (const state of [...AI_RUN_STATES, 'paused'])
    for (const deviceId of COLUMN_VALUES.deviceId)
      for (const claimExpiresAt of COLUMN_VALUES.claimExpiresAt)
        for (const failureClass of COLUMN_VALUES.failureClass)
          for (const retryAt of COLUMN_VALUES.retryAt)
            for (const closedAt of COLUMN_VALUES.closedAt) yield { state, deviceId, claimExpiresAt, failureClass, retryAt, closedAt }
}

describe('状態ごとの列は、ひとつの表から（TS とデータベースが同じ行を断る）', () => {
  let conn: Database.Database
  beforeEach(() => {
    conn = new Database(':memory:')
    initDatabase(conn)
    conn.pragma('foreign_keys = OFF')
  })

  it('データベースが受け付ける行と、TS が読める行は、どの組み合わせでも同じ', () => {
    const insert = conn.prepare(`INSERT INTO ai_runs (company_id, id, record_id, step, user_id, state, generation, device_id, claim_expires_at, failure_class, retry_at, closed_at, created_at, updated_at)
      VALUES ('a', ?, 'task-1', ?, 'u', ?, 1, ?, ?, ?, ?, ?, ?, ?)`)
    let n = 0
    let accepted = 0
    for (const c of combinations()) {
      n++
      let db = true
      try { insert.run(`r${n}`, `s${n}`, c.state, c.deviceId, c.claimExpiresAt, c.failureClass, c.retryAt, c.closedAt, iso(T0), iso(T0)) } catch (e) {
        expect(String(e)).toMatch(/ai_runs: the state and its columns disagree|CHECK constraint/)
        db = false
      }
      expect(db, JSON.stringify(c)).toBe(parseAiRunPhase(c) !== null)
      if (db) accepted++
    }
    // Every state has at least one row it allows.
    expect(accepted).toBeGreaterThan(AI_RUN_STATES.length)
  })

  it('データベースは、状態と列の合わない書き換えも断る（終わったのに閉じていない・待っているのに PC が持っている）', () => {
    const run = claimed()
    conn.prepare(`INSERT INTO ai_runs (company_id, id, record_id, step, user_id, state, generation, device_id, claim_expires_at, created_at, updated_at)
      VALUES ('a', 'run-1', 'task-1', 's', 'u', 'running', 1, 'pc-a', ?, ?, ?)`).run(run.claimExpiresAt, iso(T0), iso(T0))
    expect(() => conn.prepare("UPDATE ai_runs SET state = 'done' WHERE id = 'run-1'").run()).toThrow(/state and its columns disagree/)
    expect(() => conn.prepare("UPDATE ai_runs SET state = 'waiting_person', failure_class = 'bad-input' WHERE id = 'run-1'").run()).toThrow(/state and its columns disagree/)
    expect(() => conn.prepare("UPDATE ai_runs SET closed_at = ? WHERE id = 'run-1'").run(iso(T0))).toThrow(/state and its columns disagree/)
    conn.prepare("UPDATE ai_runs SET state = 'done', device_id = NULL, claim_expires_at = NULL, closed_at = ? WHERE id = 'run-1'").run(iso(T0))
    // A value that is not text is not a holder or a time (the reader reads text only).
    expect(() => conn.prepare(`INSERT INTO ai_runs (company_id, id, record_id, step, user_id, state, generation, device_id, created_at, updated_at)
      VALUES ('a', 'run-2', 'task-2', 's', 'u', 'running', 1, X'01', ?, ?)`).run(iso(T0), iso(T0))).toThrow(/state and its columns disagree/)
  })
})

describe('どの状態にどのできごとが来ても、表にない行は作られない', () => {
  /** One run in each state, reached the way the app reaches it. */
  function oneOfEach(): Record<AiRunState, AiRunRow> {
    const run = claimed()
    const f = (failure: Parameters<typeof finish>[1], unsettled = false) => moved(run, { kind: 'finish', generation: 1, nowMs: T0 + MIN, at: iso(T0 + MIN), failure, unsettled })
    const waitingReconcile = f(null, true)
    return {
      running: run,
      open: moved(waitingReconcile, { kind: 'reconciled', at: iso(T0 + 2 * MIN), unsettled: false, mayGoOn: true }),
      retry_later: f({ class: 'temporary', code: null }),
      waiting_setup: f({ class: 'permission', code: null }),
      waiting_person: f({ class: 'bad-input', code: null }),
      waiting_reconcile: waitingReconcile,
      done: f(null),
    }
  }
  const happenings = (nowMs: number): AiRunHappening[] => [
    { kind: 'claim', deviceId: 'pc-b', nowMs, at: iso(nowMs), expiresAt: iso(nowMs + 5 * MIN), unsettled: false, take },
    { kind: 'claim', deviceId: 'pc-b', nowMs, at: iso(nowMs), expiresAt: iso(nowMs + 5 * MIN), unsettled: true, take },
    { kind: 'renew', generation: 1, nowMs, at: iso(nowMs), expiresAt: iso(nowMs + 5 * MIN) },
    ...[null, ...AI_RUN_FAILURE_CLASSES.map(c => ({ class: c, code: null }))].flatMap(failure => [false, true].map(unsettled =>
      ({ kind: 'finish', generation: 1, nowMs, at: iso(nowMs), failure, unsettled }) as AiRunHappening)),
    { kind: 'give_back', nowMs, at: iso(nowMs), unsettled: false },
    { kind: 'give_back', nowMs, at: iso(nowMs), unsettled: true },
    { kind: 'hand_over', generation: 1, nowMs, at: iso(nowMs), unsettled: false },
    { kind: 'hand_over', generation: 1, nowMs, at: iso(nowMs), unsettled: true },
    { kind: 'wait', generation: 1, nowMs, at: iso(nowMs), unsettled: false, code: 'WAITING_ANSWER' },
    { kind: 'waited', generation: 1, at: iso(nowMs), code: 'WAITING_ANSWER' },
    { kind: 'asked_again', at: iso(nowMs) },
    { kind: 'reconciled', at: iso(nowMs), unsettled: false, mayGoOn: true },
    { kind: 'reconciled', at: iso(nowMs), unsettled: false, mayGoOn: false },
    { kind: 'ended', at: iso(nowMs), code: 'TIME_LIMIT', unknown: false },
    { kind: 'ended', at: iso(nowMs), code: 'TIME_LIMIT', unknown: true },
    { kind: 'closed', at: iso(nowMs) },
    { kind: 'server_done', at: iso(nowMs) },
  ]

  it('どの組み合わせの答えも、表にある行か、断り（理由つき）', () => {
    const runs = oneOfEach()
    for (const s of AI_RUN_STATES) expect(parseAiRunPhase(runs[s]), s).not.toBeNull()
    for (const s of AI_RUN_STATES) {
      for (const nowMs of [T0 + 2 * MIN, T0 + 60 * MIN]) {
        for (const e of happenings(nowMs)) {
          const next = nextRun(runs[s], e)
          if (!next.ok) continue
          const after: AiRunPhase = next.move.after
          expect(parseAiRunPhase(after), `${s} × ${JSON.stringify(e)}`).not.toBeNull()
          expect(next.move.before).toEqual({ generation: runs[s].generation, state: s })
          // Closed exactly when done (the unique index of open runs reads closed_at).
          expect(after.closedAt !== null).toBe(after.state === 'done')
        }
      }
    }
  })

  it('表は状態ごとに1行（状態を足したら、その列も決める）', () => {
    expect(Object.keys(AI_RUN_SHAPES).sort()).toEqual([...AI_RUN_STATES].sort())
  })
})

describe('実行の状態を書く道は、遷移の関数を通るものだけ', () => {
  const SRC = path.resolve(__dirname, '../../src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap(d => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []))
  const rel = (f: string) => path.relative(SRC, f).split(path.sep).join('/')

  it('ai_runs を SQL で書くのは、その保管の1ファイルだけ（書き込みは AiRunMove を受け取る）', () => {
    const writers = files(SRC).filter(f => /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|REPLACE\s+INTO|DELETE\s+FROM)\s+ai_runs\b/i.test(fs.readFileSync(f, 'utf8'))).map(rel)
    expect(writers).toEqual(['adapters/sqlite/ai-runs.ts'])
    const port = fs.readFileSync(path.join(SRC, 'ports/ai-runs.ts'), 'utf8')
    expect(port).toMatch(/insert\(move: AiRunMove<AiRunRow>\): void/)
    expect(port).toMatch(/update\(move: AiRunMove<AiRunRow>\): boolean/)
  })

  it('実行の状態を動かすのは、この一覧の場所だけ（増やすときは遷移の関数を通して、ここに足す）', () => {
    // A run is written only with a move, and only the machine's `startRun` / `nextRun` make one (the class's factory is not
    // exported): the files that call them are every writer of a run's state.
    const writes = files(SRC).filter(f => {
      const text = fs.readFileSync(f, 'utf8')
      return /from '[^']*\/ai-run-machine'/.test(text) && /\b(?:startRun|nextRun)\s*[<(]/.test(text)
    }).map(rel).sort()
    // run-waits.ts: a turn that ends to wait for an answer, and what it waited for being there (`wait`, `waited`).
    // job-runs.ts: a cloud run's quota wait closes it (`closed`, クラウド実行 Level 1 PR 4).
    expect(writes).toEqual(['services/ai-runs.ts', 'services/job-occurrences.ts', 'services/job-retry.ts', 'services/job-runs.ts', 'services/run-waits.ts'])
    const machine = fs.readFileSync(path.resolve(SRC, '../../shared/core/ai-run-machine.ts'), 'utf8')
    expect(machine).not.toMatch(/export\s+(?:let|const|function)\s+makeMove/)
    expect(machine).not.toMatch(/static\s+(?!\{)\w+\s*[<(]/)
    // No writer builds a run row by hand (a spread of a run with a new state) any more.
    for (const f of files(SRC).map(rel).filter(f => f.startsWith('services/'))) {
      const text = fs.readFileSync(path.join(SRC, f), 'utf8')
      expect(text, f).not.toMatch(/\.\.\.(?:run|open|released)\b[^}\n]*\bstate: '(?:running|open|retry_later|waiting_setup|waiting_person|waiting_reconcile|done)'/)
    }
  })
})
