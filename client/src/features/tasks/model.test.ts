// The list's placing rules (model.ts, tasks-ui.md). Guards: "today" is the company's day, not
// the PC's; a time today that has passed counts as overdue; the far future folds and only the
// member's own turn folds (nothing waiting for others hides); meetings to come sit with today's
// work and meetings over with today's done; the list shows only where the company setting says.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { TaskListItem } from '../../../shared/tasks'
import { askedByOthers, askPlaceOf as requestPlaceOf, bundleKindWord, bundleListWord, bundlePlacesOf, chosenBundlePlace, companyNow, mayMakePrivateBundle, privateBundleFolderNames, companyPathOf, dueText, dueWhen, listEvents, listRows, listSections, keptTaskTabFacts, taskTabShown, filterByTag, linkCandidates, meetingRowText, nextCard, nextMondayDue, overdueFixes, postponeChoices, turnSectionsForNewInbox, workOrder } from './model'
import type { RowMark } from '../../../shared/decide-inbox'
import type { TaskCardData, TaskCardResult } from '../../../shared/task-card'

// The card is no longer remounted per version (tasks-ui.md), so two reads can race: an older answer
// landing last must never replace a newer card; a failed re-read keeps the card unless it is gone.
test('a card read that lands late with an older version never replaces the newer card shown', () => {
  const at = (version: number): TaskCardResult => ({ success: true, card: { record: { version } } as unknown as TaskCardData })
  const shown = at(5)
  assert.equal(nextCard(shown, at(4)), shown)
  const newer = at(6)
  assert.equal(nextCard(shown, newer), newer)
  assert.equal(nextCard(null, at(4)).success, true)
  const offline: TaskCardResult = { success: false, offline: true, error: 'x' }
  assert.equal(nextCard(shown, offline), shown)
  const gone: TaskCardResult = { success: false, offline: false, notFound: true, error: '見つかりません' }
  assert.equal(nextCard(shown, gone), gone)
})

// Thursday 2026-11-05 15:45 in Japan (06:45 UTC).
const NOW = companyNow(Date.parse('2026-11-05T06:45:00.000Z'))

function item(id: string, turn: TaskListItem['turn'], due: string | null, tags: string[] = []): TaskListItem {
  return { id, type: 'task', typeLabel: 'タスク', title: id, state: 'todo', stateLabel: '未着手', version: 1, due, tags, turn, waitingFor: null, personal: false, own: true, actingFor: null, bundle: null, finishedAt: null }
}

test('today is the company\'s day: 00:30 in Tokyo is already the next day there', () => {
  const n = companyNow(Date.parse('2026-11-04T15:30:00.000Z'))
  assert.equal(n.date, '2026-11-05')
  assert.equal(n.weekday, 4)
})

test('a due reads from today: a passed time today is overdue, the week ends on Sunday', () => {
  assert.equal(dueWhen('2026-11-05T15:00', NOW), 'overdue')
  assert.equal(dueWhen('2026-11-05T17:00', NOW), 'today')
  assert.equal(dueWhen('2026-11-05', NOW), 'today')
  assert.equal(dueWhen('2026-11-04', NOW), 'overdue')
  assert.equal(dueWhen('2026-11-08', NOW), 'week')
  assert.equal(dueWhen('2026-11-09', NOW), 'later')
  // On a Sunday, tomorrow is not the far future.
  assert.equal(dueWhen('2026-11-02', companyNow(Date.parse('2026-11-01T03:00:00.000Z'))), 'week')
  assert.equal(dueText('2026-11-06T09:00', NOW), '明日 09:00')
  assert.equal(dueText('2026-11-10', NOW), '11/10（火）')
  assert.equal(dueText('2027-01-15', NOW), '2027/1/15（金）')
})

test('a 「議事録を確認する」 row names its meeting\'s day and time in company time (使い心地のメモ #40), never the stored UTC', () => {
  assert.equal(meetingRowText('2026-11-04T01:00:00.000Z', NOW), '会議 昨日 10:00')
  assert.equal(meetingRowText('2026-11-02T23:30:00.000Z', NOW), '会議 11/3（火） 08:30')
  assert.equal(meetingRowText('not a time', NOW), null)
})

test('by turn: only the member\'s own far future folds; meetings to come join their turn, meetings over join today\'s done', () => {
  const events = listEvents([
    { id: 'e1', title: '定例', start: '2026-11-05T01:00:00.000Z', end: '2026-11-05T01:30:00.000Z', allDay: false, online: false, attendeeCount: 4, hasExternalAttendees: false },
    { id: 'e2', title: 'B社', start: '2026-11-05T08:00:00.000Z', end: '2026-11-05T08:30:00.000Z', allDay: false, online: true, attendeeCount: 3, hasExternalAttendees: true },
  ], NOW)
  const sections = listSections([
    item('soon', 'mine', '2026-11-06'), { ...item('far', 'mine', '2026-12-10'), resting: true }, item('far-other', 'others', '2026-12-10'),
    // Started (not resting): stays in あなたの番 whatever its due — it is counted as this week's turn.
    { ...item('far-started', 'mine', '2026-12-11'), state: 'in_progress' },
    { ...item('someday', 'mine', null), resting: true }, item('no-due-asked', 'mine', null),
    item('acc', 'acceptance', null), item('done', 'done', null),
    item('late-mine', 'mine', '2026-11-03'), item('due-today', 'mine', '2026-11-05'),
  ], events, 'turn', NOW)
  const by = Object.fromEntries(sections.map(s => [s.key, s]))
  assert.deepEqual(sections.map(s => s.key), ['acceptance', 'overdue', 'today', 'next', 'others', 'later', 'someday', 'done'])
  // The member's turn by when (owner decision 2026-11-26): 期限切れ (one line, まとめて直す), 今日, このあと.
  assert.deepEqual([by.overdue.items.map(i => i.id), by.overdue.overdue], [['late-mine'], true])
  assert.deepEqual(by.today.items.map(i => i.id), ['due-today'])
  assert.deepEqual(by.next.items.map(i => i.id), ['soon', 'far-started', 'no-due-asked'])
  assert.equal(by.next.title, 'このあと')
  // A task not started with no due waits in 「いつか」, folded (owner 2026-11-03).
  assert.deepEqual(by.someday.items.map(i => i.id), ['someday'])
  assert.equal(by.someday.foldable, true)
  assert.equal(by.someday.title, 'いつか')
  assert.deepEqual(by.today.events.map(e => e.event.id), ['e2'])
  assert.equal(by.today.events[0].start, '17:00')
  assert.deepEqual(by.later.items.map(i => i.id), ['far'])
  assert.equal(by.later.foldable, true)
  assert.deepEqual(by.others.items.map(i => i.id), ['far-other'])
  assert.deepEqual(by.done.events.map(e => e.event.id), ['e1'])
})

test('「まとめて直す」: a due is moved only where the type allows the member, 「やめる」 only on their own task; 来週の月曜 is that Monday', () => {
  assert.deepEqual(overdueFixes(item('own', 'mine', '2026-11-03')), { move: true, drop: true })
  assert.deepEqual(overdueFixes({ ...item('asked', 'mine', '2026-11-03'), own: false }), { move: true, drop: false })
  assert.deepEqual(overdueFixes({ ...item('reply', 'mine', '2026-11-03'), type: 'reply_request' }), { move: true, drop: false })
  assert.deepEqual(overdueFixes({ ...item('approval', 'mine', '2026-11-03'), type: 'approval' }), { move: false, drop: false })
  // Before 「全部…」: how many of them someone else asked (their requester is told); one's own and a 返事のお願い are not.
  assert.equal(askedByOthers([item('own', 'mine', '2026-11-03'), { ...item('asked', 'mine', '2026-11-03'), own: false }, { ...item('reply', 'mine', '2026-11-03'), type: 'reply_request', own: false }]), 1)
  assert.equal(askedByOthers([item('own', 'mine', '2026-11-03')]), 0)
  // NOW is Thursday 2026-11-05: next Monday is 11/9; on a Monday it is the one a week on.
  assert.equal(nextMondayDue(NOW), '2026-11-09T09:00')
  assert.equal(nextMondayDue(companyNow(Date.parse('2026-11-09T01:00:00.000Z'))), '2026-11-16T09:00')
})

test('by date: overdue, today, tomorrow, this week, later (folded), no due — whoever holds it', () => {
  const sections = listSections([
    item('late', 'others', '2026-11-03'), item('today', 'mine', '2026-11-05T18:00'), item('tomorrow', 'mine', '2026-11-06T09:00'),
    item('week', 'ai', '2026-11-07'), item('later', 'mine', '2026-11-20'), item('none', 'mine', null),
  ], [], 'date', NOW)
  assert.deepEqual(sections.map(s => [s.key, s.items.map(i => i.id)]), [
    ['overdue', ['late']], ['today', ['today']], ['tomorrow', ['tomorrow']], ['week', ['week']], ['later', ['later']], ['none', ['none']],
  ])
  assert.equal(sections.find(s => s.key === 'later')?.foldable, true)
})

test('by bundle: each one with its open items, then the ones in none; the word is the kinds in the list', () => {
  const deal = { id: 'deal-a00001', title: 'A社 研修導入', typeLabel: '案件' }
  const proj = { id: 'project-b00001', title: '新サービス', typeLabel: 'プロジェクト' }
  const items = [
    { ...item('a2', 'others', '2026-11-09'), bundle: deal }, { ...item('a1', 'mine', '2026-11-06'), bundle: deal },
    { ...item('p1', 'mine', null), bundle: proj }, item('loose', 'mine', null), { ...item('fin', 'done', null), bundle: deal },
  ]
  const sections = listSections(items, [], 'bundle', NOW)
  assert.deepEqual(sections.map(s => [s.title, s.items.map(i => i.id)]), [
    ['A社 研修導入', ['a1', 'a2']], ['新サービス', ['p1']], ['案件・プロジェクトなし', ['loose']], ['今日終わったこと', ['fin']],
  ])
  assert.equal(sections[0].bundle?.id, 'deal-a00001')
  assert.equal(bundleListWord([{ ...item('x', 'mine', null), bundle: deal }]), '案件')
  assert.equal(bundleListWord([item('x', 'mine', null)]), 'プロジェクト')
  // Nothing in the list belongs to one: the department on screen's kind names it (営業部 → 案件).
  assert.equal(bundleListWord([item('x', 'mine', null)], '案件'), '案件')
  assert.equal(listSections([item('loose', 'mine', null)], [], 'bundle', NOW, '案件')[0].title, '案件なし')
})

test('a tag keeps only items carrying it', () => {
  assert.deepEqual(filterByTag([item('a', 'mine', null, ['営業']), item('b', 'mine', null, ['経理'])], '営業').map(i => i.id), ['a'])
})

// A busy company's first list took long enough that the やること tab looked gone (2026-11-25): the tab shows while the list is
// read, and only an answer (or the one this PC kept) that says the list is off here hides it.
test('the やること tab shows while the list is read; only a known answer hides it', () => {
  assert.equal(taskTabShown(null), true)
  const on = { available: true, taskList: true }
  assert.equal(taskTabShown(on), true)
  assert.equal(taskTabShown({ ...on, available: false }), false)
  assert.equal(taskTabShown({ ...on, taskList: false }), false)
  // What this PC kept is read strictly: anything malformed counts as not known.
  assert.deepEqual(keptTaskTabFacts({ available: true, taskList: false, listDepartmentIds: null }), { available: true, taskList: false }, 'an older app\'s keep still reads')
  assert.equal(keptTaskTabFacts({ available: true, taskList: 'yes' }), null)
  assert.equal(keptTaskTabFacts(null), null)
})

test('a dragged path is named inside the company folder; one outside it (or the folder itself) is not linked', () => {
  assert.equal(companyPathOf('/Users/me/会社/営業/見積.xlsx', '/Users/me/会社'), '営業/見積.xlsx')
  assert.equal(companyPathOf('/Users/me/会社/営業/見積.xlsx', '/Users/me/会社/'), '営業/見積.xlsx')
  assert.equal(companyPathOf('/Users/me/会社2/x.md', '/Users/me/会社'), null)
  assert.equal(companyPathOf('/Users/me/会社', '/Users/me/会社'), null)
})

test('meetings asking for their まとまり in one group become one row where the first stands; a lone one stays a row', () => {
  const base = { type: 'meeting', typeLabel: '会議', state: 'read', stateLabel: null, version: 1, due: null, tags: [], turn: 'mine' as const, waitingFor: null, personal: false, own: false, actingFor: null, bundle: null, finishedAt: null }
  const q = (id: string, key: string): TaskListItem => ({ ...base, id, title: id, needsBundle: true, bundleGroup: { key, label: `相手${key}` } })
  const task: TaskListItem = { ...base, id: 't1', type: 'task', title: 't1' }
  const rows = listRows([q('m1', 'a'), task, q('m2', 'b'), q('m3', 'a'), q('m4', 'a')])
  assert.deepEqual(rows.map(r => r.kind === 'item' ? r.item.id : `${r.label}:${r.items.map(i => i.id).join(',')}`), ['相手a:m1,m3,m4', 't1', 'm2'])
  // An item with a group key but no question (never happens from the server) is not swallowed.
  const odd: TaskListItem = { ...task, id: 't2', bundleGroup: { key: 'a', label: 'x' } }
  assert.equal(listRows([odd, q('m5', 'a')]).length, 2)
})

// 「＋ファイル・フォルダをつなぐ」: a folder must be linkable without dragging (owner decision 2026-11-03).
test('the link chooser offers every folder above the files once, then the files', () => {
  assert.deepEqual(linkCandidates(['営業部/見積/A社.md', '営業部/見積/B社.md', 'メモ.md']), [
    { path: '営業部', folder: true }, { path: '営業部/見積', folder: true },
    { path: '営業部/見積/A社.md', folder: false }, { path: '営業部/見積/B社.md', folder: false }, { path: 'メモ.md', folder: false },
  ])
})

// 「延ばす」 (owner 2026-11-03, 使い心地のメモ #7): more choices, each a different day, never past, a
// weekend or holiday moved to the next business day.
test('延ばす offers more days, each different, past ones left out, holidays and weekends moved to a business day', () => {
  const at = (c: Array<{ label: string; due: string }>) => c.map(x => `${x.label} ${x.due}`)
  // Thursday 2026-11-05 15:45: 1時間あと = 17:00 (今日の夕方 the same: left out); あさって = Sat → Mon 11/9
  // (来週の月曜 the same day: left out); 今週の金曜 = tomorrow (あしたの朝's day: left out).
  assert.deepEqual(at(postponeChoices(NOW)), [
    '1時間あと 2026-11-05T17:00', 'あしたの朝 2026-11-06T09:00', 'あさって 2026-11-09',
    '来週の金曜 2026-11-13', '2週間後 2026-11-19', '来月のはじめ 2026-12-01',
  ])
  // A company holiday on Monday 11/9 moves あさって on to Tuesday.
  assert.ok(at(postponeChoices(NOW, ['2026-11-09'])).includes('あさって 2026-11-10'))
  // Monday 2026-11-02 08:10: 今日の夕方 and 今週の金曜 offered; 文化の日 (Tue 11/3) moves あしたの朝 to Wednesday.
  const mon = at(postponeChoices(companyNow(Date.parse('2026-11-01T23:10:00.000Z'))))
  assert.ok(mon.includes('今日の夕方 2026-11-02T17:00'), mon.join())
  assert.ok(mon.includes('あしたの朝 2026-11-04T09:00'), mon.join())
  assert.ok(mon.includes('今週の金曜 2026-11-06'), mon.join())
  // Late on a Saturday: nothing today, no 今週の金曜 (past); 来月のはじめ (12/1) is a Tuesday.
  const saturday = companyNow(Date.parse('2026-11-07T14:30:00.000Z'))
  const sat = postponeChoices(saturday)
  assert.ok(sat.every(c => c.due.slice(0, 10) > saturday.date))
  assert.ok(!sat.some(c => c.label === '今週の金曜'))
  // Never two choices on one day after today, never the same time today.
  for (const list of [postponeChoices(NOW), sat]) {
    const dues = list.map(c => (c.due.slice(0, 10) === NOW.date ? c.due : c.due.slice(0, 10)))
    assert.equal(new Set(dues).size, dues.length)
  }
})

// Without the department tab an unknown place once meant 「全社を選んだ」 (design memo 2026-12-11 §3): the default follows
// 所属 alone, and whoever has none — or whose 所属 could not be read — is asked; 全社 is never the default.
test('a new 案件・プロジェクト defaults to the creator’s first department (所属); none, unreadable or loading never default to 全社', () => {
  const sales = { id: 's', name: '営業部', folder: '営業部' }
  const dev = { id: 'd', name: '開発部', folder: '開発部' }
  const kinds = {
    core: { type: 'project', name: 'プロジェクト' },
    departments: [{ id: 's', folder: '営業部', kind: { type: 'deal', name: '案件' } }],
    kinds: [],
  } as unknown as Parameters<typeof bundlePlacesOf>[0]
  // `affiliationPlaces().request`: the departments in the company's order, the home one when 所属 gives it.
  const fromOther = bundlePlacesOf(kinds, { state: 'known', choices: [sales, dev], home: dev })
  assert.equal(fromOther.defaultFolder, '開発部')
  assert.deepEqual(fromOther.choices.map(c => [c.name, c.kind?.name, c.departmentId]), [['営業部', '案件', 's'], ['開発部', 'プロジェクト', 'd']])
  const asked = bundlePlacesOf(kinds, { state: 'known', choices: [sales, dev] })
  assert.equal(asked.defaultFolder, undefined)
  assert.equal(asked.choices.some(c => c.folder === null), false)
  // Codex review (2nd): departments that could not be read ([]) with 所属 unreadable once offered 全社 alone. A failed read
  // is `loading` in the one answer (workspace/affiliation.test.ts), and loading never offers 全社: it waits.
  assert.deepEqual(bundlePlacesOf(kinds, { state: 'loading' }), { choices: [], waiting: true })
  // A company known to have no department: 全社 is the one place, still chosen by the member.
  assert.deepEqual(bundlePlacesOf(kinds, { state: 'company' }), { choices: [{ folder: null, name: '全社', kind: { type: 'project', name: 'プロジェクト' }, departmentId: null }] })
})


test('非公開 is offered exactly to who may make a private folder there: owners / admins anywhere, a manager in their department', () => {
  const sales = { folder: '営業部', name: '営業部', kind: null, departmentId: 's' }
  const whole = { folder: null, name: '全社', kind: null, departmentId: null }
  assert.equal(mayMakePrivateBundle(sales, { role: 'member', managedDepartmentIds: ['s'] }), true)
  assert.equal(mayMakePrivateBundle(sales, { role: 'member', managedDepartmentIds: ['d'] }), false)
  assert.equal(mayMakePrivateBundle(whole, { role: 'member', managedDepartmentIds: ['s'] }), false)
  assert.equal(mayMakePrivateBundle(whole, { role: 'admin', managedDepartmentIds: [] }), true)
  // Where the department makes a business plugin's kind (a 案件): never, for anyone (2026-12-22).
  const deals = { ...sales, kind: { type: 'deal', name: '案件', source: 'plugin' as const } }
  assert.equal(mayMakePrivateBundle(deals, { role: 'owner', managedDepartmentIds: [] }), false)
  assert.equal(mayMakePrivateBundle(deals, { role: 'member', managedDepartmentIds: ['s'] }), false)
})

test('a 非公開 one\'s folder name follows the folder-name rule, with -2… for a taken name', () => {
  assert.deepEqual(privateBundleFolderNames('A社 研修/導入', 'プロジェクト').slice(0, 2), ['A社-研修-導入', 'A社-研修-導入-2'])
  assert.equal(privateBundleFolderNames('...', 'プロジェクト')[0], 'プロジェクト')
})

// Working through the list (UX 点検 14, owner decision 2026-11-28): ↑ ↓ and 「3 / 11」 go over what the member sees and
// can still work on — never a folded section's hidden rows, a finished item, or 期限切れ (handled by 「まとめて直す」).
test('the work order is the rows on screen top to bottom: folded parts only once opened, nothing finished, no 期限切れ', () => {
  const meeting = (id: string): TaskListItem => ({ ...item(id, 'mine', null), type: 'meeting', needsBundle: true, bundleGroup: { key: 'g', label: '相手' } })
  const sections = listSections([
    item('acc', 'acceptance', null), item('late', 'mine', '2026-11-03'), item('today', 'mine', '2026-11-05'),
    item('soon', 'mine', '2026-11-06'), meeting('m1'), meeting('m2'), { ...item('someday', 'mine', null), resting: true },
    item('ai', 'ai', '2026-11-06'), item('done', 'done', null),
  ], [], 'turn', NOW)
  const closed = workOrder(sections, () => false)
  assert.deepEqual(closed, ['acc', 'today', 'soon', 'ai'])
  const opened = new Set(['someday', 'group:g'])
  assert.deepEqual(workOrder(sections, key => opened.has(key)), ['acc', 'today', 'soon', 'm1', 'm2', 'ai', 'someday'])
})

// The new 受け箱 (tasks-ui.md "The list with the new 受け箱"): 引き受け待ち is the 受け箱's ③, never a row here; a row with a
// mark (⑦, handed in by record id) comes first in 今日 whatever its due; the rest by when; 待っている holds the AI's and others'.
test('the new 受け箱\'s やること: no 引き受け待ち, the marked row first in 今日, 自分の番 / 待っている / 終わった', () => {
  const marks = new Map<string, RowMark>([['back-late', { tone: 'back', words: '案ができました' }]])
  const sections = turnSectionsForNewInbox([
    item('acc', 'acceptance', null), item('back-late', 'mine', '2026-11-20'), item('due-today', 'mine', '2026-11-05'),
    item('late', 'mine', '2026-11-03'), item('soon', 'mine', '2026-11-06'), { ...item('far', 'mine', '2026-12-10'), resting: true },
    item('someday', 'mine', null), item('ai', 'ai', null), item('other', 'others', '2026-11-07'), item('done', 'done', null),
  ], [], NOW, marks)
  const where = Object.fromEntries(sections.map(s => [s.key, s.items.map(i => i.id)]))
  assert.deepEqual(where, {
    overdue: ['late'], today: ['back-late', 'due-today'], next: ['soon', 'far'], someday: ['someday'], waiting: ['other', 'ai'], done: ['done'],
  })
  assert.deepEqual(sections.map(s => s.group), ['mine', 'mine', 'mine', 'mine', 'waiting', 'done'])
  assert.equal(sections.find(s => s.key === 'done')?.foldable, true)
  // Without a mark the same row goes by its due (the mark is the only thing that lifts it).
  const plain = turnSectionsForNewInbox([item('back-late', 'mine', '2026-11-20')], [], NOW, new Map())
  assert.deepEqual(plain.map(s => s.key), ['next'])
})

test('a request without a 案件 goes to the home department, asks, waits — or, with no department at all, to the company', () => {
  const sales = { id: 's', folder: '営業部', name: '営業部' }
  assert.deepEqual(requestPlaceOf({ state: 'known', choices: [sales], home: sales }), { kind: 'department', folder: '営業部', name: '営業部' })
  assert.deepEqual(requestPlaceOf({ state: 'known', choices: [sales] }), { kind: 'ask', choices: [{ folder: '営業部', name: '営業部' }] })
  assert.deepEqual(requestPlaceOf({ state: 'loading' }), { kind: 'loading' })
  assert.deepEqual(requestPlaceOf({ state: 'company' }), { kind: 'company' })
})

// Review of #1185–#1194: in a company with no department, 「新しい〇〇にする」 offered 全社 alone yet chose nothing, so the
// member had to pick the one choice there was.
test('the new 案件\'s place: the pick while offered, else the home, else the one place there is (全社 in a company without departments)', () => {
  const company = bundlePlacesOf(null, { state: 'company' })
  assert.equal(chosenBundlePlace(company, undefined)?.name, '全社')
  const two = bundlePlacesOf(null, { state: 'known', choices: [{ id: 's', folder: '営業部', name: '営業部' }, { id: 'd', folder: '開発部', name: '開発部' }] })
  assert.equal(chosenBundlePlace(two, undefined), undefined, 'two and no home: the member is asked')
  assert.equal(chosenBundlePlace(two, '開発部')?.folder, '開発部')
  const homed = bundlePlacesOf(null, { state: 'known', choices: two.choices.map(c => ({ id: c.departmentId!, folder: c.folder!, name: c.name })), home: { id: 's', folder: '営業部', name: '営業部' } })
  assert.equal(chosenBundlePlace(homed, undefined)?.folder, '営業部')
})

// Codex review of this fix: the one choice was taken also in a company with one department, for a member who belongs
// nowhere or whose 所属 could not be read — a department chosen for them. Only 全社 alone (no department) is taken.
test('one department and no home: the member is asked, never given it', () => {
  const one = bundlePlacesOf(null, { state: 'known', choices: [{ id: 's', folder: '営業部', name: '営業部' }] })
  assert.equal(chosenBundlePlace(one, undefined), undefined)
  assert.equal(chosenBundlePlace(one, '営業部')?.folder, '営業部')
})

test('the word of 「どの〇〇の会議ですか？」: the department\'s kind, else the company\'s own name, else the kinds it has while its own is off', () => {
  const core = { type: 'project', name: '企画', source: 'core' as const }
  const deal = { type: 'deal', name: '案件', source: 'plugin' as const }
  const kinds = { core, departments: [], kinds: [core, deal] }
  assert.equal(bundleKindWord(kinds, deal), '案件')
  assert.equal(bundleKindWord(kinds, null), '企画')
  assert.equal(bundleKindWord({ ...kinds, coreOff: true }, null), '案件')
  assert.equal(bundleKindWord(null, null), 'プロジェクト')
})
