/**
 * 「任せた仕事」's one-liners (shared/core/works.ts `workLine`, design 2026-12-19 §3.1): what is finished and what comes next
 * before where it runs, the stop said as a stop, and the cloud promised only when it can take the work.
 */
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { migrateWorkResult } from '../../src/db/schema/works'
import { WORK_CLOUD_REASON_WORDS, WORK_CLOUD_WAITS, WORK_CLOUD_WAIT_WORDS, WORK_KINDS, WORK_MOVES, WORK_PLACES, workCloudWaitOf, workLine, workMoveAllowed, workStart, type WorkCloudReason, type WorkLineFacts } from '../../../shared/core/works'

const base: WorkLineFacts = { state: 'running', place: 'auto', kind: 'company', runner: 'pc', progress: { done: 8, total: 30, unit: '社', step: '調査' }, cloud: null, readerChecks: false }

describe('任せた仕事の1行は、済んだことと次のことを平らな言葉で言う', () => {
  it('PCで動いていてクラウドが引き継げるときだけ「PCを閉じても続けられます」と言う', () => {
    expect(workLine(base)).toBe('30社中8社の調査が完了しました。PCを閉じても続けられます。')
    expect(workLine({ ...base, cloud: 'NOT_CONNECTED' })).toBe('30社中8社の調査が完了しました。このPCで動いています。閉じると、次に開くまで待ちます。')
  })

  it('PCにあるものを使う仕事は、閉じると次に開くまで待つと言う', () => {
    expect(workLine({ ...base, kind: 'this_pc', cloud: 'NEEDS_THIS_PC' })).toBe('30社中8社の調査が完了しました。このPCにあるものを使っています。閉じると、次に開くまで待ちます。')
  })

  it('接続が切れて引き継げるときは、保存済みの分を確かめて再開を準備していると言う', () => {
    expect(workLine({ ...base, state: 'waiting', runner: null })).toBe('接続が切れました。保存済みの8社分を確認し、再開を準備しています。')
    expect(workLine({ ...base, state: 'waiting', runner: null, cloud: 'NOT_CONNECTED' })).toContain('保存済みの8社分は残っています。まだ始まっていません。クラウドに、あなたの AI の契約')
  })

  it('クラウドで動いているときと、確認を待つとき', () => {
    expect(workLine({ ...base, runner: 'cloud' })).toBe('30社中8社の調査が完了しました。クラウドで続けています。PCを閉じていても進みます。')
    expect(workLine({ ...base, state: 'check' })).toBe('できあがりました。確認を待っています。')
    expect(workLine({ ...base, state: 'check', readerChecks: true })).toBe('できあがりました。確認をお願いします。')
  })

  it('止めた仕事は、止めたとだけ言い、続くとは言わない', () => {
    expect(workLine({ ...base, state: 'stopped', runner: null })).toBe('止めました。この仕事は、もう動きません。')
    for (const s of ['done', 'stopped', 'dropped'] as const) {
      for (const move of Object.keys(WORK_MOVES) as Array<keyof typeof WORK_MOVES>) expect(workMoveAllowed(move, s), `${move} from ${s}`).toBe(false)
    }
  })
})

describe('始められる場所の答えは1つ（workStart）で、どの1行もそれを超えて約束しない', () => {
  const reasons = Object.keys(WORK_CLOUD_REASON_WORDS) as WorkCloudReason[]
  it('今始められるのはクラウドだけ。始められないときは場所を出さず、理由と代わりにすることを言う', () => {
    const facts = { kind: 'company' as const, offered: true, connected: true, stopped: false }
    expect(workStart(facts)).toEqual({ places: ['cloud'], reason: null, text: '' })
    for (const [f, reason] of [[{ kind: 'this_pc' as const }, 'NEEDS_THIS_PC'], [{ offered: false }, 'NOT_OFFERED'], [{ connected: false }, 'NOT_CONNECTED'], [{ stopped: true }, 'STOPPED']] as const) {
      expect(workStart({ ...facts, ...f })).toEqual({ places: [], reason, text: WORK_CLOUD_REASON_WORDS[reason] })
    }
  })

  it('待ちの仕事の1行は、どんな場所・種類・理由でも「PCでアプリを開くと始まる」と言わない', () => {
    for (const place of WORK_PLACES) for (const kind of WORK_KINDS) for (const cloud of [null, ...reasons]) for (const progress of [null, base.progress]) for (const state of ['draft', 'waiting'] as const) {
      expect(workLine({ ...base, state, runner: null, place, kind, cloud, progress }), `${state}/${place}/${kind}/${cloud}`).not.toMatch(/開くと|開いても/)
    }
  })
})

describe('クラウドが仕事を受けなかった理由は、決まった短い理由にまとめ、本人には一言と次にすることで言う', () => {
  it('実行係・配る側の答えは、決まった理由のどれかになる（知らない答えは「始められませんでした」、答えそのものは残さない）', () => {
    expect(workCloudWaitOf('NOT_CONNECTED')).toBe('NOT_CONNECTED')
    expect(workCloudWaitOf('REVOKED')).toBe('RUNNER_STOPPED')
    expect(workCloudWaitOf('DAILY_LIMIT')).toBe('DAY_LIMIT')
    expect(workCloudWaitOf('RUNNER_NOT_SET_UP')).toBe('NOT_SET_UP')
    expect(workCloudWaitOf('QUOTA_WAIT')).toBe('QUOTA_WAIT')
    expect(workCloudWaitOf('OUTSIDE_WINDOW')).toBe('OUTSIDE_WINDOW')
    expect(workCloudWaitOf('DAY_LIMIT')).toBe('DAY_LIMIT')
    for (const busy of ['BUSY', 'COMPANY_BUSY', 'CAPACITY']) expect(workCloudWaitOf(busy)).toBe('BUSY')
    expect(workCloudWaitOf('CLOUD_NOT_SET_UP')).toBe('NOT_SET_UP')
    for (const other of ['START_NOT_ANSWERED', 'NO_ANSWER', 'SOMETHING_NEW', '<script>', '']) expect(workCloudWaitOf(other)).toBe('NOT_STARTED')
  })

  it('「クラウド」の仕事がつないでいないため待つときは、なぜ待つかと、PCのアプリの設定でつなぐことを言う', () => {
    const line = workLine({ ...base, state: 'waiting', runner: null, progress: null, place: 'cloud', cloudWait: 'NOT_CONNECTED' })
    expect(line).toContain('つながっていません')
    expect(line).toContain('設定')
    expect(line).not.toContain('始まるのを待っています')
  })

  it('保存した分があれば、残っていることも言う（PCで開けば始まるとは言わない）', () => {
    expect(workLine({ ...base, state: 'waiting', runner: null, cloudWait: 'QUOTA_WAIT' })).toBe(`保存済みの8社分は残っています。クラウドでまだ始められていません。${WORK_CLOUD_WAIT_WORDS.QUOTA_WAIT}`)
  })

  it('どの理由の言葉にも、機械の名前（大文字の符号）は出ない', () => {
    for (const w of WORK_CLOUD_WAITS) {
      expect(WORK_CLOUD_WAIT_WORDS[w].length).toBeGreaterThan(0)
      expect(WORK_CLOUD_WAIT_WORDS[w]).not.toMatch(/[A-Z_]{3,}/)
    }
  })
})

describe('すでにある会社の任せた仕事の表にも、理由の欄が足される（中身はそのまま）', () => {
  it('理由の欄が無い表に、何度動かしても一度だけ足し、決まった形の符号しか入らない', () => {
    const conn = new Database(':memory:')
    conn.exec('CREATE TABLE ai_works (company_id TEXT, id TEXT, result TEXT)')
    conn.prepare("INSERT INTO ai_works VALUES ('c', 'w', NULL)").run()
    migrateWorkResult(conn)
    migrateWorkResult(conn)
    const cols = (conn.prepare('PRAGMA table_info(ai_works)').all() as Array<{ name: string }>).map(c => c.name)
    expect(cols.filter(c => c === 'cloud_wait')).toHaveLength(1)
    conn.prepare("UPDATE ai_works SET cloud_wait = 'NOT_CONNECTED'").run()
    expect(() => conn.prepare("UPDATE ai_works SET cloud_wait = 'the runner said: login abc'").run()).toThrow()
    conn.close()
  })
})
