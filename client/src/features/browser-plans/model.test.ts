// What a 「ブラウザ操作」 plan's card says (model.ts; agent-browser.md "The card, the IPC and the request tool").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BrowserFact } from '../../../../shared/core/browser-plans'
import type { BrowserExecutionView, BrowserPlanView } from '../../../../shared/types/browser-plans'
import { WRITE_CARD_LIVE_REFRESH_MS, WRITE_CARD_UNSETTLED_REFRESH, cardChecks, notReadyText, planContent, planStatus, pressLayout, runResultText, splitHeadline, writeCardRefreshMs } from './model'
import type { BrowserWriteView } from '../../../shared/browser-line-writes'
import { BROWSER_CARD_CHECKED_BY_WORDS } from '../../../../shared/core/browser-card'

const at = '2026-11-22T03:00:00.000Z'
const fact = (value: unknown): BrowserFact => ({ status: 'known', value, readAt: at, source: '/x' })
const unknown: BrowserFact = { status: 'unknown', readAt: at, source: '/x' }

function plan(over: Partial<BrowserPlanView> = {}, facts: Record<string, BrowserFact> = {}): BrowserPlanView {
  return {
    id: `bp_${'a'.repeat(32)}`, state: 'draft', closeReason: null, connector: { id: 'lstep', version: '0.6.0', label: 'Lステップ' }, operation: 'op',
    label: 'リマインダの段にテンプレートを足す', sharedNote: null, delivers: 'scheduled', account: '1', target: { reminder: '7', step: '8' },
    change: { template: '9' },
    facts: {
      names: fact({ reminder: '11月のリマインダ', step: '当日' }), state: fact({ templates: ['5'] }),
      templates: fact({ 5: { name: '当日のご案内', kind: 'text', body: '本日です' }, 9: { name: '持ち物', kind: 'text', body: '筆記用具' } }),
      schedule: fact({ timing: '当日 09:00' }), audience: unknown, ...facts,
    },
    explanation: null, createdAt: at, expiresAt: '2026-11-22T04:00:00.000Z', approvedAt: null, contentHash: `sha256:${'c'.repeat(64)}`, execution: null, ...over,
  }
}
const exec = (state: BrowserExecutionView['state'], confirmableAt: string | null = null): BrowserExecutionView =>
  ({ id: `bx_${'b'.repeat(32)}`, state, claimedAt: at, permittedAt: at, settledAt: null, confirmableAt, voidReason: null, confirmedBy: null })

test('an unread count is 「読み取れませんでした」, never 0; a known 0 stays 0', () => {
  assert.deepEqual(planContent(plan()).audience, { known: false })
  assert.deepEqual(planContent(plan({}, { audience: fact({ count: 0 }) })).audience, { known: true, count: 0 })
})

test('the card shows the templates by the facts the checker read, and the one to add from the plan', () => {
  const c = planContent(plan())
  assert.deepEqual(c.onStep.map(t => t.name), ['当日のご案内'])
  assert.equal(c.toAdd?.name, '持ち物')
  assert.equal(c.timing, '当日 09:00')
})

test('waiting for approval is the only state with ［任せる］; a result nobody knows tells what to check, never offers a resend, and confirms only once the time came', () => {
  const now = Date.parse(at)
  assert.equal(planStatus({ plan: plan(), runningHere: false }, now).awaiting, true)
  for (const s of ['claimed', 'permitted', 'succeeded', 'failed', 'void', 'unknown', 'confirmed_done', 'confirmed_not_done'] as const) {
    assert.equal(planStatus({ plan: plan({ state: 'claimed', execution: exec(s) }), runningHere: false }, now).awaiting, false, s)
  }
  const early = planStatus({ plan: plan({ state: 'claimed', execution: exec('unknown', '2026-11-22T03:00:35.000Z') }), runningHere: false }, now)
  assert.equal(early.line, '届いたか分かりません。')
  assert.match(early.check ?? '', /Lステップで「11月のリマインダ」の「当日」の段を開いて、テンプレート「持ち物」が足されているか/)
  assert.equal(early.canConfirm, false)
  assert.ok(early.confirmFrom)
  assert.equal(early.noResend, true)
  const later = planStatus({ plan: plan({ state: 'claimed', execution: exec('unknown', '2026-11-22T03:00:35.000Z') }), runningHere: false }, now + 35_000)
  assert.equal(later.canConfirm, true)
  // Permitted and not running here: it may have been sent, so it is never shown as stopped or offered again.
  const lost = planStatus({ plan: plan({ state: 'claimed', execution: exec('permitted') }), runningHere: false }, now)
  assert.equal(lost.tone, 'unknown')
  assert.equal(planStatus({ plan: plan({ state: 'claimed', execution: exec('failed') }), runningHere: false }, now).line, '送る前に止めました。この操作の送信は行っていません。')
})

test('plain words for why ［任せる］ is off and for what a press led to (a changed site is never "sent")', () => {
  assert.match(notReadyText('no-window', 'Lステップ') ?? '', /このパソコンではLステップの窓が開いていません/)
  assert.equal(runResultText({ outcome: 'stopped', reason: 'facts-changed' }), '承認のあとでサイトの中身が変わったので、送りませんでした。')
  assert.match(runResultText({ outcome: 'unknown', reason: 'no-answer' }), /届いたか分かりません.*もう一度は送りません/)
  // A login helper's frame left in the window: what to do, in the member's words.
  assert.match(runResultText({ outcome: 'stopped', reason: 'foreign-frames' }), /ログインの確かめ.*残っていた.*ログインを済ませた画面/)
  assert.match(runResultText({ outcome: 'refused', reason: 'approve-refused', code: 'CONTENT_CHANGED' }), /開き直して/)
  for (const r of [runResultText({ outcome: 'failed', reason: 'permit-late' }), notReadyText('off', 'Lステップ') ?? '']) {
    for (const word of ['安全です', 'sha256', 'ハッシュ', 'トークン']) assert.equal(r.includes(word), false)
  }
})

test('a write card reads itself again while its run goes on, and while answer buttons are up even once pressable (the other window\'s answer shows)', () => {
  const card = (over: Partial<BrowserWriteView>): BrowserWriteView => ({
    title: 't', siteLabel: 's', phase: 'finished', values: [], sentences: [], card: null, readAt: null, contentHash: null, message: null, result: null, ...over,
  })
  const result = (confirm: { from: string | null; canNow: boolean } | null) => ({ outcome: 'unknown' as const, headline: '', done: [], notDone: [], unknown: ['x'], byHand: [], confirm })
  const bf = `bf_${'1'.repeat(32)}`
  assert.equal(writeCardRefreshMs(bf, card({ phase: 'running' }), false), WRITE_CARD_LIVE_REFRESH_MS)
  assert.equal(writeCardRefreshMs(bf, card({ result: result({ from: null, canNow: true }) }), false), 15_000)
  assert.equal(writeCardRefreshMs(bf, card({ result: result({ from: at, canNow: false }) }), false), 15_000)
  // Backing off: 15 s for the first 2 minutes, 60 s up to 10 minutes in all, then nothing (until shown or focused again).
  const doubt = card({ result: result({ from: null, canNow: true }) })
  const delays = Array.from({ length: 20 }, (_, reads) => writeCardRefreshMs(bf, doubt, false, reads))
  assert.deepEqual(delays.slice(0, 8), Array(8).fill(15_000))
  assert.deepEqual(delays.slice(8, 16), Array(8).fill(60_000))
  assert.deepEqual(delays.slice(16), Array(4).fill(null))
  assert.equal(delays.reduce<number>((sum, d) => sum + (d ?? 0), 0), 10 * 60_000)
  assert.deepEqual(WRITE_CARD_UNSETTLED_REFRESH, { firstMs: 15_000, firstReads: 8, laterMs: 60_000, laterReads: 8 })
  assert.equal(writeCardRefreshMs(bf, card({ result: result({ from: null, canNow: true }) }), true), null)
  assert.equal(writeCardRefreshMs(bf, card({ result: result(null) }), false), null)
  // Over, and whether its record moved is still being checked: read on until main says it is not.
  assert.equal(writeCardRefreshMs(bf, card({ result: result(null), about: { line: 'x', checking: true } }), false), WRITE_CARD_LIVE_REFRESH_MS)
  assert.equal(writeCardRefreshMs(bf, card({ result: result(null), about: { line: 'x' } }), false), null)
  assert.equal(writeCardRefreshMs(`bl_${'1'.repeat(32)}`, card({ phase: 'running' }), false), null)
})

test('the press card: the amount and a value carried from another site stand large, the empty fields together, and every row is somewhere once', () => {
  const from = { site: 'ringi.example.test', at, line: '番号 | RG-2043' }
  const mine = [{ label: '稟議の番号', value: 'RG-2043', from }, { label: '件名', value: '受付のいす' }]
  const items = [
    { label: '金額', value: '23,100 円', byAi: true, money: true as const, sent: '23100' }, { label: '稟議の番号', value: 'RG-2043', byAi: false },
    { label: '備考', value: '（空）', byAi: true }, { label: '件名', value: '受付のいす', byAi: false }, { label: '添付', value: '（空）', byAi: true },
  ]
  assert.deepEqual(pressLayout(items, mine), { large: [0, 1], rows: [3], empty: [2, 4] })
  // The same value under another name, or another value under the name, is not said to be the one read there.
  assert.deepEqual(pressLayout([{ ...items[1], label: '管理番号' }, { ...items[1], value: 'RG-2044' }], mine).large, [])
  // An amount too long to be one, and a number nobody marked as an amount, stay in the rows.
  assert.deepEqual(pressLayout([{ ...items[0], value: '内訳は次のとおりです。いす3脚と、引き取りの費用です' }, { label: '数', value: '23100', byAi: false }], []), { large: [], rows: [0, 1], empty: [] })
})

test('a headline is split into the title and the rest, nothing left out', () => {
  assert.deepEqual(splitHeadline('止まりました：サイトのログインが切れていました。サイトには何も書いていません。'), { title: '止まりました', rest: 'サイトのログインが切れていました。サイトには何も書いていません。' })
  assert.deepEqual(splitHeadline('届いたか分かりません。サイトの画面で見てください。'), { title: '届いたか分かりません', rest: 'サイトの画面で見てください。' })
  assert.deepEqual(splitHeadline('送りました（サイトは受け付けました）が、読み直すと違う項目があります。'), { title: '送りました（サイトは受け付けました）が、読み直すと違う項目があります', rest: '' })
  assert.deepEqual(splitHeadline('済んだこと'), { title: '済んだこと', rest: '' })
})

test('what differs when read back is handed out with both values and who checked it; what matched is not', () => {
  const read = (text: string) => ({ status: 'read' as const, text })
  const row = (mark: 'ok' | 'ng') => ({ label: '金額', before: { status: 'unreadable' as const }, after: read('231000'), compared: read('23100'), by: 'ai' as const, mark })
  const card = { title: 't', state: 'ng' as const, headline: '', notes: [], checks: [{ label: '違う項目があります。', mark: 'ng' as const, fields: ['金額'] }, { label: '同じ', mark: 'ok' as const, fields: [] }, { label: '件数', mark: 'unreadable' as const, fields: [] }], sections: [{ heading: 'h', rows: [row('ng'), row('ok')] }] }
  assert.deepEqual(cardChecks(card), { alerts: ['違う項目があります。（金額）', '件数'], differs: [{ label: '金額', value: '231000', look: true, from: `比べた値：23100・${BROWSER_CARD_CHECKED_BY_WORDS.ai}` }] })
})
