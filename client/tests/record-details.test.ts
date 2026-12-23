// A meeting's and a 来た連絡's own parts (client/shared/record-details.ts). Guards: only well-formed
// ids from the record's pointer ever become a link out (a crafted id cannot point elsewhere); no
// body text is made up — a 連絡's summary only; a Slack sender id is never shown as a name; a
// bundle's やること are grouped by whose turn; the AI band says only what the run and 経緯 say.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LedgerEntry } from '../../shared/core/record-ledger'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { RecordSummary } from '../../shared/types/records'
import { aiOnRecord } from '../electron/features/record-views/ipc'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { parseTypeFile } from '../../shared/core/record-types'
import { BUNDLE_TILE_FIELDS, type BundleActionArg, bundleArgShown, bundleArgsToSend, bundleActionsOf, bundleDetailOf, bundleMenuActions, bundleTileAction, DETAIL_FIELDS, incomingHandle, incomingNeedsReply, recordDetailOf } from '../shared/record-details'

const people = { 'u-sato': '佐藤', 'u-abe': '阿部' }

test('a meeting opens its own Google documents and its day, nothing from a malformed pointer', () => {
  const ref = JSON.stringify({ conference: 'c', event: 'e', docs: [{ kind: 'notes', id: 'notesDoc12345' }, { kind: 'transcript', id: '../../evil?x=1' }] })
  const m = recordDetailOf({ type: 'meeting', summary: '', fields: { meeting_at: '2026-11-05T14:30', source_ref: ref, attendees: '["u-sato","u-gone"]', external_count: 2, assignee: 'u-abe', summary_text: '要約' } }, people)
  assert.equal(m?.kind, 'meeting')
  if (m?.kind !== 'meeting') return
  assert.deepEqual(m.opens.map(o => o.url), ['https://docs.google.com/document/d/notesDoc12345/edit', 'https://calendar.google.com/calendar/r/day/2026/11/5'])
  assert.deepEqual(m.attendees, ['佐藤'])
  assert.equal(m.assignee, '阿部')
  assert.equal(m.summary, '要約')
  const broken = recordDetailOf({ type: 'meeting', summary: '', fields: { source_ref: '{not json' } }, people)
  assert.deepEqual(broken?.kind === 'meeting' && broken.opens, [])
})

test('a 来た連絡 opens the original in Slack or Gmail only from a well-formed pointer', () => {
  const slack = recordDetailOf({ type: 'interaction', summary: '資料を送ってほしい', fields: { channel: 'slack', source_ref: 'slack:C0123ABCD:1730800000.123456', from_address: 'slack:U999', needs_reply: true } }, people)
  assert.deepEqual(slack?.kind === 'incoming' && { open: slack.open?.url, from: slack.from, summary: slack.summary, needsReply: slack.needsReply },
    { open: 'https://slack.com/archives/C0123ABCD/p1730800000123456', from: null, summary: '資料を送ってほしい', needsReply: true })
  const gmail = recordDetailOf({ type: 'interaction', summary: '', fields: { channel: 'email', source_ref: 'gmail:18c2f0a1b2c3d4e5', from_address: 'suzuki@a.example' } }, people)
  assert.deepEqual(gmail?.kind === 'incoming' && [gmail.open?.url, gmail.from], ['https://mail.google.com/mail/u/0/#all/18c2f0a1b2c3d4e5', 'suzuki@a.example'])
  for (const ref of ['slack:C01/../x:1730800000.1', 'slack:C0123ABCD:nope', 'gmail:a/b', 'https://evil.example']) {
    const d = recordDetailOf({ type: 'interaction', summary: '', fields: { source_ref: ref } }, people)
    assert.equal(d?.kind === 'incoming' && d.open, null, ref)
  }
})

// Owner FB 2026-12-02: 「Slack で開く」 went through the browser first. With the member's workspace id the message's
// conversation opens in the desktop app in Slack's documented forms (a DM as the sender's DM, a channel as the
// channel; none names a message); the web link always stays as the fallback; a thread reply, which the conversation
// alone does not show, a DM whose sender is unknown, an unknown or malformed workspace, or a connector without an app
// link get no app link.
test('a 来た連絡 offers its service\'s app link only with a well-formed workspace and never for a thread reply', () => {
  const incoming = (fields: Record<string, unknown>, spaces: Record<string, string>) => {
    const d = recordDetailOf({ type: 'interaction', summary: '', fields }, people, null, undefined, spaces)
    return d?.kind === 'incoming' ? d.open : null
  }
  const top = { channel: 'chat', source_ref: 'slack:D0123ABCD:1730800000.123456', thread_ref: 'slack:D0123ABCD:1730800000.123456', from_address: 'slack:U0SENDER1' }
  assert.deepEqual(incoming(top, { slack: 'T0DIV123' }), {
    kind: 'slack', label: 'Slack で開く', url: 'https://slack.com/archives/D0123ABCD/p1730800000123456', appUrl: 'slack://user?team=T0DIV123&id=U0SENDER1',
  })
  const mention = { channel: 'chat', source_ref: 'slack:C0123ABCD:1730800000.123456', from_address: 'slack:U0SENDER1' }
  assert.equal(incoming(mention, { slack: 'T0DIV123' })?.appUrl, 'slack://channel?team=T0DIV123&id=C0123ABCD')
  const reply = { ...top, source_ref: 'slack:D0123ABCD:1730800099.000100' }
  for (const [fields, spaces] of [
    [top, {}], [top, { slack: 't0div' }], [top, { slack: 'T0DIV&id=C9' }], [top, { google: 'T0DIV123' }],
    [reply, { slack: 'T0DIV123' }], [{ ...top, thread_ref: 'slack:C9999999:1730800000.123456' }, { slack: 'T0DIV123' }],
    [{ ...top, from_address: 'slack:unknown' }, { slack: 'T0DIV123' }], [{ ...top, from_address: null }, { slack: 'T0DIV123' }],
  ] as Array<[Record<string, unknown>, Record<string, string>]>) {
    const open = incoming(fields, spaces)
    assert.ok(open?.url.startsWith('https://slack.com/archives/'), JSON.stringify([fields, spaces]))
    assert.equal(open?.appUrl, undefined, JSON.stringify([fields, spaces]))
  }
  const gmail = incoming({ channel: 'email', source_ref: 'gmail:18c2f0a1b2c3d4e5' }, { slack: 'T0DIV123', google: 'x' })
  assert.equal(gmail?.appUrl, undefined)
})

test('a bundle\'s やること by whose turn: 「あなたの番」 only for the member, the checker\'s turn while checked, finished apart', () => {
  const t = (id: string, state: string, fields: Record<string, string>) =>
    ({ id, type: 'task', typeVersion: 9, title: id, summary: '', path: null, state, fields, version: 1, updatedAt: '' })
  const linked = [
    t('mine', 'todo', { assignee: 'u-sato' }), t('abe', 'in_progress', { assignee: 'u-abe', due: '2026-11-07T17:00' }),
    t('checked', 'review', { assignee: 'u-abe', reviewer: 'u-sato' }), t('prep', 'preparing', { assignee: 'u-sato' }),
    t('over', 'done', { assignee: 'u-abe' }),
    { id: 'approval-1', type: 'approval', typeVersion: 5, title: '金額', summary: '', path: null, state: 'pending', fields: {}, version: 1, updatedAt: '' },
    { id: 'approval-2', type: 'approval', typeVersion: 5, title: '前の', summary: '', path: null, state: 'approved', fields: {}, version: 1, updatedAt: '' },
  ]
  const b = bundleDetailOf({ fields: { owner: 'u-abe', purpose: '窓口を3つに' } }, linked, 'u-sato', people)
  assert.deepEqual(b.groups.map(g => [g.title, g.tasks.map(x => `${x.id}:${x.turn}`)]), [
    ['あなたの番', ['mine:あなたの番', 'checked:あなたの番']],
    ['AI の番', ['prep:AI の番']],
    ['ほかの人の番・返事待ち', ['abe:阿部さんの番']],
    ['終わったこと', ['over:null']],
  ])
  assert.deepEqual([b.owner, b.purpose, b.done, b.total, b.pendingApprovals], ['阿部', '窓口を3つに', 1, 5, ['approval-1']])
})

test('the AI on a record: working while its run is held or open; 「反映しました」 only when the newest change is the AI\'s', () => {
  const run = (state: string, recordId = 'deal-1') => ({ recordId, state }) as unknown as AiRunView
  const entry = (version: number, actorKind: string) => ({ version, action: 'create', actorId: 'x', actorKind, at: '2026-11-05T06:38:00Z', note: '', changes: [] }) as unknown as LedgerEntry
  assert.deepEqual(aiOnRecord('deal-1', [run('running')], [entry(2, 'ai')], undefined, {}), { working: true, done: null })
  assert.equal(aiOnRecord('deal-1', [run('done')], [entry(1, 'human'), entry(2, 'ai')], undefined, {})?.done?.text, '作りました')
  assert.equal(aiOnRecord('deal-1', [run('waiting_person')], [entry(2, 'ai'), entry(3, 'human')], undefined, {})?.done, null)
  assert.equal(aiOnRecord('deal-1', [run('running', 'deal-2')], [], undefined, {})?.working, false)
})

test('the AI band never says 「反映しました」 for what only waits: a pending 承認のお願い made since its changes names who checks it', () => {
  const run = (state: string) => ({ recordId: 'deal-1', state }) as unknown as AiRunView
  const entry = (version: number, actorKind: string, at: string, fields: string[] = []) =>
    ({ version, action: 'x', actorId: 'x', actorKind, at, note: '', changes: fields.map(field => ({ field, before: null, after: 1 })) }) as unknown as LedgerEntry
  const approval = (id: string, assignee: string, updatedAt: string, state = 'pending') =>
    ({ id, type: 'approval', state, updatedAt, fields: { assignee }, title: '', summary: '', path: null, version: 1, typeVersion: null }) as unknown as RecordSummary
  const people = { 'u-kashiwagi': '柏木', 'u-abe': '阿部' }
  const human = entry(1, 'human', '2026-12-24T01:00:00Z')
  const moved = entry(2, 'ai', '2026-12-24T02:00:00Z', ['state', 'links.meeting'])
  // Only prepared: nothing of its own written, someone else checks.
  const only = aiOnRecord('deal-1', [run('done')], [human, moved], undefined, people, [approval('ap-1', 'u-kashiwagi', '2026-12-24T02:00:00Z')], 'u-abe')?.done
  assert.deepEqual([only?.prepared, only?.waitsFor], [true, '柏木さん'])
  // Wrote a value and prepared the rest, the member's own check: both.
  const both = aiOnRecord('deal-1', [run('done')], [human, moved, entry(3, 'ai', '2026-12-24T02:01:00Z', ['amount'])], undefined, people, [approval('ap-1', 'u-abe', '2026-12-24T02:00:00Z')], 'u-abe')?.done
  assert.deepEqual([both?.prepared, both?.waitsFor], [undefined, 'あなた'])
  // An approval from before the AI's changes, or one already decided, is not what it prepared.
  // A person's press started the turn and the AI's first change on the record is its finish, after the request it made.
  const pressed = aiOnRecord('deal-1', [run('done')], [human, entry(2, 'ai', '2026-12-24T03:00:00Z', ['state'])], undefined, people, [approval('ap-3', 'u-kashiwagi', '2026-12-24T02:30:00Z')], 'u-abe')?.done
  assert.deepEqual([pressed?.prepared, pressed?.waitsFor], [true, '柏木さん'])
  for (const a of [approval('ap-0', 'u-kashiwagi', '2026-12-24T00:30:00Z'), approval('ap-2', 'u-kashiwagi', '2026-12-24T02:00:00Z', 'approved')]) {
    const d = aiOnRecord('deal-1', [run('done')], [human, moved], undefined, people, [a], 'u-abe')?.done
    assert.deepEqual([d?.prepared, d?.waitsFor], [undefined, undefined])
  }
})

// Owner FB #30: a プロジェクト can be ended in the app. Guards: only what the type's `who` gives the member
// by what the app knows (its 責任者) is offered — never to anyone else, so nothing the server refuses is
// shown; ［終える］ is the main button and ［やめる］ in 「…」 with the fields to change; a finished one only
// ［もう一度始める］; 終える / やめる end it (its tab closes), もう一度始める does not.
const project = coreTypeDefinitions().find(d => d.name === 'project')!
const names = (a: ReturnType<typeof bundleActionsOf>) => a && { main: a.main?.title ?? null, more: a.more.map(x => x.title) }

test('a プロジェクト\'s buttons: its 責任者 gets ［終える］ and 「…」 ［やめる］ and the fields; a finished one ［もう一度始める］', () => {
  const active = bundleActionsOf(project, 'active', { owner: 'u-sato', purpose: '窓口を3つに', due: '2026-12-01' }, 'u-sato', people)
  assert.deepEqual(names(active), { main: '終える', more: ['やめる', '責任者を替える', 'なんのためを書く', '期限を変える'] })
  assert.deepEqual([active!.main!.ends, active!.main!.noteOffered], [true, false])
  const cancel = active!.more.find(a => a.action === 'cancel')!
  assert.deepEqual([cancel.ends, cancel.noteOffered, cancel.noteRequired, cancel.args], [true, true, false, []])
  // The fields come prefilled; 責任者を替える chooses among the members, the member first as 自分.
  assert.deepEqual(active!.more.find(a => a.action === 'set_due')!.args, [{ name: 'due', label: '期限', kind: 'date', value: '2026-12-01' }])
  assert.equal(active!.more.find(a => a.action === 'set_owner')!.ends, false)
  assert.deepEqual(active!.people.map(p => p.id), ['u-sato', 'u-abe'])
  for (const state of ['done', 'cancelled']) {
    const back = bundleActionsOf(project, state, { owner: 'u-sato' }, 'u-sato', people)
    assert.deepEqual(names(back), { main: 'もう一度始める', more: [] }, state)
    assert.equal(back!.main!.ends, false)
  }
})

test('a プロジェクト\'s buttons are never offered to someone the type does not name (an admin or manager is the server\'s to allow)', () => {
  assert.equal(bundleActionsOf(project, 'active', { owner: 'u-abe' }, 'u-sato', people), null)
  assert.equal(bundleActionsOf(project, 'active', { owner: 'u-sato' }, null, people), null)
  assert.equal(bundleActionsOf(undefined, 'active', { owner: 'u-sato' }, 'u-sato', people), null)
})

// Owner FB #34 (2026-11-13): a プロジェクト the AI made without a 責任者 had no button for anyone.
// Project v2's 責任者を替える has `who_fallback: [anyone]` (the server's whoWithFallback): with no
// 責任者 every reader gets that one action — never 終える / やめる / the other fields.
test('a プロジェクト without a 責任者: every reader gets 責任者を替える only (its who_fallback); once named, only the 責任者', () => {
  for (const fields of [{}, { owner: null }, { owner: '' }, { purpose: '窓口を3つに' }] as Array<Record<string, string | null>>) {
    const none = bundleActionsOf(project, 'active', fields, 'u-sato', people)
    assert.deepEqual(names(none), { main: null, more: ['責任者を替える'] }, JSON.stringify(fields))
    assert.deepEqual(none!.more[0].args.map(a => [a.name, a.kind, a.value]), [['owner', 'person', null]])
    assert.deepEqual(none!.people.map(p => p.id), ['u-sato', 'u-abe'])
  }
  // Finished: nothing (set_owner is from active only; reopen stays the 責任者's).
  assert.equal(bundleActionsOf(project, 'done', {}, 'u-sato', people), null)
  // A 責任者 named: the fallback is gone.
  assert.equal(bundleActionsOf(project, 'active', { owner: 'u-abe' }, 'u-sato', people), null)
  // A type without who_fallback (project v1, as an older server sends it): nothing, as before.
  const v1 = { ...project, actions: Object.fromEntries(Object.entries(project.actions).map(([k, a]) => [k, { ...a, whoFallback: undefined }])) }
  assert.equal(bundleActionsOf(v1, 'active', {}, 'u-sato', people), null)
})

// The app's fallback is narrower than the server's: a `who` naming `link:<link>.<field>` people (a parent
// まとまり's 責任者, unknown to the app) never opens it, even with the record's own person field empty.
test('who_fallback is not offered when who names a linked record\'s people (the app cannot know them)', () => {
  const text = ['---', 'label: 小さな案件', 'version: 1', 'storage: server', 'implements: [bundle]', 'fields:',
    '  owner: { label: 責任者, kind: person, source: server }', '  purpose: { label: なんのため, kind: text, source: server }',
    'links:', '  parent: { label: 親, interface: bundle, cardinality: one }',
    'states: [open, done]', 'initial: open', 'final: [done]', 'actions:',
    '  set_owner: { label: 責任者を替える, from: [open], who: [owner, link:parent.owner], who_fallback: [anyone], args: { owner: person } }', '---', ''].join('\n')
  const parsed = parseTypeFile('small', text)
  assert.ok(parsed.ok, JSON.stringify(parsed))
  assert.equal(bundleActionsOf(parsed.definition, 'open', {}, 'u-sato', people), null)
  // Without the link entry the same type does offer it (the guard, not the type, decides).
  const plain = parseTypeFile('small', text.replace('who: [owner, link:parent.owner]', 'who: [owner]'))
  assert.ok(plain.ok, JSON.stringify(plain))
  assert.deepEqual(names(bundleActionsOf(plain.definition, 'open', {}, 'u-sato', people)), { main: null, more: ['責任者を替える'] })
})

test('a business plugin\'s 案件 gets its own type\'s actions the same way; the AI\'s steps, link setters and an action asking for something with no input here is shown with its reason, never dropped', () => {
  const text = ['---', 'label: 案件', 'version: 1', 'storage: server', 'implements: [bundle]', 'fields:',
    '  owner: { label: 責任者, kind: person, source: server }', '  purpose: { label: なんのため, kind: text, source: server }',
    '  stage: { label: 段階, kind: choice, options: [a, b], option_labels: { a: はじめ, b: おわり }, source: server }', '  heads: { label: 人数, kind: number, source: server }', '  marks: { label: 印, kind: tags, source: server }', 'links:', '  related: { label: 関係, target: deal, cardinality: many }',
    'states: [open, won, lost]', 'initial: open', 'final: [won, lost]', 'actions:',
    '  win: { label: 受注にする, from: [open], to: won, who: [owner, admin] }',
    '  lose: { label: 失注にする, from: [open], to: lost, who: [owner], note: required }',
    '  set_stage: { label: 段階を変える, from: [open], who: [owner], args: { stage: choice } }',
    '  label_it: { label: 印をつける, from: [open], who: [owner], args: { marks: tags } }',
    '  only_marks: { label: 印だけ直す, from: [open], who: [owner], args: { marks: tags }, optional: [marks] }',
    '  on_tab: { label: タブから直す, from: [open], who: [owner], args: { stage: choice }, via: [plugin] }',
    '  fix: { label: まとめて直す, from: [open], who: [owner], args: { stage: choice, heads: number, marks: tags, purpose: text }, optional: [stage, heads, marks, purpose] }',
    '  relate: { label: 関係をつなぐ, from: [open], who: [owner], links: [related] }',
    '  ai_note: { label: AI がまとめる, from: [open], to: won, who: [ai] }',
    '  reopen: { label: 商談に戻す, from: [won, lost], to: open, who: [owner] }', '---', ''].join('\n')
  const parsed = parseTypeFile('deal', text)
  assert.ok(parsed.ok, JSON.stringify(parsed))
  const deal = parsed.definition
  const open = bundleActionsOf(deal, 'open', { owner: 'u-sato' }, 'u-sato', people)
  assert.deepEqual(names(open), { main: '受注にする', more: ['失注にする', '段階を変える', '印をつける', '印だけ直す', 'まとめて直す'] })
  const by = (n: string) => open!.more.find(a => a.action === n)!
  assert.deepEqual(by('set_stage').args, [{ name: 'stage', label: '段階', kind: 'choice', value: null, options: [{ value: 'a', label: 'はじめ' }, { value: 'b', label: 'おわり' }] }])
  // No input for 印 (tags): shown, with what it cannot ask for; left out where the type lets it be.
  assert.deepEqual([by('label_it').cannotAsk, by('label_it').args], [['印'], []])
  assert.deepEqual(by('only_marks').cannotAsk, ['印'])
  assert.deepEqual([by('fix').cannotAsk, by('fix').args.map(a => [a.name, a.optional])], [undefined, [['stage', true], ['heads', true], ['purpose', true]]])
  assert.deepEqual([open!.more[0].ends, open!.more[0].noteRequired], [true, true])
  assert.deepEqual(names(bundleActionsOf(deal, 'lost', { owner: 'u-sato' }, 'u-sato', people)), { main: '商談に戻す', more: [] })
})

// Owner 2026-11-27 (「その場で直す」): a プロジェクト's なんのため・責任者・期限 are corrected in their tiles. Guards: only an action the
// member may run that sets exactly that one field and asks nothing else is taken there (a reason the type requires keeps it
// in 「…」's window); what a tile takes is not offered again in 「…」; nobody else gets a tile editor; the 期限 tile shows the
// stored due (and it is not repeated under 「ほかの項目」).
test('a プロジェクト\'s tiles: なんのため・責任者・期限 corrected in place by its 責任者 only, and gone from 「…」', () => {
  const fields = { owner: 'u-sato', purpose: '窓口を3つに', due: '2026-12-01T17:00' }
  const active = bundleActionsOf(project, 'active', fields, 'u-sato', people)!
  assert.deepEqual(BUNDLE_TILE_FIELDS.map(f => bundleTileAction(active, f)?.action), ['set_purpose', 'set_owner', 'set_due'])
  assert.deepEqual(bundleMenuActions(active).map(a => a.title), ['やめる'])
  // Someone the type does not name gets no editor (plain text).
  assert.equal(bundleTileAction(bundleActionsOf(project, 'active', { owner: 'u-abe' }, 'u-sato', people) ?? undefined, 'due'), null)
  // Without a 責任者 a reader may only name one: 責任者 is a tile editor, the other tiles are text.
  const none = bundleActionsOf(project, 'active', {}, 'u-sato', people)!
  assert.deepEqual(BUNDLE_TILE_FIELDS.map(f => bundleTileAction(none, f)?.action ?? null), [null, 'set_owner', null])
  // A type that requires a reason keeps that action in 「…」 (its window asks for the reason).
  const withNote = { ...active, more: active.more.map(a => (a.action === 'set_due' ? { ...a, noteRequired: true } : a)) }
  assert.equal(bundleTileAction(withNote, 'due'), null)
  assert.deepEqual(bundleMenuActions(withNote).map(a => a.title), ['やめる', '期限を変える'])
  assert.equal(bundleDetailOf({ fields }, [], 'u-sato', people).due, '2026-12-01T17:00')
  assert.ok(DETAIL_FIELDS.bundle.has('due'))
})

// 「返事が要る」 (inbox.md): the member's press makes a 返事のお願い and leaves the AI's judgement on the message as it was, so the
// card says 返事が要る while an open 返事のお願い links it — not for a finished one, nor for other work.
test('a 来た連絡 says 返事が要る when the AI judged so or an open 返事のお願い links it', () => {
  assert.equal(incomingNeedsReply(true, []), true)
  assert.equal(incomingNeedsReply(false, []), false)
  assert.equal(incomingNeedsReply(false, [{ type: 'reply_request' }]), true)
  assert.equal(incomingNeedsReply(false, [{ type: 'reply_request', finished: true }, { type: 'task' }]), false)
})

// Owner report 2026-12-04: a 来た連絡 whose original was gone sat in 「AI の番」 for ever and its card had nothing to press.
test('a 届いた message of the member\'s own offers ［対応済みにする］ unless the AI works on it now; nor to anyone else', () => {
  const msg = { id: 'interaction-abcdef', type: 'interaction', state: 'received', personal: true as const, fields: { assignee: 'u-me' } }
  const now = Date.parse('2026-12-10T10:00:00Z')
  const run = (state: string, claimExpiresAt: string | null = null, recordId = msg.id) => ({ recordId, state, claimExpiresAt }) as unknown as AiRunView
  const may = (m: Parameters<typeof incomingHandle>[0], me: string | null, runs: AiRunView[]) => incomingHandle(m, me, runs, now)
  // Stopped, ended well before this message came, or no run at all (the runner stopped on this PC alone).
  for (const state of ['retry_later', 'waiting_person', 'waiting_setup', 'done']) assert.equal(may(msg, 'u-me', [run(state)]), true, state)
  assert.equal(may(msg, 'u-me', []), true)
  // The AI works on it now; one whose claim ran out was cut off, another record's is not this one's.
  assert.equal(may(msg, 'u-me', [run('running', '2026-12-10T10:05:00Z')]), false)
  assert.equal(may(msg, 'u-me', [run('running', '2026-12-04T05:20:00Z')]), true)
  assert.equal(may(msg, 'u-me', [run('running', '2026-12-10T10:05:00Z', 'interaction-other1')]), true)
  // Someone else's, not owner-only for the reader, or no longer 届いた.
  assert.equal(may(msg, 'u-bob', [run('waiting_person')]), false)
  assert.equal(may(msg, null, [run('waiting_person')]), false)
  assert.equal(may({ ...msg, personal: undefined }, 'u-me', [run('waiting_person')]), false)
  assert.equal(may({ ...msg, state: 'unsure' }, 'u-me', [run('waiting_person')]), false)
  assert.equal(may({ ...msg, type: 'task' }, 'u-me', [run('waiting_person')]), false)
})

test('what a press sends: required values all, the ones that may be left out only when filled with something new', () => {
  const arg = (name: string, kind: BundleActionArg['kind'], value: string | null, optional = true): BundleActionArg => ({ name, label: name, kind, value, ...(optional ? { optional: true } : {}) })
  const fix = { onlySets: true, args: [arg('heads', 'number', '3'), arg('place', 'text', '会議室'), arg('ok', 'boolean', null), arg('at', 'datetime', null)] }
  const now = Object.fromEntries(fix.args.map(a => [a.name, bundleArgShown(a)]))
  // Nothing changed, or emptied: nothing to press for (leaving out never empties a field).
  assert.equal(bundleArgsToSend(fix, now), null)
  assert.equal(bundleArgsToSend(fix, { ...now, place: ' ' }), null)
  assert.deepEqual(bundleArgsToSend(fix, { ...now, heads: '5', ok: 'false' }), { heads: 5, ok: false })
  assert.deepEqual(bundleArgsToSend(fix, { ...now, at: '2026-12-25T10:00' }), { at: new Date('2026-12-25T10:00').toISOString() })
  // An action that moves the record is pressed with nothing filled in.
  assert.deepEqual(bundleArgsToSend({ ...fix, onlySets: false }, now), {})
  // Required ones: asked for, and sent as they are even when unchanged.
  const must = { onlySets: true, args: [arg('place', 'text', '会議室', false)] }
  assert.equal(bundleArgsToSend(must, { place: '' }), null)
  assert.deepEqual(bundleArgsToSend(must, { place: '会議室' }), { place: '会議室' })
  // An untouched time or day goes as stored (the input shows less of it); a number written another way is the same number.
  const at = '2026-12-25T08:25:44.500Z'
  const times = { onlySets: true, args: [arg('at', 'datetime', at, false), arg('on', 'date', '2026-12-25T10:00', false), arg('heads', 'number', '3')] }
  assert.deepEqual(bundleArgsToSend(times, { at: bundleArgShown(times.args[0]), on: '2026-12-25', heads: '3.0' }), { at, on: '2026-12-25T10:00' })
})
