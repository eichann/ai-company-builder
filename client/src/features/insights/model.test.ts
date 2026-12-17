// 気づき's panel (notifications.md "気づき in the app", design §2-1–§2-4). Each test names what it guards.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { insightWords } from '../../../../shared/core/insight-words'
import { INSIGHTS_NOT_CHECKED_LINE, type InsightItem, type InsightsState } from '../../../shared/insights'
import { INSIGHT_HEAD_MAX, insightButtons, insightsCharacterState, insightsPanelView, type InsightPress } from './model'

// Type-level guard (`pnpm typecheck`, design D5): a card's button only opens; a press that approves, sends, completes,
// changes or marks something done fails to compile here.
type ChangesSomething = Extract<InsightPress['kind'], `${string}${'approve' | 'Approve' | 'send' | 'Send' | 'complete' | 'Complete' | 'done' | 'Done' | 'set' | 'Set' | 'change' | 'Change'}${string}`>
const pressesOnlyOpen: [ChangesSomething] extends [never] ? true : false = true
void pressesOnlyOpen

const TODAY = '2026-11-28'
let n = 0
function item(kind: InsightItem['kind'], over: Partial<InsightItem> = {}, data = { title: '見積もりの確認', person: '佐藤' }): InsightItem {
  const recordId = over.recordId ?? `task-${String(++n).padStart(6, '0')}`
  const base = {
    key: `${kind}:${recordId}:v${n}`, kind, recordId, recordType: kind === 'reply_overdue' ? 'reply_request' : 'task', since: '2026-11-20T10:00',
    evidence: { waitedSince: '2026-11-20T10:00', waitUntil: '2026-11-25', businessDays: 3, noticedAt: '2026-11-25T09:00', draftAt: '2026-11-26T11:00', askedAt: '2026-11-24T10:00', due: '2026-11-26', assignee: 'u-nakamura' },
    head: true, ...over,
  }
  return { ...base, words: insightWords(base, data) } as InsightItem
}
const ON_BY_DEFAULT = ['nudge_draft_waiting', 'reply_overdue', 'asked_overdue', 'asked_not_accepted'] as const
const state = (items: InsightItem[], over: Partial<InsightsState> = {}): InsightsState =>
  ({ available: true, checkedAt: `${TODAY}T14:30`, coverage: [], items, pending: 0, mutedKinds: [], watching: [...ON_BY_DEFAULT], unreached: false, ...over } as InsightsState)
const NONE = new Set<string>()

test('the switch off (the default) → no panel at all', () => {
  assert.equal(insightsPanelView(state([item('reply_overdue')], { available: false }), NONE, TODAY), null)
  assert.equal(insightsPanelView(state([], { available: false, checkedAt: '' }), NONE, TODAY), null)
})

test('the switch on with nothing to show → the head row still (design §2-4): calm, the check time, no card', () => {
  const view = insightsPanelView(state([]), NONE, TODAY)!
  assert.ok(view, 'never silence while the switch is on')
  assert.equal(view.quiet, true)
  assert.equal(view.headline, 'いまは気になることはありません')
  assert.equal(view.checked, '14:30 に確かめました')
  assert.deepEqual(view.unchecked, [])
  assert.deepEqual([...view.head, ...view.folded], [])
  assert.equal(view.character, 'idle')
  // The server's own coverage: the row says what was not confirmed, and the character stands still.
  const partial = insightsPanelView(state([], { coverage: ['partial'] }), NONE, TODAY)!
  assert.deepEqual(partial.unchecked, ['一部の確かめができませんでした'])
  assert.equal(partial.character, 'stale')
  // With cards it is not quiet.
  assert.equal(insightsPanelView(state([item('asked_overdue')]), NONE, TODAY)!.quiet, false)
})

test('「見張っているもの」 says only what the kinds on look at; every kind off (or muted) → said, never 「いまは気になることはありません」', () => {
  const all = insightsPanelView(state([]), NONE, TODAY)!
  assert.deepEqual(all.watched, ['返事のお願いと、返事待ちのやること', '頼んだやること'])
  const asked = insightsPanelView(state([], { watching: ['asked_overdue'] }), NONE, TODAY)!
  assert.deepEqual(asked.watched, ['頼んだやること'])
  const muted = insightsPanelView(state([], { watching: ['asked_overdue'], mutedKinds: ['asked_overdue'] }), NONE, TODAY)!
  assert.deepEqual(muted.watched, ['いまは、どの種類もオフです。設定の「気づきを出す」の下で選べます'])
  assert.equal(muted.headline, '見張っている種類がありません')
  const none = insightsPanelView(state([], { watching: [] }), NONE, TODAY)!
  assert.equal(none.headline, '見張っている種類がありません')
})

test('not checked yet or off line with nothing to show → the head row, honest: never 「いまは気になることはありません」, still', () => {
  const never = insightsPanelView(state([], { checkedAt: '' }), NONE, TODAY)!
  assert.equal(never.headline, 'まだ確かめられていません')
  assert.equal(never.checked, '')
  assert.deepEqual(never.unchecked, [INSIGHTS_NOT_CHECKED_LINE])
  assert.equal(never.character, 'stale')
  assert.equal(never.quiet, true)
  const off = insightsPanelView(state([], { unreached: true, checkedAt: `${TODAY}T14:05` }), NONE, TODAY)!
  assert.equal(off.headline, '気になることは見つかっていません')
  assert.equal(off.checked, '14:05 に確かめました')
  assert.deepEqual(off.unchecked, ['14:05 からサーバーにつながっていません。それより後のことは確かめられていません'])
  assert.equal(off.character, 'stale')
  assert.equal(off.quiet, true)
})

test('three cards at the head at most; the rest is folded under 「ほかに N 件」, and the headline counts them all', () => {
  const items = [1, 2, 3, 4, 5].map(() => item('asked_overdue'))
  const view = insightsPanelView(state(items), NONE, TODAY)!
  assert.equal(view.head.length, INSIGHT_HEAD_MAX)
  assert.deepEqual(view.folded.map(c => c.key), items.slice(3).map(i => i.key))
  assert.equal(view.headline, '気になることが 5 件あります')
  // What the server keeps quiet (not at the head) is folded even when there is room.
  const quiet = insightsPanelView(state([item('asked_overdue'), item('asked_overdue', { head: false })]), NONE, TODAY)!
  assert.equal(quiet.head.length, 1)
  assert.equal(quiet.folded.length, 1)
})

test('what the member has open now (the record in the middle, the draft beside the list) waits; the rest stays', () => {
  const open = item('asked_overdue')
  const draft = item('nudge_draft_waiting', { evidence: { draftId: 'outbound_message-draft01', draftAt: '2026-11-26T11:00' } })
  const other = item('asked_not_accepted')
  const view = insightsPanelView(state([open, draft, other]), new Set([open.recordId, 'outbound_message-draft01']), TODAY)!
  assert.deepEqual([...view.head, ...view.folded].map(c => c.key), [other.key])
  assert.equal(view.headline, '気になることが 1 件あります')
  // Only those: everything open → the quiet head row, as with none.
  const quiet = insightsPanelView(state([open]), new Set([open.recordId]), TODAY)!
  assert.equal(quiet.quiet, true)
  assert.equal(quiet.headline, 'いまは気になることはありません')
  assert.equal(quiet.character, 'idle')
})

test('each card: one blue button for the next step, by kind; every one only opens', () => {
  const replyItem = item('reply_overdue')
  const reply = insightButtons(replyItem)
  assert.equal(reply.primary.label, '催促の下書きを作る')
  assert.deepEqual(reply.primary.press, { kind: 'consult', recordId: replyItem.recordId, purpose: 'nudge' })
  assert.equal(reply.primary.acted, 'consultNudge')
  assert.deepEqual(reply.others.map(b => [b.label, b.press.kind]), [['待つ日を変える…', 'openRecord'], ['返事は別の所で来た…', 'openRecord']])

  const draft = insightButtons(item('nudge_draft_waiting', { evidence: { draftId: 'outbound_message-draft01' } }))
  assert.deepEqual(draft.primary.press, { kind: 'openCard', card: 'mail', id: 'outbound_message-draft01' })
  assert.equal(draft.primary.acted, 'openMailDraft')
  // No draft id in the evidence: the record's card, never a guessed card.
  assert.equal(insightButtons(item('nudge_draft_waiting', { evidence: {} })).primary.press.kind, 'openRecord')

  const asked = insightButtons(item('asked_not_accepted'), id => (id === 'u-nakamura' ? '中村' : null))
  assert.equal(asked.primary.label, 'やることを開く')
  assert.equal(asked.primary.press.kind, 'openRecord')
  assert.deepEqual(asked.others.map(b => b.label), ['中村さんにひとこと…'])
  // A name not known: no id in its place.
  assert.deepEqual(insightButtons(item('asked_overdue')).others.map(b => b.label), ['ひとこと伝える文を作る…'])

  // The kinds of 2026-12-15: an approval opens its card (approving is the card's), the rest the record's card.
  const approval = insightButtons(item('approval_waiting', { recordId: 'approval-abc001' }))
  assert.deepEqual(approval.primary.press, { kind: 'openCard', card: 'approval', id: 'approval-abc001' })
  assert.equal(approval.primary.acted, 'openApprovalCard')
  for (const kind of ['message_unanswered', 'meeting_task_untouched', 'bundle_stalled'] as const) {
    const b = insightButtons(item(kind, { recordId: 'project-abc001' }))
    assert.deepEqual([b.primary.press, b.primary.acted, b.others], [{ kind: 'openRecord', recordId: 'project-abc001' }, 'openRecord', []])
  }
})

test('plain Japanese on the panel: the server\'s words, the check time, never an id or a kind code', () => {
  const items = [item('reply_overdue'), item('nudge_draft_waiting'), item('asked_not_accepted'), item('asked_overdue')]
  const view = insightsPanelView(state(items), NONE, TODAY, () => '中村')!
  assert.equal(view.checked, '14:30 に確かめました')
  const text = [view.headline, view.checked, ...view.unchecked, ...view.head.flatMap(c => [c.line, c.evidence, c.primary.label, ...c.others.map(b => b.label)]), ...view.folded.flatMap(c => [c.line, c.evidence])].join('\n')
  for (const i of items) {
    assert.ok(!text.includes(i.recordId), `no record id: ${i.recordId}`)
    assert.ok(!text.includes(i.kind), `no kind code: ${i.kind}`)
  }
  assert.ok(!text.includes('u-nakamura'))
  assert.match(view.head[0]!.line, /佐藤さんから、まだ返事が来ていません/)
})

test('the character: noticing while there are insights, calm with none, standing still whenever something is not confirmed', () => {
  assert.equal(insightsPanelView(state([item('asked_overdue')]), NONE, TODAY)!.character, 'noticed')
  // Off line or the server's own coverage: still (`stale`), even with insights on the panel (the top state wins).
  assert.equal(insightsPanelView(state([item('asked_overdue')], { unreached: true }), NONE, TODAY)!.character, 'stale')
  assert.equal(insightsPanelView(state([item('asked_overdue')], { coverage: ['partial'] }), NONE, TODAY)!.character, 'stale')
  assert.equal(insightsCharacterState([], 0), 'idle')
  assert.equal(insightsCharacterState(['…'], 0), 'stale')
})

test('「確かめられていないもの」: off line since the server\'s last check (its clock, another day dated), and the server\'s own', () => {
  const view = insightsPanelView(state([item('asked_overdue')], { unreached: true, checkedAt: '2026-11-27T14:05', coverage: ['record_cap'] }), NONE, TODAY)!
  assert.deepEqual(view.unchecked, ['11/27 14:05 からサーバーにつながっていません。それより後のことは確かめられていません', '一度に確かめられる数を超えたため、ほかにもあるかもしれません'])
  assert.equal(view.checked, '11/27 14:05 に確かめました')
  assert.equal(view.unreached, true)
})

// H12 (audit 12-17): found but held for a later review (the day's or the review's limit: `pending`) is not 「nothing」 —
// the quiet head row says what is true for each state of the answer.
test('the quiet head row never says 「気になることはありません」 while found ones wait for a later review', () => {
  const quiet = (over: Partial<InsightsState>) => insightsPanelView(state([], over), NONE, TODAY)!.headline
  assert.equal(quiet({}), 'いまは気になることはありません')
  assert.equal(quiet({ pending: 2 }), 'いま出すものはありません。前回の確認で、出すのを待っているものがあります')
  assert.equal(quiet({ pending: 2, unreached: true }), 'いま出すものはありません。前回の確認で、出すのを待っているものがあります')
  assert.equal(quiet({ unreached: true }), '気になることは見つかっていません')
  assert.equal(quiet({ checkedAt: '', pending: 2 }), 'まだ確かめられていません')
  assert.equal(quiet({ pending: 2, watching: [] }), '見張っている種類がありません')
})
