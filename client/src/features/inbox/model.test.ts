// The inbox's placement rules (notifications.md "The inbox", redesign 2026-11-26). Each test names what it guards.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { NotificationItem } from '../../../../shared/types/notifications'
import type { MeetingNews, NoticesState, TurnItem } from '../../../shared/notifications-app'
import type { BrowserInboxPlans } from '../../../shared/browser-plans'
import type { ContactView } from '../../../shared/contact-card'
import { besideCardOf, kindOf } from './workModel'
import { contactsToRead, countText, inboxView, INBOX_NEWS_SINCE, noticeKindsForRole, settingsAfterSwitch, type InboxAction } from './model'

// Type-level guard (`pnpm typecheck`): no row action may approve, send, run or confirm (a browser plan's ［任せる］ and
// ［済んでいた］ are its card's); such a kind fails to compile here.
type ActsOutside = Extract<InboxAction['kind'], `${string}${'approve' | 'Approve' | 'send' | 'Send' | 'run' | 'Run' | 'confirm' | 'Confirm'}${string}`>
const noRowActsOutside: [ActsOutside] extends [never] ? true : false = true
void noRowActsOutside

const AFTER = '2026-11-26T01:00:00Z'
const LATER = '2026-11-26T03:00:00Z'
const BEFORE = '2026-11-20T01:00:00Z'
const turn = (id: string, type: string, state: string | null, due: string | null = null): TurnItem => ({ id, type, title: id, state, due })
let n = 0
const notice = (kind: NotificationItem['kind'], recordId: string, createdAt = AFTER, read = false, extra: Partial<NotificationItem> = {}): NotificationItem => ({
  id: `n${++n}`, kind, recordId, recordType: recordId.split('-')[0] ?? '', recordTitle: recordId ? `「${recordId}」` : '', version: 3,
  text: `${kind} の知らせ`, createdAt, read, ...extra,
})
const state = (items: TurnItem[], notices: NotificationItem[], total = items.length): NoticesState => ({
  available: true,
  myTurn: { total, items },
  notices: { available: true, unread: notices.filter(x => !x.read).length, items: notices },
})
const meeting = (id: string, stage: MeetingNews['stage'], over: Partial<MeetingNews> = {}): MeetingNews =>
  ({ id, title: id, stage, line: `${stage} の行`, meetingAt: AFTER, expiresSoon: false, seen: false, ...over })
/** What the server answers after the member opened these notices (another read of the same state). */
const readAll = (s: NoticesState, ids: readonly string[]): NoticesState =>
  state(s.myTurn.items, s.notices.items.map(x => (ids.includes(x.id) ? { ...x, read: true } : x)), s.myTurn.total)

test('the red count is あなた待ち only: stops, approvals and mail to check — never a task due today, a resting turn item or a notice that only tells', () => {
  const s = state([
    turn('task-today', 'task', 'todo', '2026-11-26'),
    turn('task-check', 'task', 'review'),
    turn('approval-1', 'approval', 'pending'),
    turn('outbound_message-1', 'outbound_message', 'draft'),
  ], [notice('job_failed', ''), notice('asked', 'task-new'), notice('due_tomorrow', 'task-today'), notice('overdue', 'task-x')])
  const v = inboxView(s)
  assert.deepEqual(v.waiting.map(i => i.key), [v.waiting[0].key, 'record:approval-1', 'record:outbound_message-1'])
  assert.equal(v.waiting[0].badge.tone, 'failed')
  assert.equal(v.counts.waiting, 3)
  // Tasks are the left list's: no row, no count.
  for (const i of [...v.waiting, ...v.news, ...v.moving, ...v.seen]) assert.notEqual(i.key, 'record:task-check')
})

test('opening or ［確認した］ on a 新着 row lowers the blue count by exactly one; it grows only when a new notice comes', () => {
  const a1 = notice('asked', 'task-a')
  const a2 = notice('due_changed', 'task-a', LATER)
  const b = notice('reply_arrived', 'reply_request-b')
  const s = state([], [a1, a2, b])
  const v = inboxView(s)
  assert.equal(v.counts.news, 2)
  // Two notices about one task are one row: opening it marks both, the count goes down by one.
  const row = v.news.find(i => i.key === 'record:task-a')!
  assert.deepEqual(row.unreadNoticeIds.sort(), [a1.id, a2.id].sort())
  const after = inboxView(readAll(s, row.unreadNoticeIds))
  assert.equal(after.counts.news, 1)
  assert.equal(after.seen.some(i => i.key === 'record:task-a'), true)
  // Read again with nothing new: the same count.
  assert.equal(inboxView(readAll(s, row.unreadNoticeIds)).counts.news, 1)
  // A new notice about a task already looked at: news again.
  const back = inboxView(state([], [...readAll(s, row.unreadNoticeIds).notices.items, notice('wait_over', 'task-a', '2026-11-26T05:00:00Z')]))
  assert.equal(back.counts.news, 2)
})

test('「すべて確認した」 marks every 新着 row\'s notices and finished meetings — never a stop or the news of an approval', () => {
  const stop = notice('job_failed', '')
  const approvalNews = notice('asked', 'approval-1')
  const news = notice('request_done', 'task-x')
  const v = inboxView(state([turn('approval-1', 'approval', 'pending')], [stop, approvalNews, news]), [meeting('meeting-m', 'read')])
  assert.deepEqual(v.newsNoticeIds, [news.id])
  assert.deepEqual(v.newsMeetingIds, ['meeting-m'])
})

test('a stop leaves あなた待ち only when done: opening is not 済んだ (no read is asked); settled by the server it is news that it is over', () => {
  const failed = notice('job_failed', '')
  const v = inboxView(state([], [failed]))
  assert.equal(v.waiting[0].stop, true)
  assert.equal(v.counts.news, 0)
  const settled = inboxView(state([], [{ ...failed, settled: true }]))
  assert.equal(settled.counts.waiting, 0)
  assert.equal(settled.news[0].badge.word, '片付きました')
  // ［済んだ］ (read) on one the server cannot settle: out of あなた待ち, findable in 確認したもの.
  const done = inboxView(state([], [{ ...failed, read: true }]))
  assert.deepEqual([done.counts.waiting, done.seen.length], [0, 1])
})

test('stops look by what they mean: a failure red, one to pick up amber; one skipped on purpose is grey news, not waiting', () => {
  const v = inboxView(state([], [notice('job_failed', ''), notice('ai_turn_stuck', 'task-1'), notice('job_skipped', '')]))
  assert.deepEqual(v.waiting.map(i => i.badge.tone).sort(), ['failed', 'needsAction'])
  assert.equal(v.news[0].badge.tone, 'stoppedOnPurpose')
})

test('one meeting is one row: its 「議事録が届きました」 notice is that row\'s news, never a second row', () => {
  const arrived = notice('minutes_arrived', 'meeting-a')
  const v = inboxView(state([], [arrived]), [meeting('meeting-a', 'arrived')])
  const all = [...v.waiting, ...v.news, ...v.moving, ...v.seen]
  assert.equal(all.filter(i => i.key === 'record:meeting-a').length, 1)
  assert.deepEqual(v.news[0].unreadNoticeIds, [arrived.id])
  assert.equal(v.news[0].line, 'arrived の行')
  assert.equal(v.counts.news, 1)
})

test('what should have begun after a meeting did not: あなた待ち on the meeting\'s one row, which opens the meeting; begun, it waits no more', () => {
  const told = (extra: Partial<NotificationItem> = {}) => inboxView(state([], [notice('after_meeting_not_started', 'meeting-a', AFTER, false, extra)]), [meeting('meeting-a', 'read')])
  const [row, ...others] = told().waiting
  assert.equal(others.length, 0)
  assert.deepEqual([row.key, row.line, row.badge.tone, row.action.kind], ['record:meeting-a', 'after_meeting_not_started の知らせ', 'needsAction', 'openRecord'])
  assert.equal(told({ settled: true }).counts.waiting, 0)
})

test('a meeting the AI reads is shown but never counted; a finished one is 新着 until looked at here; this PC\'s AI stopped on one is あなた待ち', () => {
  const v = inboxView(state([], []), [meeting('meeting-r', 'reading'), meeting('meeting-d', 'read'), meeting('meeting-s', 'read', { seen: true }), meeting('meeting-x', 'stopped', { stop: 'failed' })])
  assert.deepEqual(v.moving.map(i => i.key), ['record:meeting-r'])
  assert.deepEqual(v.news.map(i => [i.key, i.meetingNews]), [['record:meeting-d', true]])
  assert.deepEqual(v.seen.map(i => i.key), ['record:meeting-s'])
  assert.deepEqual(v.waiting.map(i => [i.key, i.badge.tone]), [['record:meeting-x', 'failed']])
  assert.deepEqual(v.counts, { waiting: 1, news: 1, seen: 1, elsewhere: 0 })
})

test('an arrived meeting whose notice was already read (or switched off) stays in sight, not counted, never hidden in 確認したもの', () => {
  const read = notice('minutes_arrived', 'meeting-a', AFTER, true)
  const v = inboxView(state([], [read]), [meeting('meeting-a', 'arrived'), meeting('meeting-b', 'arrived')])
  assert.deepEqual(v.moving.map(i => i.key).sort(), ['record:meeting-a', 'record:meeting-b'])
  assert.equal(v.counts.news, 0)
})

test('a meeting that still asks which 〇〇 it belongs to stays in sight once looked at, not counted, until it is answered', () => {
  const v = inboxView(state([], []), [meeting('meeting-q', 'read', { seen: true, asks: true }), meeting('meeting-s', 'read', { seen: true })])
  assert.deepEqual([v.moving.map(r => [r.key, r.asks]), v.seen.map(r => r.key), v.counts.news], [[['record:meeting-q', true]], ['record:meeting-s'], 0])
})

test('a stop about a record that waits makes that row a stop (its look, first place); a settled one changes nothing of the row', () => {
  const stop = notice('ai_turn_stuck', 'approval-9', LATER)
  const v = inboxView(state([turn('outbound_message-1', 'outbound_message', 'draft'), turn('approval-9', 'approval', 'pending')], [stop]))
  assert.deepEqual(v.waiting.map(i => [i.key, i.stop ?? false, i.badge.tone]), [['record:approval-9', true, 'needsAction'], ['record:outbound_message-1', false, 'awaitingApproval']])
  const settled = inboxView(state([turn('approval-9', 'approval', 'pending')], [{ ...stop, settled: true }]))
  assert.deepEqual(settled.waiting.map(i => [i.key, i.stop ?? false, i.badge.word]), [['record:approval-9', false, '承認を待っています']])
  assert.deepEqual(settled.waiting[0].unreadNoticeIds, [stop.id])
  assert.equal(settled.counts.news, 0)
})

test('the first day: notices from before it start in 確認したもの; one after it is never taken, however often it runs', () => {
  const old = notice('asked', 'task-old', BEFORE)
  const fresh = notice('asked', 'task-new', AFTER)
  const s = state([], [old, fresh])
  const once = inboxView(s)
  assert.ok(Date.parse(BEFORE) < Date.parse(INBOX_NEWS_SINCE) && Date.parse(AFTER) >= Date.parse(INBOX_NEWS_SINCE))
  assert.deepEqual(once.news.map(i => i.key), ['record:task-new'])
  // Still unread on the server: opening it from 確認したもの marks it read.
  assert.deepEqual(once.seen.find(i => i.key === 'record:task-old')?.unreadNoticeIds, [old.id])
  // A second run (or the member's other PC) decides the same, with nothing written.
  assert.deepEqual(inboxView(s).news.map(i => i.key), ['record:task-new'])
  // A finished meeting from before the first day is not news either.
  assert.equal(inboxView(state([], []), [meeting('meeting-o', 'read', { meetingAt: BEFORE })]).counts.news, 0)
})

test('an approval and a mail draft only ever open their card: no row action approves or sends', () => {
  const v = inboxView(state([turn('approval-1', 'approval', 'pending'), turn('outbound_message-1', 'outbound_message', 'draft')],
    [notice('approval_result', 'approval-2')]))
  assert.deepEqual(v.waiting.map(i => i.action), [{ kind: 'openApprovalCard', approvalId: 'approval-1' }, { kind: 'openMailDraft', messageId: 'outbound_message-1' }])
  assert.deepEqual(v.news[0].action, { kind: 'openApprovalCard', approvalId: 'approval-2' })
  assert.equal(v.waiting[0].actionLabel, '承認する…')
})

test('a kind this app does not know is still 新着 (never dropped), and ［元に戻す］ stays on the row its notice lands on', () => {
  const unknown = notice('some_future_kind' as NotificationItem['kind'], 'task-u')
  const undoable = notice('replied_done', 'task-r')
  const v = inboxView(state([], [unknown, undoable]))
  assert.equal(v.news.find(i => i.key === 'record:task-u')?.badge.word, 'お知らせ')
  assert.equal(v.news.find(i => i.key === 'record:task-r')?.undo?.noticeId, undoable.id)
})

test('［元に戻す］ of a read notice stays on its record\'s one row when a newer notice made the row (Codex review)', () => {
  const readChange = notice('ai_changed', 'deal-1', AFTER, true, { aiChange: { pluginId: 'p', operationId: 'op-1', undone: false } })
  const newer = notice('due_changed', 'deal-1', LATER)
  const v = inboxView(state([], [newer, readChange]))
  const rows = [...v.news, ...v.seen].filter(i => i.key === 'record:deal-1')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].undo?.noticeId, readChange.id)
})

test('unread notices past the server\'s list are told, never counted as 新着 (they are older than the listed ones)', () => {
  const s = state([], [notice('asked', 'task-1')])
  const v = inboxView({ ...s, notices: { ...s.notices, unread: 7 } })
  assert.deepEqual([v.unreadNotListed, v.counts.news], [6, 1])
})

test('records off with no notices of the company: nothing; with its own notices: those only', () => {
  const off: NoticesState = { available: false, myTurn: { total: 0, items: [] }, notices: { available: false, unread: 0, items: [] } }
  assert.deepEqual(inboxView(off).counts, { waiting: 0, news: 0, seen: 0, elsewhere: 0 })
})

test('counts stop at 99+', () => {
  assert.equal(countText(99), '99')
  assert.equal(countText(100), '99+')
})

test('a returned proposal\'s notice shows its words and opens 「自動の仕事」; an arrived one opens nothing in the app', () => {
  const returned = notice('job_proposal_returned', '', AFTER, false, { text: '出した自動の仕事の案「議事録まとめ」は差し戻されました（理由：先に話をしたい）' })
  const arrived = notice('job_proposal', '')
  const v = inboxView(state([], [returned, arrived]))
  const row = (id: string) => v.news.find(i => i.key === `notice:${id}`)
  assert.equal(row(returned.id)?.line, returned.text)
  assert.deepEqual(row(returned.id)?.action, { kind: 'openJobs' })
  assert.deepEqual(row(arrived.id)?.action, { kind: 'none' })
})

test('「サイトを使えるようにする」: a waiting request stays あなた待ち until it is decided (read or not) and opens its card; the asker\'s own, decided, is news', () => {
  const requestId = `bar_${'a'.repeat(32)}`
  const pending = notice('browser_shape_changed', '', AFTER, false, { browserAccess: { requestId, state: 'pending' } })
  for (const read of [false, true]) {
    const [row] = inboxView(state([], [{ ...pending, read }])).waiting
    assert.deepEqual([row.action, row.actionLabel, besideCardOf(row), kindOf(row)], [{ kind: 'openBrowserAccess', requestId }, '確かめて決める…', { kind: 'browserAccess', id: requestId }, 'approval'])
    assert.equal(row.stop, undefined, 'no ［済んだ］: only deciding ends it')
  }
  // 決めること shows it: not here too; while it does not, it stays.
  const here = (ids: string[]) => inboxView(state([], [pending]), [], undefined, INBOX_NEWS_SINCE, undefined, new Set(ids)).waiting.length
  assert.deepEqual([here([requestId]), here(['task-aaa111'])], [0, 1])
  for (const s of ['applied', 'declined'] as const) {
    const v = inboxView(state([], [{ ...pending, browserAccess: { requestId, state: s } }]))
    assert.equal(v.waiting.length, 0)
    assert.deepEqual(v.news[0].action, { kind: 'openAskedBrowserAccess', requestId })
  }
  // Another notice of the kind (a site's shape changed), or a server that names no request: a stop, as before.
  assert.equal(inboxView(state([], [{ ...pending, browserAccess: undefined }])).waiting[0].stop, true)
})

test('an AI\'s question: あなた待ち until the server says nothing of it, read or not, opening its card; not where 決めること shows it', () => {
  const asked = notice('run_question', '', AFTER, false, { questionId: 'rq-1', text: '佐藤さんの AI からの質問です' })
  for (const read of [false, true]) {
    const [row] = inboxView(state([], [{ ...asked, read }])).waiting
    assert.deepEqual([row.action, row.line, row.title, besideCardOf(row), row.stop], [{ kind: 'openQuestion', questionId: 'rq-1' }, asked.text, 'AI からの質問', { kind: 'question', id: 'rq-1' }, undefined])
  }
  const here = (ids: string[]) => inboxView(state([], [asked]), [], undefined, INBOX_NEWS_SINCE, undefined, new Set(ids)).waiting.length
  assert.deepEqual([here(['rq-1']), here(['rq-2'])], [0, 1])
})

test('知らせの設定: the owner / admin-only kinds are offered to owners / admins only, never when the role is not known; a switch keeps that', () => {
  const kinds = ['asked', 'job_paused', 'job_proposal', 'job_proposal_returned', 'company_restored', 'browser_shape_changed', 'push_refused', 'connection_broken'] as const
  assert.deepEqual(noticeKindsForRole(kinds, false), ['asked', 'job_proposal_returned'])
  assert.deepEqual(noticeKindsForRole(kinds, null), ['asked', 'job_proposal_returned'])
  assert.deepEqual(noticeKindsForRole(kinds, true), [...kinds])
  const s = { kinds: { asked: true, job_proposal: true }, error: null, fullAccess: true }
  assert.deepEqual(settingsAfterSwitch(s, 'asked', false, null), { kinds: { asked: false, job_proposal: true }, error: null, fullAccess: true })
  assert.equal(settingsAfterSwitch(null, 'asked', true, null), null)
})

// 「ブラウザ操作」 plans (agent-browser.md, the member's own through `browserPlans:list`).
const bp = (k: number) => `bp_${String(k).repeat(32)}`
const plans = (): BrowserInboxPlans => ({
  plans: [
    { planId: bp(1), state: 'draft', label: 'テンプレートを足す', site: 'Lステップ', createdAt: '2026-11-22T00:30:00Z' },
    { planId: bp(2), state: 'approved', label: 'テンプレートを足す', site: 'Lステップ', createdAt: '2026-11-22T00:10:00Z' },
  ],
  unsure: [
    { planId: bp(3), state: 'unknown', label: '段に足す（済）', permittedAt: '2026-11-22T00:00:00Z', confirmableAt: '2026-11-22T00:00:35Z', canConfirm: true },
    { planId: bp(4), state: 'unknown', label: '段に足す（まだ）', permittedAt: '2026-11-22T00:59:40Z', confirmableAt: '2026-11-22T01:00:15Z', canConfirm: false },
  ],
})

test('a browser plan waiting for approval and a run due for its confirm are あなた待ち; the rest moves on, not counted; each only opens its card', () => {
  const v = inboxView(state([], []), [], plans())
  assert.deepEqual(v.waiting.map(i => i.key), [`browser:${bp(3)}`, `browser:${bp(1)}`])
  assert.deepEqual(v.moving.map(i => i.key).sort(), [`browser:${bp(2)}`, `browser:${bp(4)}`].sort())
  for (const i of [...v.waiting, ...v.moving]) assert.equal(i.action.kind, 'openBrowserPlan')
  assert.equal(v.counts.waiting, 2)
})

test('a plan listed both as open and as a run is one row, its run\'s', () => {
  const p = plans()
  const both: BrowserInboxPlans = { plans: [p.plans[0]], unsure: [{ ...p.unsure[0], planId: bp(1) }] }
  const v = inboxView(state([], []), [], both)
  const rows = [...v.waiting, ...v.moving].filter(i => i.key === `browser:${bp(1)}`)
  assert.deepEqual(rows.map(i => i.actionLabel), ['確かめる…'])
})

test('a write run\'s card waiting for the member\'s press is あなた待ち: its site and its button in the row, ahead of approvals, and the row only opens the card', () => {
  const card = { cardId: `bf_${'7'.repeat(32)}`, kind: 'press' as const, host: 'ringi.example', verb: '申請する', until: null, since: '2026-11-22T00:40:00Z' }
  const v = inboxView(state([], []), [], { ...plans(), cards: [card] })
  const keys = v.waiting.map(i => i.key)
  assert.ok(keys.indexOf(`browser:${card.cardId}`) >= 0 && keys.indexOf(`browser:${card.cardId}`) < keys.indexOf(`browser:${bp(1)}`), 'ahead of the plan waiting for approval')
  const row = v.waiting.find(i => i.key === `browser:${card.cardId}`)!
  assert.deepEqual(row.action, { kind: 'openBrowserPlan', planId: card.cardId })
  assert.equal(row.title, 'ringi.example に出す準備ができました')
  assert.ok(row.line.includes('［申請する］'))
  assert.equal(v.counts.waiting, 3)
})

// 「連絡」1枚 (inbox.md "One contact", decision 5): a 来た連絡 and its 返事のお願い are one row, never a row of the 返事のお願い alone.
const contactView = (replyState: string, tasks: ContactView['tasks'] = []): ContactView => ({
  interaction: { id: 'interaction-abc123', title: 'A社 見積のご相談', state: 'handled', version: 7, assignee: 'u-me', maySettle: false },
  replyRequests: [{ id: 'reply_request-def456', title: '返事', state: replyState, version: 4, assignee: 'u-me', due: '2026-12-02', guidelineDue: null, waitUntil: null, drafts: [],
    may: replyState === 'closed' ? { replied_elsewhere: false, close: false, drop: false } : { replied_elsewhere: true, close: true, drop: true } }],
  tasks,
})
const contactsOf = (v: ContactView) => (id: string) => (id === v.interaction.id || v.replyRequests.some(r => r.id === id) ? v : undefined)

test('a 来た連絡 and its 返事のお願い are one row 「連絡」 that opens the card; no row for the 返事のお願い alone', () => {
  const s = state([], [
    notice('reply_arrived', 'reply_request-def456', LATER),
    notice('intake_unsure', 'interaction-abc123', AFTER),
  ])
  const v = inboxView(s, [], undefined, INBOX_NEWS_SINCE, contactsOf(contactView('checking')))
  const all = [...v.waiting, ...v.news, ...v.moving, ...v.seen]
  assert.deepEqual(all.map(r => r.key), ['contact:interaction-abc123'])
  const row = all[0]
  assert.deepEqual(row.action, { kind: 'openContact', contactId: 'interaction-abc123' })
  assert.equal(row.source, '連絡')
  assert.equal(row.title, 'A社 見積のご相談')
  // The row says what the card says, and stands for both notices (opening it marks both read).
  assert.equal(row.badge.word, '返事が来ました・確かめています')
  assert.equal(row.unreadNoticeIds.length, 2)
  assert.equal(v.counts.news, 1)
  // Not read yet (offline, the first look): each notice keeps its own row, as before.
  assert.equal(inboxView(s).news.length, 2)
})

test('a contact whose reply is over with a やること left goes to 「確認したもの」 (the やること stays in the task list)', () => {
  const s = state([], [notice('reply_arrived', 'reply_request-def456', LATER)])
  const left = contactView('closed', [{ id: 'task-ghi789', title: '経費を承認する', state: 'todo', version: 2, assignee: 'u-me' }])
  const v = inboxView(s, [], undefined, INBOX_NEWS_SINCE, contactsOf(left))
  assert.equal(v.news.length, 0)
  assert.deepEqual(v.seen.map(r => r.key), ['contact:interaction-abc123'])
  assert.equal(v.seen[0].badge.word, '返事は済みました・やることが 1 件残っています')
  // Still to reply: 新着 as its notice puts it.
  assert.equal(inboxView(s, [], undefined, INBOX_NEWS_SINCE, contactsOf(contactView('open'))).news.length, 1)
})

test('the contacts read for the rows are the ones the notices name, read again when a newer notice comes, and capped', () => {
  const s = state([], [
    notice('reply_arrived', 'reply_request-def456', LATER, false, { version: 5 }),
    notice('intake_unsure', 'interaction-abc123', AFTER, false, { version: 2 }),
    notice('asked', 'task-xyz999', AFTER),
  ])
  assert.deepEqual(contactsToRead(s, 30), ['reply_request-def456@5', 'interaction-abc123@2'])
  assert.deepEqual(contactsToRead(s, 1), ['reply_request-def456@5'])
})

test('「返事が来ました」 (reply_arrived) is never あなた待ち — alone, beside its 返事のお願い in the turn, or folded into its 連絡 (UX stage 5 S2)', () => {
  const came = notice('reply_arrived', 'reply_request-def456', LATER)
  const looks = [
    inboxView(state([], [came])),
    inboxView(state([turn('reply_request-def456', 'reply_request', 'open')], [came])),
    inboxView(state([turn('reply_request-def456', 'reply_request', 'open')], [came]), [], undefined, INBOX_NEWS_SINCE, contactsOf(contactView('open'))),
  ]
  for (const v of looks) {
    assert.deepEqual(v.waiting, [])
    assert.equal(v.counts.waiting, 0)
    assert.equal(v.news.length, 1, 'it is 新着: the blue count')
    assert.equal(v.news[0].stop, undefined)
  }
})

// The new 受け箱 (notifications.md "The new 受け箱"): today's 受け箱 under 「お知らせ」 leaves out what 決めること shows — one
// thing in one place — by record id, and a contact by its id; rows and counts alike. Without the set (a fallback), every row.
test('what 決めること shows is left out of today\'s 受け箱 (rows and counts), a contact by its id; without the set, everything', () => {
  const s = state([turn('approval-1', 'approval', 'pending'), turn('approval-2', 'approval', 'pending')], [
    notice('asked', 'task-a'), notice('due_changed', 'task-b'),
    notice('reply_arrived', 'reply_request-def456', LATER),
  ])
  const contacts = contactsOf(contactView('checking'))
  const keys = (v: ReturnType<typeof inboxView>) => [...v.waiting, ...v.news, ...v.moving, ...v.seen].map(r => r.key).sort()
  const all = inboxView(s, [], undefined, INBOX_NEWS_SINCE, contacts)
  assert.deepEqual(keys(all), ['contact:interaction-abc123', 'record:approval-1', 'record:approval-2', 'record:task-a', 'record:task-b'])
  const deduped = inboxView(s, [], undefined, INBOX_NEWS_SINCE, contacts, new Set(['approval-1', 'task-a', 'interaction-abc123']))
  assert.deepEqual(keys(deduped), ['record:approval-2', 'record:task-b'])
  assert.deepEqual(deduped.counts, { ...all.counts, waiting: all.counts.waiting - 1, news: all.counts.news - 2 })
  assert.equal(deduped.newsNoticeIds.length, 1, '「すべて確認した」 marks only what is shown here')
  // Undefined (決めること unavailable: an older server, records off): today's 受け箱 whole.
  assert.deepEqual(keys(inboxView(s, [], undefined, INBOX_NEWS_SINCE, contacts, undefined)), keys(all))
})

test('the new 受け箱\'s お知らせ (asNotices): no due coming up — 明日が期限 and the morning summary are no row there — but やることができた and 引き受け待ち are; off, today\'s 受け箱 shows the due', () => {
  const due = notice('due_tomorrow', 'task-due')
  const made = notice('from_message', 'task-made')
  const accept = notice('acceptance_waiting', 'task-acc')
  const s = state([], [due, made, accept, notice('morning_summary', '')])
  const on = inboxView(s, [], undefined, INBOX_NEWS_SINCE, undefined, undefined, true)
  assert.deepEqual(on.news.map(i => i.key).sort(), ['record:task-acc', 'record:task-made'])
  assert.equal(on.counts.news, 2)
  assert.ok(![...on.seen, ...on.waiting].some(i => i.key === 'record:task-due'))
  // The switch off: today's 受け箱 exactly — the due is 新着.
  const off = inboxView(s)
  assert.deepEqual(off.news.map(i => i.key).sort(), ['record:task-acc', 'record:task-due', 'record:task-made'])
})

test('as お知らせ, a notice the server settled leaves 新着 (and a stop あなた待ち) by itself for 確認したもの; it is not marked read; off, it is 新着 「片付きました」', () => {
  const settledNotice = notice('overdue', 'task-over', AFTER, false, { settled: true })
  const settledStop = notice('job_failed', '', AFTER, false, { settled: true })
  const open = notice('request_done', 'task-done')
  const s = state([], [settledNotice, settledStop, open])
  const on = inboxView(s, [], undefined, INBOX_NEWS_SINCE, undefined, undefined, true)
  assert.deepEqual(on.news.map(i => i.key), ['record:task-done'])
  assert.equal(on.counts.waiting, 0)
  assert.deepEqual(on.seen.map(i => i.key).sort(), [`notice:${settledStop.id}`, 'record:task-over'].sort())
  // Nothing of them is asked to be read (no unread id on any row, the server's count untouched).
  assert.ok(on.seen.every(i => i.unreadNoticeIds.length === 0))
  assert.ok(!on.newsNoticeIds.includes(settledNotice.id))
  const off = inboxView(s)
  assert.equal(off.news.find(i => i.key === 'record:task-over')?.badge.word, '片付きました')
})

test('one deal row moves on from 「AI が始めました」 to 「Nか所直しました（where）」 and opens the plugin’s screen at the deal', () => {
  const T1 = '2026-11-26T01:00:00Z', T2 = '2026-11-26T01:04:00Z', T3 = '2026-11-26T01:05:00Z'
  const started = notice('ai_started', 'deal-1', T1, false, { text: 'AI が「deal-1」の「商談のあとを反映する」を始めました' })
  const first = inboxView(state([], [started])).news
  assert.deepEqual(first.map(r => [r.key, r.badge.word, r.line, r.action.kind]), [['record:deal-1', 'AI が始めました', started.text, 'openRecord']])
  const hs = notice('ai_changed', 'deal-1', T2, false, { aiChange: { pluginId: 'corporate-sales', operationId: 'op-1', undone: false, changed: ['金額', '確度'], place: '顧客の台帳' } })
  const sheet = notice('ai_changed', 'deal-1', T3, false, { aiChange: { pluginId: 'corporate-sales', operationId: 'op-2', undone: false, changed: ['確度', '次のアクション'], place: '係数表' } })
  const rows = inboxView(state([], [started, hs, sheet])).news
  // Still one row (the same place in the list), now saying what the AI changed — each field once — and where it wrote, in that order.
  assert.equal(rows.length, 1)
  assert.equal(rows[0].line, '3か所直しました（顧客の台帳・係数表）')
  assert.deepEqual(rows[0].action, { kind: 'openPluginScreen', pluginId: 'corporate-sales', recordId: 'deal-1', title: '「deal-1」' })
  assert.equal(rows[0].unreadNoticeIds.length, 3)
  // ［元に戻す］ here would write back only the newest change: the summed-up row offers none (the screen does, per change).
  assert.equal(rows[0].undo, undefined)
  // A row waiting for the member keeps what it asks for.
  const waiting = inboxView(state([turn('deal-1', 'approval', 'pending')], [hs])).waiting
  assert.equal(waiting[0].action.kind, 'openApprovalCard')
})

test('a deal row the AI changed opens the plugin’s screen once read too (opened once, pressed again or looked up in 確認したもの)', () => {
  const read = notice('ai_changed', 'deal-3', AFTER, true, { aiChange: { pluginId: 'corporate-sales', operationId: 'op-31', undone: false, changed: ['確度'] } })
  const row = inboxView(state([], [read])).seen.find(r => r.key === 'record:deal-3')
  assert.deepEqual(row?.action, { kind: 'openPluginScreen', pluginId: 'corporate-sales', recordId: 'deal-3', title: row?.title })
  // A record no plugin changed opens its card as before.
  const plain = notice('nudged', 'task-9', AFTER, true)
  assert.equal(inboxView(state([], [plain])).seen.find(r => r.key === 'record:task-9')?.action.kind, 'openRecord')
})

test('an AI change says what changed first, before the AI and where, and wraps instead of being cut; an older server keeps the count', () => {
  const change = (shown: string[] | undefined, at: string, extra: Partial<NonNullable<NotificationItem['aiChange']>> = {}) =>
    notice('ai_changed', 'deal-7', at, false, { text: '佐藤さんの AIが「みなと商事」を自動で変えました：…', aiChange: { pluginId: 'p', operationId: `op-${++n}`, undone: false, changed: ['確度'], places: ['顧客の台帳'], ...(shown ? { shown } : {}), ...extra } })
  const two = inboxView(state([], [change(['確度 C（低）→ B（中）'], AFTER), change(['金額 800,000 → 1,500,000'], '2026-11-26T01:04:00Z')])).news[0]
  assert.equal(two.line, '確度 C（低）→ B（中）、金額 800,000 → 1,500,000 — AI が変えました（顧客の台帳）')
  assert.equal(two.lineWraps, true)
  // Looked at (read): the same words, with what was written back.
  const read = notice('ai_changed', 'deal-8', AFTER, true, { text: '…', aiChange: { pluginId: 'p', operationId: 'op-r', undone: true, changed: ['確度'], shown: ['確度 B → A'] } })
  assert.equal(inboxView(state([], [read])).seen[0].line, '確度 B → A — AI が変えました（元に戻しました）')
  // A server before `shown`: the count, cut like any line.
  const old = inboxView(state([], [change(undefined, AFTER)])).news[0]
  assert.deepEqual([old.line, old.lineWraps], ['1か所直しました（顧客の台帳）', undefined])
})

test('the AI-change summary steps aside: a newer other notice, a change written back, or a server that names no fields keep the notice’s own line', () => {
  const change = (extra: Partial<NonNullable<NotificationItem['aiChange']>>, at = AFTER) =>
    notice('ai_changed', 'deal-2', at, false, { text: '自動で変えました：確度 B → A', aiChange: { pluginId: 'p', operationId: `op-${++n}`, undone: false, changed: ['確度'], ...extra } })
  const newerOther = notice('nudged', 'deal-2', LATER, false, { text: '催促が届きました' })
  assert.equal(inboxView(state([], [change({}), newerOther])).news[0].line, '催促が届きました')
  assert.equal(inboxView(state([], [change({ undone: true })])).news[0].line, '自動で変えました：確度 B → A')
  // Its line steps aside; where it opens does not: the plugin's screen, which shows the record.
  for (const v of [inboxView(state([], [change({}), newerOther])), inboxView(state([], [change({ undone: true })])), inboxView(state([], [change({ changed: undefined })]))]) {
    assert.deepEqual(v.news[0].action, { kind: 'openPluginScreen', pluginId: 'p', recordId: 'deal-2', title: v.news[0].title })
  }
  // No place known: the count alone.
  assert.equal(inboxView(state([], [change({})])).news[0].line, '1か所直しました')
})

test('one AI change that wrote to the outside system and a company spreadsheet names both places; a server before `places` is read from `place`', () => {
  const T2 = '2026-11-26T01:04:00Z', T3 = '2026-11-26T01:05:00Z'
  const both = notice('ai_changed', 'deal-4', T2, false, { aiChange: { pluginId: 'corporate-sales', operationId: 'op-41', undone: false, changed: ['金額', '確度', '次のアクション'], place: '顧客の台帳', places: ['顧客の台帳', '係数表'] } })
  assert.equal(inboxView(state([], [both])).news[0].line, '3か所直しました（顧客の台帳・係数表）')
  // A newer server's notice beside an older server's (place only): each read its own way, each place once.
  const old = notice('ai_changed', 'deal-4', T3, false, { aiChange: { pluginId: 'corporate-sales', operationId: 'op-42', undone: false, changed: ['確度'], place: '顧客の台帳' } })
  assert.equal(inboxView(state([], [both, old])).news[0].line, '3か所直しました（顧客の台帳・係数表）')
})

test('a change written back names none of its places: only the changes still standing are summed up', () => {
  const T2 = '2026-11-26T01:04:00Z', T3 = '2026-11-26T01:05:00Z'
  const back = notice('ai_changed', 'deal-5', T2, false, { aiChange: { pluginId: 'corporate-sales', operationId: 'op-51', undone: true, changed: ['金額'], place: '顧客の台帳', places: ['顧客の台帳', '係数表'] } })
  const stands = notice('ai_changed', 'deal-5', T3, false, { aiChange: { pluginId: 'corporate-sales', operationId: 'op-52', undone: false, changed: ['確度'], place: '顧客の台帳', places: ['顧客の台帳'] } })
  assert.equal(inboxView(state([], [back, stands])).news[0].line, '1か所直しました（顧客の台帳）')
})

test('an AI turn that ended with nothing changed is a looked-at row saying so, never 新着 nor counted', () => {
  const over = notice('ai_started', 'deal-3', AFTER, true, { aiTurnOver: true, text: 'AI が「deal-3」を読みました。直す所はありませんでした' })
  const v = inboxView(state([], [over]))
  assert.deepEqual(v.seen.map(r => [r.key, r.badge.word, r.line]), [['record:deal-3', '読みました', over.text]])
  assert.equal(v.counts.news, 0)
})

test('an AI turn whose prepared changes wait for a person says so as a new row, never 「AI が始めました」', () => {
  const waits = notice('ai_started', 'deal-4', AFTER, false, { aiWaiting: true, text: 'AI が「deal-4」の変更を準備しました。柏木さんの確かめを待っています' })
  const v = inboxView(state([], [waits]))
  assert.deepEqual(v.news.map(r => [r.key, r.badge.word, r.line]), [['record:deal-4', '準備しました', waits.text]])
  // Wrote some too: the row keeps saying what waits, not only 「N か所直しました」.
  const mixed = notice('ai_started', 'deal-6', AFTER, false, { aiWaiting: true, text: 'AI が「deal-6」に反映しました。ほかの変更は、あなたの確かめを待っています' })
  const wrote = notice('ai_changed', 'deal-6', '2026-11-26T01:04:00Z', false, { aiChange: { pluginId: 'corporate-sales', operationId: 'op-61', undone: false, changed: ['確度'], place: '顧客の台帳', places: ['顧客の台帳'] } })
  assert.equal(inboxView(state([], [mixed, wrote])).news.find(r => r.key === 'record:deal-6')?.line, mixed.text)
})

test('an AI turn the server says has not started yet is 「これから始めます」, never 「AI が始めました」', () => {
  const soon = notice('ai_started', 'deal-7', AFTER, false, { aiToStart: true, text: 'AI が「deal-7」の反映をこれから始めます' })
  assert.deepEqual(inboxView(state([], [soon])).news.map(r => [r.key, r.badge.word]), [['record:deal-7', 'これから始めます']])
  const began = notice('ai_started', 'deal-8', AFTER, false, { text: 'AI が「deal-8」の反映を始めました' })
  assert.equal(inboxView(state([], [began])).news[0].badge.word, 'AI が始めました')
})

test('「受け取ってください」 opens the acceptance card beside the list, never the settings screen (UX check 12-23 ★4)', () => {
  const n = notice('job_accept_needed', '', AFTER, false, { text: '定期の仕事「朝の確かめ」の責任者になりました。' })
  const row = inboxView(state([], [n])).news.find(i => i.key === `notice:${n.id}`)
  assert.deepEqual(row?.action, { kind: 'openJobAccept' })
  assert.deepEqual(row && besideCardOf(row), { kind: 'job', id: 'waiting' })
})

test('「OK を省く」\'s digest or stop opens the list where each write can be taken back (never a record of its own)', () => {
  const digest = notice('ok_waiver', '', AFTER, false, { text: '12/22、OK を省いて決まった見積：3件。一覧で確かめて、1件ずつ元に戻せます' })
  const v = inboxView(state([], [digest]))
  const row = v.news.find(i => i.key === `notice:${digest.id}`)
  assert.deepEqual(row?.action, { kind: 'openOkWaivers' })
  assert.equal(row?.title, 'OK を省いている決まり')
})

test('a PC made usable by an admin is news with its own word and nothing to open (not the task list)', () => {
  const ready = notice('browser_pc_ready', '', AFTER, false, { text: 'ブラウザ操作：PC「Mac」を、管理者がブラウザ操作に使えるようにしました' })
  const row = inboxView(state([], [ready])).news.find(i => i.key === `notice:${ready.id}`)
  assert.deepEqual(row?.action, { kind: 'none' })
  assert.equal(row?.actionLabel, '確認した')
  assert.deepEqual(row?.badge, { tone: 'neutral', word: 'PC を使えるようにしました' })
})

test('a browser run waiting for a sign-in is news with its own word; its card is in the consultation, so the row opens nothing (not the task list)', () => {
  const waiting = notice('browser_login_waiting', '', AFTER, false, { text: 'ブラウザの仕事が、ログインのところで止まりました（サイト：shop.example.com）' })
  const row = inboxView(state([], [waiting])).news.find(i => i.key === `notice:${waiting.id}`)
  assert.deepEqual(row?.action, { kind: 'none' })
  assert.deepEqual(row?.badge, { tone: 'neutral', word: 'ログインを待っています' })
})
