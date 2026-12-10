/**
 * 「頼んだこと」 above the inbox (とまり design 2026-11-30 §2-3, §3-3, §4-5, piece T12; client/shared/tomari-asked.ts,
 * electron/features/tomari/asked.ts, asked-ipc.ts, relay.ts `answer`). Guards:
 * - order and folding: T1's order (states first, 「あなたの番です」 the longest waiting first), three rows, the rest folded,
 *   済みました gone after a day; ② 「2時間待ち」; ⌘K 「次のあなたの番へ」 opens the longest waiting;
 * - ⑤ 「動きがありません」 only on 進めています from 30 minutes, a note — the state stays;
 * - ① ［答える］ only while the handed consultation asks a question or for a check (never a permission), and what goes is
 *   exactly the member's words with a mark made at their press for exactly them, to the file's consultation, as its next
 *   turn — another text, no mark, another request's turn, the gate off: nothing is sent;
 * - ④ 「昨日から」 never counts or names a request linking a record the member cannot read now (nor one not read yet); a
 *   row never names an unreadable record either;
 * - ⑥ only consultations とまり really started (not a waiting placeholder) are tagged;
 * - the settle card (T9) is one 「頼んだこと」 with one card to press; the member's answer takes the count to 0 (済みました),
 *   and another card id creates nothing;
 * - main hands nothing where the gate does not show とまり, and closing the app notes the time for ④;
 * - every row is named by what it is — a consultation's or a readable record's title, a card by its kind's fixed name, else
 *   a fixed word for what it is — never the heading's 「頼んだこと」; a card row opens とまり's conversation at its message; a
 *   handed consultation gone from this PC opens nothing and says so; 済みました leaves after a day or once put away
 *   (［確認した］ / opened), kept across a later put, and shows again if the request moves.
 */
import { test, after } from 'node:test'
import { tomariSummaryGroupOf, tomariSummaryText } from '../shared/tomari-handoff'
import assert from 'node:assert/strict'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import {
  TOMARI_ASKED_SHOWN, tomariAnswerOffered, tomariAskedSummary, tomariAskedItems, tomariAskedRows, tomariNextYourTurnSession, tomariSinceLines, tomariSinceShown,
  TOMARI_SINCE_GAP_MS, type TomariAskedItem, type TomariLiveStatus,
} from '../shared/tomari-asked'
import { TOMARI_DONE_SHOWN_MS, TOMARI_STILL_AFTER_MS } from '../shared/tomari-requests'
import type { TomariMessage } from '../shared/tomari-file'
import { createRelayMouth, type RelayOffer } from '../electron/features/relay/mouth'
import { createTomariRelay, TOMARI_ANSWERED_LINE } from '../electron/features/tomari/relay'
import { createTomariStore } from '../electron/features/tomari/store'
import { createTomariAsked } from '../electron/features/tomari/asked'
import { registerTomariAskedIpc } from '../electron/features/tomari/asked-ipc'
import { createOwnWordsMarks } from '../electron/features/chat/own-words'
import { createTomariHandoffs } from '../electron/features/tomari/handoff'
import { registerTomariHandoffIpc } from '../electron/features/tomari/handoff-ipc'
import type { HiddenStartOwner } from '../electron/features/chat/hidden-starts'

const MIN = 60_000
const NOW = 1_800_000_000_000

const item = (over: Partial<TomariAskedItem> & Pick<TomariAskedItem, 'id' | 'state'>): TomariAskedItem => ({
  since: NOW - MIN, askedAt: NOW - 60 * MIN, handoff: null, recordIds: [], recordStates: [], relays: [], unpressedCards: 0, consultationTitle: null,
  consultationFound: true, messageId: null, groupId: null, cardName: null, cleared: false, ...over,
})
const asking = (sessionId: string, kind: TomariLiveStatus['kind'], line = '') => new Map<string, TomariLiveStatus>([[sessionId, { state: 'needs-you', kind, line }]])
const rowsOf = (items: TomariAskedItem[], live = new Map<string, TomariLiveStatus>(), titles: Record<string, string | null> | undefined = {}, now = NOW) =>
  tomariAskedRows(items, { now, live: id => live.get(id), titles, home: 'tomari-home' })

test('rows follow T1\'s order — the longest waiting あなたの番です first —, three show and the rest fold; 済みました leaves after a day', () => {
  const items = [
    item({ id: 'w', state: 'working', handoff: { sessionId: 's-w', status: 'working', lastMoveAt: NOW } }),
    item({ id: 'y-new', state: 'yourTurn', since: NOW - 10 * MIN, unpressedCards: 1 }),
    item({ id: 'y-old', state: 'yourTurn', since: NOW - 125 * MIN, unpressedCards: 1 }),
    item({ id: 's', state: 'stopped', handoff: { sessionId: 's-s', status: 'interrupted', lastMoveAt: null } }),
    item({ id: 'd-old', state: 'done', since: NOW - TOMARI_DONE_SHOWN_MS - 1 }),
    item({ id: 'd-new', state: 'done', since: NOW - MIN }),
  ]
  const { shown, more, over } = rowsOf(items)
  assert.equal(shown.length, TOMARI_ASKED_SHOWN)
  assert.deepEqual(shown.map(r => r.id), ['s', 'y-old', 'y-new'])
  assert.deepEqual(more.map(r => r.id), ['w'], 'folded, what is over not among it')
  assert.deepEqual(over.map(r => r.id), ['d-new'], 'over: apart, and 済みました of more than a day ago gone')
  assert.equal(shown[1].waited, '2時間待ち')
  assert.equal(shown[0].detail, 'パソコンが閉じていたため')
  assert.equal(tomariNextYourTurnSession([
    item({ id: 'a', state: 'yourTurn', since: NOW - 5 * MIN, handoff: { sessionId: 's-a', status: 'needsYou', lastMoveAt: null } }),
    item({ id: 'b', state: 'yourTurn', since: NOW - 50 * MIN, handoff: { sessionId: 's-b', status: 'needsYou', lastMoveAt: null } }),
  ], null), 's-b', '⌘K opens the one waiting longest')
  // A card in とまり's own conversation opens there (nothing to take the member to otherwise).
  assert.deepEqual(shown[1].open, { kind: 'consultation', sessionId: 'tomari-home', messageId: null })
  assert.equal(tomariNextYourTurnSession([item({ id: 'c', state: 'yourTurn', since: NOW - 5 * MIN, unpressedCards: 1 })], 'tomari-home'), 'tomari-home')
})

test('⑤ 「動きがありません」 is a note on 進めています from 30 minutes, never another state', () => {
  const working = (lastMoveAt: number) => item({ id: 'w', state: 'working', handoff: { sessionId: 's-w', status: 'working', lastMoveAt } })
  assert.equal(rowsOf([working(NOW - TOMARI_STILL_AFTER_MS + 1)]).shown[0].still, null)
  const still = rowsOf([working(NOW - TOMARI_STILL_AFTER_MS)]).shown[0]
  assert.equal(still.still, '30分 動きがありません')
  assert.equal(still.state, 'working')
  assert.equal(still.stateWords, '進めています')
  // Only 進めています: a stopped one with an old move gets no note.
  assert.equal(rowsOf([item({ id: 's', state: 'stopped', handoff: { sessionId: 's', status: 'failed', lastMoveAt: NOW - 90 * MIN } })]).shown[0].still, null)
})

test('① ［答える］ only while the consultation waits for the member\'s check; a question card is quoted and opened; a permission is neither', () => {
  const y = item({ id: 'y', state: 'yourTurn', handoff: { sessionId: 's1', status: 'needsYou', lastMoveAt: null }, consultationTitle: '提案書のたたき台' })
  const question = rowsOf([y], asking('s1', 'question', 'どの事例を使いますか？')).shown[0]
  assert.equal(question.question, 'どの事例を使いますか？')
  assert.equal(question.answerable, false, 'a card in the middle of a turn: words would wait behind it, so it is answered there')
  const review = rowsOf([y], asking('s1', 'review', '確認をお願いします：骨子')).shown[0]
  assert.equal(review.question, '確認をお願いします：骨子')
  assert.equal(review.answerable, true)
  assert.equal(rowsOf([y], asking('s1', 'approve', '許可')).shown[0].answerable, false)
  assert.equal(rowsOf([y], asking('s1', 'approve', '許可を待っています：消す')).shown[0].question, null, 'a permission is pressed in the consultation')
  assert.equal(rowsOf([y]).shown[0].question, null, 'no live status: nothing to quote')
  assert.equal(tomariAnswerOffered({ ...y, state: 'working' }, { state: 'needs-you', kind: 'question', line: 'x' }), false)
  const long = 'あ'.repeat(200)
  assert.equal([...rowsOf([y], asking('s1', 'question', long)).shown[0].question!].length, 61, 'a long question is quoted short')
})

test('a row and 「昨日から」 never name a record the member cannot read now; 「昨日から」 does not count it either', () => {
  const closedAt = NOW - 5 * 60 * MIN
  const readable = item({ id: 'a', state: 'result', since: NOW - MIN, recordIds: ['task-aaaaaa'], recordStates: ['othersTurn'] })
  const unreadable = item({ id: 'b', state: 'result', since: NOW - MIN, recordIds: ['task-bbbbbb'], recordStates: ['othersTurn'] })
  const gone = item({ id: 'c', state: 'yourTurn', since: NOW - MIN, recordIds: ['task-cccccc'], recordStates: ['unreadable'] })
  const titles = { 'task-aaaaaa': '見積もりの件', 'task-bbbbbb': null, 'task-cccccc': '前に読めた件名' }
  const lines = tomariSinceLines([readable, unreadable, gone], closedAt, titles)
  assert.deepEqual(lines, [{ kind: 'result', count: 1, names: ['見積もりの件'] }])
  assert.ok(!JSON.stringify(lines).includes('前に読めた件名'))
  // Not read yet: neither counted nor named.
  assert.deepEqual(tomariSinceLines([readable], closedAt, undefined), [])
  // Before the app was closed: not 「昨日から」.
  assert.deepEqual(tomariSinceLines([{ ...readable, since: closedAt - 1 }], closedAt, titles), [])
  // A row: the readable title, never the unreadable one.
  const rows = rowsOf([readable, unreadable], new Map(), titles)
  assert.deepEqual([...rows.shown].sort((x, y) => x.id.localeCompare(y.id)).map(r => r.name), ['見積もりの件', 'とまりの会話で頼んだこと'])
  // Shown three hours after closing, or on another day; not before.
  assert.equal(tomariSinceShown(NOW - TOMARI_SINCE_GAP_MS, NOW), true)
  assert.equal(tomariSinceShown(null, NOW), false)
  assert.equal(tomariSinceShown(NOW + MIN, NOW), false, 'a clock turned back shows nothing')
})

test('⑥ only a consultation とまり really started is one: a waiting handoff\'s placeholder id is not', () => {
  const items = tomariAskedItems({
    requests: [
      { id: 'r1', askedAt: 1, messageId: null, handoff: { sessionId: 'started', status: 'working', resultSeen: false, startedAt: 1, lastMoveAt: 1 }, recordIds: [], recordStates: [], unpressedCards: 0, state: 'working', since: 1 },
      { id: 'r2', askedAt: 1, messageId: null, handoff: { sessionId: 'placeholder', status: 'queued', resultSeen: false, startedAt: 1, lastMoveAt: null }, recordIds: [], recordStates: [], unpressedCards: 0, state: 'waiting', since: 1 },
    ],
    relays: [],
  }, id => (id === 'started' ? '会議の準備' : null))
  assert.deepEqual(items.map(i => i.handoff?.sessionId), ['started', null])
  assert.equal(items[0].consultationTitle, '会議の準備')
})

// ---- main: the view, ①'s answer, the settle card, the closing time ----

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })
const TOMARI = 'tomari-aaaa'
const MAIN_WINDOW = 1
interface SenderEvent { sender: { id: number } }

function world() {
  const root = makeTempDir('acb-tomari-asked-')
  roots.push(root)
  let shown = true
  let clock = NOW
  let user = 'user_a'
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => user, session: () => `cookie-${user}`, log: { warn: () => {} }, now: () => clock })
  const offers: RelayOffer[] = []
  let n = 0
  const mouth = createRelayMouth({
    targets: { consultations: () => [{ id: 's-prop', title: '提案書のたたき台' }, { id: 's-other', title: 'ほか' }], automatic: () => false, hasMessage: () => false },
    port: { offer: o => { offers.push(o); return true }, withdraw: () => {} },
    newId: () => `r${++n}`, log: { warn: () => {} },
  })
  const conversationIdOf = (c: string) => (c === 'co1' ? TOMARI : null)
  const relay = createTomariRelay({ mouth, store, shown: async () => shown, tomariConversation: conversationIdOf, now: () => clock })
  const asked = createTomariAsked({ store, shown: async () => shown, conversationIdOf, consultationTitle: (_c, id) => (id === 's-prop' ? '提案書のたたき台' : null), now: () => clock })
  const marks = createOwnWordsMarks({ now: () => 1_000 })
  const handlers = new Map<string, (event: SenderEvent, ...args: unknown[]) => unknown>()
  registerTomariAskedIpc({ handle: (ch: string, fn: (event: SenderEvent, ...args: unknown[]) => unknown) => { handlers.set(ch, fn) }, on: () => {} } as never, {
    asked, relay, redeem: (ids, target) => marks.redeem(ids, target), isMainWindow: id => id === MAIN_WINDOW,
  })
  const call = (ch: string, event: SenderEvent, ...args: unknown[]) => Promise.resolve(handlers.get(ch)!(event, ...args))
  const main: SenderEvent = { sender: { id: MAIN_WINDOW } }
  const handle = () => store.forSignedIn('co1')!
  /** A request handed to `s-prop`, now the member's turn there. */
  const yourTurn = (id = 'q1', status: 'needsYou' | 'working' = 'needsYou') => assert.equal(handle().putRequest({
    id, askedAt: NOW - 60 * MIN, messageId: null, records: [], unpressedCards: 0,
    handoff: { sessionId: 's-prop', status, resultSeen: false, startedAt: NOW - 60 * MIN, lastMoveAt: NOW - 5 * MIN },
  }), true)
  /** The member's real press, a mark for `text` in とまり's conversation, then ［伝える］ with `words`. */
  const answer = async (requestId: string, words: string, opts: { text?: string; conversation?: string; event?: SenderEvent } = {}) => {
    const event = opts.event ?? main
    marks.noteInput(event.sender.id, { type: 'mouseDown' })
    const mark = marks.issue(event.sender.id, { companyId: 'co1', conversationId: opts.conversation ?? TOMARI, text: opts.text ?? words }) ?? 'none'
    return call('tomari:answer', event, 'co1', requestId, words, mark) as Promise<{ ok: boolean; reason?: string }>
  }
  return { store, asked, offers, call, main, handle, yourTurn, answer, marks, gate: (on: boolean) => { shown = on }, signInAs: (u: string) => { user = u }, tick: (ms: number) => { clock += ms } }
}

test('① sends exactly the member\'s words to the handed consultation, as its next turn, and nothing without that press', async () => {
  const w = world()
  w.yourTurn()
  assert.deepEqual(await w.answer('q1', '去年のサンプル商事の事例で'), { ok: true, waiting: true })
  assert.equal(w.offers.length, 1)
  assert.equal(w.offers[0].sessionId, 's-prop', 'the file\'s consultation, never one the window names')
  assert.ok(w.offers[0].text.endsWith('去年のサンプル商事の事例で'))
  assert.equal(w.offers[0].mark.from, 'tomari')
  const line = w.handle().read()!.messages.at(-1)!
  assert.equal(line.content, TOMARI_ANSWERED_LINE)
  assert.equal(line.appLine, true, 'the app\'s line, never the member\'s words: it starts no turn of とまり')
  // The screen's autosave of the copy it held before the line came does not drop it (T7's rule for the app's lines).
  assert.equal(w.handle().saveConversation({ messages: [], draft: '', agentSession: null }), true)
  assert.ok(w.handle().read()!.messages.some(m => m.content === TOMARI_ANSWERED_LINE))
  // A second press while the first words wait for that consultation's turn: not doubled.
  assert.deepEqual(await w.answer('q1', 'もう一度'), { ok: false, reason: 'not-your-turn' })
  assert.equal(w.offers.length, 1)

  // A mark for other words: nothing goes (the press approves exactly what it was made for).
  w.yourTurn('q2')
  assert.deepEqual(await w.answer('q2', '別の答え', { text: '押したときの言葉' }), { ok: false, reason: 'not-pressed' })
  // A mark made in another conversation, or from another window: nothing.
  assert.equal((await w.answer('q2', '答え', { conversation: 's-other' })).ok, false)
  assert.equal((await w.answer('q2', '答え', { event: { sender: { id: 9 } } })).ok, false)
  // Not the member's turn there (its AI works): nothing, and the press's mark is used up.
  w.yourTurn('q3', 'working')
  assert.deepEqual(await w.answer('q3', '答え'), { ok: false, reason: 'not-your-turn' })
  // The member's turn only for a card in とまり's own conversation, the consultation finished: not answered from the row.
  assert.equal(w.handle().putRequest({
    id: 'q4', askedAt: NOW, messageId: null, records: [], unpressedCards: 1,
    handoff: { sessionId: 's-prop', status: 'finished', resultSeen: false, startedAt: NOW, lastMoveAt: NOW },
  }), true)
  assert.equal(w.handle().read()!.state.requests.find(r => r.id === 'q4')!.state, 'yourTurn')
  assert.deepEqual(await w.answer('q4', '答え'), { ok: false, reason: 'not-your-turn' })
  // The gate off: nothing.
  w.gate(false)
  assert.deepEqual(await w.answer('q2', '答え'), { ok: false, reason: 'not-shown' })
  assert.equal(w.offers.length, 1)
})

test('a refused ［伝える］ still uses its mark up: it never counts as the member\'s words later', async () => {
  const w = world()
  w.yourTurn('q3', 'working')
  w.marks.noteInput(MAIN_WINDOW, { type: 'mouseDown' })
  const mark = w.marks.issue(MAIN_WINDOW, { companyId: 'co1', conversationId: TOMARI, text: '答え' })!
  assert.equal(((await w.call('tomari:answer', w.main, 'co1', 'q3', '答え', mark)) as { ok: boolean }).ok, false)
  assert.equal(w.marks.redeem([mark], { companyId: 'co1', conversationId: TOMARI, text: '答え' }), null)
})

test('a settle card is one 「頼んだこと」 with a card to press; the member\'s answer settles the count, another id makes nothing', async () => {
  const w = world()
  const card = { id: 'card1', companyId: 'co1', conversationId: TOMARI, items: [{ recordId: 'task-aaaaaa', action: 'complete', label: '完了にする', version: 3 }], at: new Date(NOW).toISOString() }
  const messages: TomariMessage[] = [
    { id: 'm1', role: 'user', content: '3件とも終わりにして', timestamp: new Date(NOW).toISOString() },
    { id: 'm2', role: 'assistant', content: 'カードから片づけられます', timestamp: new Date(NOW).toISOString(), settleProposals: [card] },
  ]
  // Answered while とまり is not shown: nothing.
  w.gate(false)
  assert.equal(await w.call('tomari:cardAnswered', w.main, 'co1', 'card1'), false)
  w.gate(true)
  w.asked.conversationSaved(w.handle(), messages)
  w.asked.conversationSaved(w.handle(), messages)
  const view = (await w.call('tomari:asked', w.main, 'co1')) as { items: TomariAskedItem[] }
  assert.deepEqual(view.items.map(i => [i.id, i.state, i.unpressedCards]), [['card-card1', 'yourTurn', 1]], 'once, however often it is saved')
  assert.equal(await w.call('tomari:cardAnswered', w.main, 'co1', 'other'), false)
  assert.equal(await w.call('tomari:cardAnswered', { sender: { id: 9 } }, 'co1', 'card1'), false, 'main window only')
  assert.equal(await w.call('tomari:cardAnswered', w.main, 'co1', 'card1'), true)
  const after = (await w.call('tomari:asked', w.main, 'co1')) as { items: TomariAskedItem[] }
  assert.deepEqual(after.items.map(i => [i.id, i.state, i.unpressedCards]), [['card-card1', 'done', 0]])
  // Saved again with the card: an answered card is never asked again.
  w.asked.conversationSaved(w.handle(), messages)
  assert.equal(w.handle().read()!.state.requests[0].unpressedCards, 0)
  // A card pressed before the save that brings it: saved with nothing left to press.
  assert.equal(await w.call('tomari:cardAnswered', w.main, 'co1', 'card2'), false)
  w.asked.conversationSaved(w.handle(), [{ ...messages[1], id: 'm3', settleProposals: [{ ...card, id: 'card2' }] }])
  assert.equal(w.handle().read()!.state.requests.find(r => r.id === 'card-card2')!.unpressedCards, 0)
})

test('main hands nothing where the gate does not show とまり, ids only otherwise, and closing notes the time for 「昨日から」', async () => {
  const w = world()
  w.yourTurn()
  w.gate(false)
  assert.equal(await w.call('tomari:asked', w.main, 'co1'), null)
  w.asked.closing()
  assert.equal(w.handle().read()!.state.lastClosedAt, null, 'a company not shown in this run notes nothing')
  w.gate(true)
  assert.equal(await w.call('tomari:asked', { sender: { id: 9 } }, 'co1'), null, 'main window only')
  const view = (await w.call('tomari:asked', w.main, 'co1')) as { conversationId: string; items: TomariAskedItem[] }
  assert.equal(view.conversationId, TOMARI)
  assert.deepEqual(Object.keys(view.items[0]).sort(), ['askedAt', 'cardName', 'cleared', 'consultationFound', 'consultationTitle', 'groupId', 'handoff', 'id', 'messageId', 'recordIds', 'recordStates', 'relays', 'since', 'state', 'unpressedCards'])
  w.tick(MIN)
  // Another account signed in since: its file is not stamped with what the first one was shown.
  w.signInAs('user_b')
  w.asked.closing()
  assert.equal(w.handle().read()!.state.lastClosedAt, null)
  w.signInAs('user_a')
  w.asked.closing()
  assert.equal(w.handle().read()!.state.lastClosedAt, NOW + MIN)
})

// ---- a handed consultation open in a tab とまり did not start (the second structure check, finding 1) ----

function handedWorld() {
  const root = makeTempDir('acb-tomari-observe-')
  roots.push(root)
  let clock = NOW
  const make = () => {
    const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => 'user_a', session: () => 'cookie', log: { warn: () => {} }, now: () => clock })
    const owners: HiddenStartOwner[] = []
    const handoffs = createTomariHandoffs({ store, starts: { start: o => { owners.push(o); return `s${owners.length}` }, cancel: () => {}, forget: () => {} }, now: () => clock, newId: () => 'placeholder', log: { warn: () => {} } })
    const handlers = new Map<string, (event: SenderEvent, ...args: unknown[]) => unknown>()
    registerTomariHandoffIpc({ handle: (ch: string, fn: (event: SenderEvent, ...args: unknown[]) => unknown) => { handlers.set(ch, fn) }, on: () => {} } as never, {
      handoffs, store, shown: async () => true, fromMainWindow: (event: SenderEvent) => event.sender.id === MAIN_WINDOW,
    })
    const observe = (sessionId: string, status: { state: string; kind?: string }, event: SenderEvent = { sender: { id: MAIN_WINDOW } }) =>
      Promise.resolve(handlers.get('tomari:observeHandoff')!(event, 'co1', sessionId, status)) as Promise<boolean>
    const state = () => store.read('co1')!.state.requests.find(r => r.id === 'req-1')!.state
    return { store, handoffs, owners, observe, state, handle: () => store.forSignedIn('co1')! }
  }
  return { make, tick: (ms: number) => { clock += ms } }
}

test('a result opened from the list (not the tab とまり started) is seen: 「結果が届いています」 clears', async () => {
  const w = handedWorld()
  const run = w.make()
  run.handoffs.handOff(run.handle(), { requestId: 'req-1', title: '会議の準備', message: '議題を作って', folder: null })
  run.owners[0].claim('conv-1')
  run.owners[0].status({ state: 'working' })
  run.owners[0].status({ state: 'unseen' })
  // The tab とまり started closes with the result not seen: nobody follows it any more.
  run.owners[0].closed()
  assert.equal(run.state(), 'result')
  // Another window or a frame: nothing. The member opens it from the list: today's rule says idle — seen.
  assert.equal(await run.observe('conv-1', { state: 'idle' }, { sender: { id: 9 } }), false)
  assert.equal(await run.observe('conv-1', { state: 'idle' }), true)
  assert.equal(run.state(), 'done')
})

test('after the app opened again, opening the consultation and answering clears 「あなたの番です」, then its result is seen', async () => {
  const w = handedWorld()
  const first = w.make()
  first.handoffs.handOff(first.handle(), { requestId: 'req-1', title: '会議の準備', message: '議題を作って', folder: null })
  first.owners[0].claim('conv-1')
  first.owners[0].status({ state: 'working' })
  first.owners[0].status({ state: 'needs-you', kind: 'review' })
  assert.equal(first.state(), 'yourTurn')
  // The app closes and opens again (a new run: nothing followed).
  w.tick(60_000)
  const again = w.make()
  assert.equal(again.state(), 'yourTurn')
  // Opened: still asking for the check — no change; the member answers: its AI works, then the result is looked at.
  assert.equal(await again.observe('conv-1', { state: 'needs-you', kind: 'review' }), false)
  assert.equal(await again.observe('conv-1', { state: 'working' }), true)
  assert.equal(again.state(), 'working')
  assert.equal(await again.observe('conv-1', { state: 'idle' }), true)
  assert.equal(again.state(), 'done')
  // A consultation とまり did not start is not one: nothing written.
  assert.equal(await again.observe('conv-other', { state: 'idle' }), false)
})

test('the pinned row\'s line: what waits by state and count in T1\'s order and words, short; none when nothing waits', () => {
  assert.equal(tomariAskedSummary([], NOW), null)
  assert.equal(tomariAskedSummary([item({ id: 'd', state: 'done', since: NOW - MIN })], NOW), null, '済みました is not waiting')
  const items = [
    item({ id: 'w1', state: 'working' }), item({ id: 'w2', state: 'working' }),
    item({ id: 'y', state: 'yourTurn' }),
  ]
  assert.equal(tomariAskedSummary(items, NOW), 'あなたの番 1件・進めています 2件')
  // More kinds than fit: the most pressing two, the rest counted (never a phrase cut in the middle).
  assert.equal(tomariAskedSummary([...items, item({ id: 's', state: 'stopped' }), item({ id: 'r', state: 'result' })], NOW), '止まりました 1件・あなたの番 1件・ほか 3件')
})

// ---- names, ［開く］ and putting 済みました away (owner report on 0.5.0, 2026-12-01) ----

test('every row is named by what it is, never the heading\'s 「頼んだこと」', () => {
  const rows = rowsOf([
    item({ id: 'card-a', state: 'done', messageId: 'm2', cardName: 'まとめて片づける案' }),
    item({ id: 'h', state: 'waiting', handoff: { sessionId: null, status: 'queued', lastMoveAt: null } }),
    item({ id: 'x', state: 'done' }),
    item({ id: 'named', state: 'working', handoff: { sessionId: 's-1', status: 'working', lastMoveAt: NOW }, consultationTitle: '会議の準備', cardName: 'まとめて片づける案' }),
  ])
  const names = Object.fromEntries([...rows.shown, ...rows.more, ...rows.over].map(r => [r.id, r.name]))
  assert.deepEqual(names, { 'card-a': 'まとめて片づける案', h: 'とまりが渡した相談', x: 'とまりの会話で頼んだこと', named: '会議の準備' })
  // 「昨日から」 names a card by its kind too.
  assert.deepEqual(tomariSinceLines([item({ id: 'card-b', state: 'yourTurn', since: NOW, cardName: '頼む案' })], NOW - MIN, {}).map(l => l.names), [['頼む案']])
})

test('［開く］: a card opens とまり\'s conversation at its message; a handed consultation gone from this PC opens nothing and says so', () => {
  const [card] = rowsOf([item({ id: 'card-a', state: 'yourTurn', unpressedCards: 1, messageId: 'm2', cardName: '頼む案' })]).shown
  assert.deepEqual(card.open, { kind: 'consultation', sessionId: 'tomari-home', messageId: 'm2' })
  const handed = { sessionId: 's-gone', status: 'needsYou' as const, lastMoveAt: null }
  const [gone] = rowsOf([item({ id: 'g', state: 'yourTurn', handoff: handed, consultationFound: false })]).shown
  assert.deepEqual(gone.open, { kind: 'gone' })
  // ⌘K never takes the member to a consultation that is not there.
  assert.equal(tomariNextYourTurnSession([item({ id: 'g', state: 'yourTurn', handoff: handed, consultationFound: false })], 'tomari-home'), null)
  // Main: a handed consultation missing from this PC's history is not found; a read that failed is not called gone.
  const entry = (id: string, sessionId: string) => ({ id, askedAt: 1, messageId: null, handoff: { sessionId, status: 'finished' as const, resultSeen: true, startedAt: 1, lastMoveAt: 1 }, recordIds: [], recordStates: [], unpressedCards: 0, state: 'done' as const, since: 1 })
  const items = tomariAskedItems({ requests: [entry('a', 'there'), entry('b', 'deleted'), entry('c', 'throws')], relays: [] }, id => {
    if (id === 'throws') throw new Error('history unreadable')
    return id === 'there' ? '' : null
  })
  assert.deepEqual(items.map(i => i.consultationFound), [true, false, true])
})

test('済みました leaves after a day or once put away; a put keeps it away; it shows again when the request moves', async () => {
  const w = world()
  const finished = () => assert.equal(w.handle().putRequest({
    id: 'q1', askedAt: NOW - 60 * MIN, messageId: null, records: [], unpressedCards: 0,
    handoff: { sessionId: 's-prop', status: 'finished', resultSeen: true, startedAt: NOW - 60 * MIN, lastMoveAt: NOW },
  }), true)
  const rowsNow = async (at = NOW) => {
    const view = (await w.call('tomari:asked', w.main, 'co1')) as { items: TomariAskedItem[] }
    const { shown, over } = rowsOf(view.items, undefined, {}, at)
    return [...shown, ...over].map(r => [r.id, r.state])
  }
  // Put away only while 済みました, from the main window, where とまり is shown.
  w.yourTurn('q1')
  assert.equal(await w.call('tomari:clearAsked', w.main, 'co1', 'q1'), false, 'not 済みました')
  finished()
  assert.deepEqual(await rowsNow(), [['q1', 'done']])
  // Never forever: a 済みました nobody put away leaves after its day.
  assert.deepEqual(await rowsNow(NOW + TOMARI_DONE_SHOWN_MS), [])
  assert.equal(await w.call('tomari:clearAsked', { sender: { id: 9 } }, 'co1', 'q1'), false, 'main window only')
  w.gate(false)
  assert.equal(await w.call('tomari:clearAsked', w.main, 'co1', 'q1'), false, 'とまり not shown')
  w.gate(true)
  w.tick(MIN)
  assert.equal(await w.call('tomari:clearAsked', w.main, 'co1', 'q1'), true)
  assert.deepEqual(await rowsNow(), [], 'put away before its day is over')
  // Its owner puts the same facts again (a status seen again): still away.
  finished()
  assert.deepEqual(await rowsNow(), [])
  // The request moves again (its consultation asks something), then is done again: it shows again.
  w.tick(MIN)
  w.yourTurn('q1')
  assert.deepEqual(await rowsNow(), [['q1', 'yourTurn']])
  w.tick(MIN)
  finished()
  assert.deepEqual(await rowsNow(), [['q1', 'done']], 'a new 済みました is told again')
})

test('a stopped request the member went on with leaves 「止まりました」; one they are done with goes by ［片づける］ until it moves again', async () => {
  const w = handedWorld()
  const first = w.make()
  first.handoffs.handOff(first.handle(), { requestId: 'req-1', title: '会議の準備', message: '議題を作って', folder: null })
  first.owners[0].claim('conv-1')
  first.owners[0].status({ state: 'working' })
  // The app closes while it works, and opens again: stopped; merely opening the consultation leaves it so.
  first.owners[0].closed()
  w.tick(MIN)
  const again = w.make()
  const listed = () => {
    const items = tomariAskedItems(again.store.read('co1')!.state, () => '会議の準備')
    const r = rowsOf(items, undefined, {}, NOW + 10 * MIN)
    return { rows: r.shown.map(x => [x.state, x.clearable]), over: r.over.length, summary: tomariAskedSummary(items, NOW + 10 * MIN) }
  }
  assert.deepEqual(listed().rows, [['stopped', true]])
  assert.equal(await again.observe('conv-1', { state: 'idle' }), false)
  // Put away: it leaves the list and the pinned row's line.
  assert.equal(again.handle().putAway('req-1'), true)
  assert.deepEqual(listed(), { rows: [], over: 0, summary: null })
  // The member goes on in it: it shows again as it moves (never put away while under way), then is over.
  w.tick(MIN)
  assert.equal(await again.observe('conv-1', { state: 'working' }), true)
  assert.deepEqual(listed().rows, [['working', false]])
  assert.equal(again.handle().putAway('req-1'), false)
  assert.equal(await again.observe('conv-1', { state: 'idle' }), true)
  assert.deepEqual([listed().rows, listed().over], [[], 1])
})

test('「昨日から」 leaves out what the member put away', () => {
  const stopped = item({ id: 's', state: 'stopped', since: NOW - MIN })
  assert.equal(tomariSinceLines([stopped], NOW - 5 * MIN, {}).length, 1)
  assert.deepEqual(tomariSinceLines([{ ...stopped, cleared: true }], NOW - 5 * MIN, {}), [])
})

test('a card 「頼んだこと」 from main is named by its kind and opens at the card\'s message', async () => {
  const w = world()
  const card = { id: 'card1', companyId: 'co1', conversationId: TOMARI, items: [{ recordId: 'task-aaaaaa', action: 'complete', label: '完了にする', version: 3 }], at: new Date(NOW).toISOString() }
  const messages: TomariMessage[] = [
    { id: 'm1', role: 'user', content: '3件とも終わりにして', timestamp: new Date(NOW).toISOString() },
    { id: 'm2', role: 'assistant', content: 'カードから片づけられます', timestamp: new Date(NOW).toISOString(), settleProposals: [card] },
  ]
  // As T10's save does: the conversation is stored, then its cards become 「頼んだこと」.
  assert.equal(w.handle().saveConversation({ messages, draft: '', agentSession: null }), true)
  w.asked.conversationSaved(w.handle(), messages)
  const view = (await w.call('tomari:asked', w.main, 'co1')) as { conversationId: string; items: TomariAskedItem[] }
  assert.deepEqual(view.items.map(i => [i.id, i.cardName, i.messageId]), [['card-card1', 'まとめて片づける案', 'm2']])
  const [row] = tomariAskedRows(view.items, { now: NOW, live: () => undefined, titles: {}, home: view.conversationId }).shown
  assert.equal(row.name, 'まとめて片づける案')
  assert.deepEqual(row.open, { kind: 'consultation', sessionId: TOMARI, messageId: 'm2' })
})

test('one turn\'s hand-offs show as one row: the first\'s name ほか N件, how all of them stand, the members under it', () => {
  const h = (sessionId: string, status: 'working' | 'queued' | 'finished') => ({ sessionId, status, lastMoveAt: NOW })
  const items = [
    item({ id: 'a', state: 'working', askedAt: NOW - 10 * MIN, groupId: 'g1', handoff: h('s-a', 'working'), consultationTitle: 'A社の調べもの' }),
    item({ id: 'b', state: 'done', askedAt: NOW - 9 * MIN, groupId: 'g1', handoff: h('s-b', 'finished'), consultationTitle: 'B社の調べもの' }),
    item({ id: 'c', state: 'done', askedAt: NOW - 9 * MIN, groupId: 'g1', handoff: h('s-c', 'finished'), consultationTitle: 'C社の調べもの', cleared: true }),
    item({ id: 'd', state: 'waiting', askedAt: NOW - 8 * MIN, groupId: 'g1', handoff: h('s-d', 'queued') }),
    // A group of one is an ordinary row.
    item({ id: 'e', state: 'working', askedAt: NOW - 5 * MIN, groupId: 'g2', handoff: h('s-e', 'working'), consultationTitle: 'E社' }),
  ]
  const { shown } = rowsOf(items)
  assert.deepEqual(shown.map(r => r.id), ['group-g1', 'e'])
  const group = shown[0]
  assert.equal(group.state, 'working', 'the most pressing of its listed members')
  assert.equal(group.name, 'A社の調べものほか3件')
  assert.equal(group.detail, '1件進めています・1件待っています・2件済み', 'all of them, put away or not')
  assert.deepEqual(group.group?.members.map(m => m.id), ['a', 'd', 'b'], 'the listed members, in T1\'s order')
})

test('［まとめを聞く］ is offered for a group over with its line in, once; it needs the member\'s press for the app\'s words; the message makes a read-only turn', async () => {
  const w = world()
  const settled = (status: 'finished' | 'interrupted') => ({ sessionId: `s-${status}`, status, resultSeen: true, startedAt: NOW, lastMoveAt: NOW })
  for (const [id, status] of [['g-a', 'finished'], ['g-b', 'interrupted']] as const) {
    assert.equal(w.handle().putRequest({ id, askedAt: NOW, messageId: 'msg-g', handoff: settled(status), records: [], unpressedCards: 0 }), true)
  }
  const press = async (groupId: string, text: string, event = w.main) => {
    w.marks.noteInput(event.sender.id, { type: 'mouseDown' })
    const mark = w.marks.issue(event.sender.id, { companyId: 'co1', conversationId: TOMARI, text }) ?? 'none'
    return w.call('tomari:askSummary', event, 'co1', groupId, mark) as Promise<{ ok: boolean; reason?: string; messageId?: string; text?: string }>
  }
  // Its 「全部終わった」 line is not in yet: not offered.
  assert.deepEqual(((await w.call('tomari:asked', w.main, 'co1')) as { summaries: Record<string, number> }).summaries, {})
  assert.equal((await press('msg-g', tomariSummaryText(2, 'msg-g'))).reason, 'not-offered')
  assert.equal(w.handle().appendMessage({ id: 'tl-msg-g-done', role: 'assistant', content: '頼んだ2件のうち1件が終わりました。', timestamp: new Date(NOW).toISOString(), appLine: true }), true)
  assert.deepEqual(((await w.call('tomari:asked', w.main, 'co1')) as { summaries: Record<string, number> }).summaries, { 'msg-g': 2 })
  // A mark for other words, or from another window: nothing.
  assert.equal((await press('msg-g', '全部やり直して')).reason, 'not-pressed')
  assert.equal((await press('msg-g', tomariSummaryText(2, 'msg-g'), { sender: { id: 9 } })).ok, false)
  // The press: the app's words and the id that makes とまり's turn read only.
  const asked = await press('msg-g', tomariSummaryText(2, 'msg-g'))
  assert.deepEqual(asked, { ok: true, messageId: 'ts-msg-g', text: tomariSummaryText(2, 'msg-g') })
  assert.equal(tomariSummaryGroupOf(asked.messageId), 'msg-g')
  // Once: its message in the conversation ends the offer (after a restart too). Pressed again before it went (とまり was
  // busy and the send was refused), it is offered again — the chat refuses a second message of that id.
  assert.equal((await press('msg-g', tomariSummaryText(2, 'msg-g'))).ok, true)
  assert.equal(w.handle().appendMessage({ id: 'ts-msg-g', role: 'user', content: tomariSummaryText(2, 'msg-g'), timestamp: new Date(NOW).toISOString(), appSent: true }), true)
  assert.deepEqual(((await w.call('tomari:asked', w.main, 'co1')) as { summaries: Record<string, number> }).summaries, {})
  // The gate off: nothing.
  w.gate(false)
  assert.equal((await press('msg-g', tomariSummaryText(2, 'msg-g'))).reason, 'not-shown')
})
