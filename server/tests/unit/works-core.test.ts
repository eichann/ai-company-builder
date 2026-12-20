/**
 * 「任せた仕事」's one-liners (shared/core/works.ts `workLine`, design 2026-12-19 §3.1): what is finished and what comes next
 * before where it runs, the stop said as a stop, and the cloud promised only when it can take the work.
 */
import { describe, expect, it } from 'vitest'
import { WORK_MOVES, workLine, workMoveAllowed, type WorkLineFacts } from '../../../shared/core/works'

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
    expect(workLine({ ...base, state: 'waiting', runner: null, cloud: 'NOT_CONNECTED' })).toBe('接続が切れました。保存済みの8社分は残っています。PCでアプリを開くと続きから始めます。')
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
