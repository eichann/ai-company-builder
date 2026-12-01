/**
 * 「頼む案」 and the nudge the member copies (とまり design N8, D7, D8, piece T8; client/shared/ask-proposals.ts,
 * nudge-texts.ts). Guards (each test fails when its guard is removed):
 * - the AI's tool creates nothing: it reads with the turn's token and draws the card; a card it cannot show, a place it
 *   did not decide, a folder that is no department path and a record the member cannot read give no card;
 * - the press is the member's: the record it came from is read again and a changed version creates nothing; an open
 *   やること of the same title (pressed before, the card shown again) creates nothing again; only then `tasks:create`;
 * - とまり's turn and a consultation とまり handed work to refuse a records_create naming another person and get the card
 *   instead — decided in とまり's one wrapping place; an ordinary consultation the member is in gets the card too (U4,
 *   D7) while its create still goes to the server, which decides (`AI_ASKS_BY_CARD`); a run (「AI の番」, a job, a step)
 *   and a turn that cannot show a card get no card tool;
 * - "handed" is read from とまり's file of the member signed in now, in any of their companies; an unreadable answer
 *   narrows; the nudge card writes nothing and survives the history like every card.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { RecordTurnAccess } from '../electron/records/api'
import { askProposalProvider } from '../electron/records/ask-proposal-tool'
import { nudgeTextProvider } from '../electron/features/tomari/nudge-tool'
import { tomariTurnNarrowing } from '../electron/features/tomari/turn'
import { createTomariStore } from '../electron/features/tomari/store'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { turnToolsOf } from '../electron/features/chat/narrowed-turn'
import { ASK_PROPOSAL_PART_TYPE, readAskProposalCard, type AskProposalCardRef } from '../shared/ask-proposals'
import { showPlaceOf } from '../shared/show-to-person'
import { NUDGE_TEXT_PART_TYPE, type NudgeTextCardRef } from '../shared/nudge-texts'
import { appCardPartsOf, storedAppCardsOf } from '../shared/app-card-kinds'
import type { AppCardPart } from '../shared/app-card'
import { CONSULTATION_TOOLS } from '../shared/turn-tools'
import { TOMARI_HANDED_TOOLS } from '../shared/tomari-tools'
import { pressAskProposal, type AskProposalPort } from '../src/features/chat/api/askProposal'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })
const TYPES = coreTypeDefinitions()
const BASIS = 'task-0123456789abcdef'
const BUNDLE = 'project-0123456789abcdef'

function fakeAccess(records: Record<string, { version: number } | 'missing'> = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const access: RecordTurnAccess = {
    scope: 'act', memberTurn: true,
    async call(method, p, body) {
      calls.push({ method, path: p, body })
      if (p === '/types') return { types: TYPES.map(definition => ({ definition })) }
      if (p === '/plugins') return { plugins: [] }
      const m = /^\/item\/(.+)$/.exec(p)
      if (m && method === 'GET') {
        const r = records[decodeURIComponent(m[1])]
        if (!r || r === 'missing') throw new Error('not found')
        return { record: { id: decodeURIComponent(m[1]), type: 'task', version: r.version } }
      }
      return { record: { id: 'task-made000001', type: 'task' } }
    },
    async close() {},
  }
  return { access, calls }
}

async function askTool(records: Record<string, { version: number } | 'missing'> = {}, withCard = true) {
  const { access, calls } = fakeAccess(records)
  const cards: AskProposalCardRef[] = []
  const provider = askProposalProvider('co', {
    conversationId: 'conv-1', newId: () => 'card-1', now: () => new Date('2026-11-30T10:00:00.000Z'),
    ...(withCard ? { onAppCard: (p: AppCardPart) => { if (p.type === ASK_PROPOSAL_PART_TYPE) cards.push(p.data as AskProposalCardRef) } } : {}),
  })
  const tools = (await provider(access))!
  const run = async (input: unknown) => JSON.parse(await tools.execute('records_propose_ask', input)) as { proposed?: boolean; code?: string }
  return { run, cards, calls }
}

// ─── The AI's tool ───────────────────────────────────────────────────────────────────────────

test('the AI only proposes: a card with the version it read, and nothing written', async () => {
  const t = await askTool({ [BASIS]: { version: 7 } })
  const answer = await t.run({ title: '見積もりの確認', assignee: 'user_ito', due: '2026-12-04', folder: '営業部', basisId: BASIS })
  assert.equal(answer.proposed, true)
  assert.deepEqual(t.cards.map(c => [c.title, c.assignee, c.due, c.place, c.basis]), [['見積もりの確認', 'user_ito', '2026-12-04', { folder: '営業部' }, { recordId: BASIS, version: 7 }]])
  assert.deepEqual(t.calls.filter(c => c.method !== 'GET'), [], 'only reads reached the server')
})

test('no card without a decided place, with a folder that is no department path, a record not readable, or no card to show', async () => {
  const t = await askTool({ [BUNDLE]: 'missing' })
  assert.equal((await t.run({ title: 'x', assignee: 'user_ito' })).code, 'PLACE_NEEDED')
  assert.equal((await t.run({ title: 'x', assignee: 'user_ito', folder: '営業部', wholeCompany: true })).code, 'PLACE_NEEDED')
  for (const folder of ['../営業部', '/Users/x', '営業部/.personal/x', '.PERSONAL']) assert.equal((await t.run({ title: 'x', assignee: 'user_ito', folder })).code, 'BAD_FOLDER', folder)
  assert.equal((await t.run({ title: 'x', assignee: 'user_ito', bundleId: BUNDLE })).code, 'NOT_FOUND')
  assert.equal((await t.run({ title: 'x', assignee: 'user_ito', wholeCompany: true, basisId: BASIS })).code, 'NOT_FOUND')
  assert.equal((await t.run({ title: '1行目\n2行目', assignee: 'user_ito', wholeCompany: true })).code, 'BAD_TITLE')
  assert.equal(t.cards.length, 0)
  const blind = await askTool({}, false)
  assert.equal((await blind.run({ title: 'x', assignee: 'user_ito', wholeCompany: true })).code, 'NO_CARD')
})

// ─── The press ───────────────────────────────────────────────────────────────────────────────

const CARD: AskProposalCardRef = {
  id: 'card-1', companyId: 'co', conversationId: 'conv-1', title: '見積もりの確認', assignee: 'user_ito', due: '2026-12-04',
  place: { folder: '営業部' }, basis: { recordId: BASIS, version: 7 }, at: '2026-11-30T10:00:00.000Z',
}

function fakePort(opts: { version?: number; notFound?: boolean; found?: Array<{ id: string; title: string; askedOfOthers?: true }>; searchFails?: boolean; me?: string; openers?: string[]; linkable?: boolean; openFails?: boolean } = {}) {
  const created: unknown[] = []
  const read: string[] = []
  const port = {
    getConsultationTopics: async (_c: string, ids: string[]) => {
      read.push(...ids)
      return { success: true, topics: { [BASIS]: opts.notFound ? null : { own: { id: BASIS, title: 't', version: opts.version ?? 7 }, bundle: null } } }
    },
    getTaskList: async () => opts.searchFails ? { success: false, offline: true, error: 'オフライン' } : { success: true, data: { available: true, listDepartmentIds: null, me: opts.me ?? 'user_me', items: opts.found ?? [] } },
    // The card read: it would tell the server the member opened the record — never used by the press.
    getRecordCard: async () => { throw new Error('the press must not open the record') },
    createTask: async (_c: string, input: unknown) => { created.push(input); return { success: true, recordId: 'task-made000001' } },
    canMembersOpen: async (_c: string, _path: string, ids: string[]) => opts.openFails ? { success: false, offline: true, code: null, error: 'オフライン' }
      : { success: true, canOpen: ids.filter(id => (opts.openers ?? ['user_ito']).includes(id)), linkable: opts.linkable ?? true },
  } as unknown as AskProposalPort
  return { port, created, read }
}

test('the press creates the member\'s own やること through tasks:create, at the place the card shows', async () => {
  const f = fakePort()
  assert.deepEqual(await pressAskProposal(CARD, '見積もりの確認（修正）', f.port), { kind: 'done', recordId: 'task-made000001' })
  assert.deepEqual(f.created, [{ title: '見積もりの確認（修正）', assignee: 'user_ito', due: '2026-12-04', folder: '営業部' }])
  const bundle = fakePort()
  await pressAskProposal({ ...CARD, place: { bundleId: BUNDLE } }, CARD.title, bundle.port)
  assert.deepEqual(bundle.created, [{ title: CARD.title, assignee: 'user_ito', due: '2026-12-04', bundleId: BUNDLE }])
  const company = fakePort()
  await pressAskProposal({ ...CARD, place: { wholeCompany: true }, basis: null }, CARD.title, company.port)
  assert.deepEqual(company.created, [{ title: CARD.title, assignee: 'user_ito', due: '2026-12-04' }])
})

test('the press reads again first (a plain read): a changed or missing record, no answer, or the member themself creates nothing', async () => {
  const self = fakePort({ me: 'user_ito' })
  assert.equal((await pressAskProposal(CARD, CARD.title, self.port)).kind, 'self')
  assert.deepEqual(self.created, [])
  assert.deepEqual(self.read, [BASIS])
  for (const [opts, kind] of [[{ version: 8 }, 'changed'], [{ notFound: true }, 'gone'], [{ searchFails: true }, 'error']] as const) {
    const f = fakePort(opts)
    assert.equal((await pressAskProposal(CARD, CARD.title, f.port)).kind, kind)
    assert.deepEqual(f.created, [], kind)
  }
})

test('an open やること of the same title is not asked again (a second press, a card shown after a restart)', async () => {
  const f = fakePort({ found: [{ id: 'task-made000001', title: ' 見積もりの確認 ', askedOfOthers: true }] })
  assert.deepEqual(await pressAskProposal(CARD, CARD.title, f.port), { kind: 'already', recordId: 'task-made000001' })
  assert.deepEqual(f.created, [])
  // One not asked of someone else by the member (their own, one finished today) or a close title is not the same request.
  const g = fakePort({ found: [{ id: 'task-own', title: '見積もりの確認' }, { id: 'task-y', title: '見積もりの確認2', askedOfOthers: true }] })
  assert.equal((await pressAskProposal(CARD, CARD.title, g.port)).kind, 'done')
})

// 「人に見てもらう」 (U5, N19): the card carries the document; the press asks the server again and links it.
const SHOW: AskProposalCardRef = { ...CARD, basis: null, due: null, title: '「提案.md」を見る', material: '営業部/提案.md' }

test('「人に見てもらう」: the press asks again whether the person can open the document; only then the やること links it', async () => {
  const ok = fakePort()
  assert.equal((await pressAskProposal(SHOW, SHOW.title, ok.port)).kind, 'done')
  assert.deepEqual(ok.created, [{ title: SHOW.title, assignee: 'user_ito', due: null, folder: '営業部', files: ['営業部/提案.md'] }])
  for (const [opts, kind] of [[{ openers: [] }, 'cannot-open'], [{ linkable: false }, 'not-linkable'], [{ openFails: true }, 'error']] as const) {
    const f = fakePort(opts)
    assert.equal((await pressAskProposal(SHOW, SHOW.title, f.port)).kind, kind)
    assert.deepEqual(f.created, [], kind)
  }
  // A card the AI drew carries no document and asks nothing about one.
  const plain = fakePort({ openers: [] })
  assert.equal((await pressAskProposal(CARD, CARD.title, plain.port)).kind, 'done')
  assert.equal(JSON.stringify(plain.created).includes('files'), false)
})

test('「人に見てもらう」: the document is a company path, never `.personal/` or outside; where it is seen comes from its department', () => {
  assert.deepEqual(readAskProposalCard(SHOW), SHOW)
  for (const material of ['営業部/.personal/下書き.md', '/Users/me/x.md', '../x.md', 3]) {
    assert.equal(readAskProposalCard({ ...SHOW, material }), undefined, String(material))
  }
  assert.deepEqual(showPlaceOf('営業部/資料/提案.md'), { folder: '営業部' })
  assert.deepEqual(showPlaceOf('全体メモ.md'), { wholeCompany: true })
})

test('the card is read strictly and survives the history (a save and a restart)', () => {
  const part = { type: ASK_PROPOSAL_PART_TYPE, data: CARD }
  const { fields } = storedAppCardsOf([part])
  assert.deepEqual(appCardPartsOf(fields).map(p => p.data), [CARD])
  for (const bad of [{ title: '1\n2' }, { place: { folder: '営業部', wholeCompany: true } }, { place: { folder: '../x' } }, { assignee: 'a b' }, { basis: { recordId: BASIS } }, { due: 'tomorrow' }]) {
    assert.equal(readAskProposalCard({ ...CARD, ...bad }), undefined, JSON.stringify(bad))
  }
})

// ─── Who is refused direct creation ──────────────────────────────────────────────────────────

const TOMARI = 'tomari-conv'
const HANDED = 'handed-conv'
function narrowingWith(isHanded: (id: string) => boolean) {
  return tomariTurnNarrowing({ isTomari: id => id === TOMARI, reads: () => [], isHanded })
}

async function recordToolsOf(narrowing: ReturnType<typeof narrowingWith>, conversationId: string, opts: { boundToRun?: boolean; noCard?: boolean } = {}) {
  const { access, calls } = fakeAccess()
  if (opts.boundToRun) access.boundToRun = true
  const deps = {
    narrowing, records: { openTurnFor: async () => ({ access }) }, history: { get: () => undefined }, privateFolders: { readable: () => [] }, claudeCli: {}, shellEnv: {},
  } as unknown as ChatServerConfigDeps
  const made = await createChatServerConfig(deps).createRecordTools!({ companyId: 'co', conversationId, agent: 'claude-code', actions: true, memberTurn: true, ...(opts.noCard ? {} : { onAppCard: () => {} }) })
  assert.ok(made && !('unavailable' in made))
  return { tools: made, calls }
}

test('とまり and a consultation it handed work to refuse a create naming another person and get the card; an ordinary one too', async () => {
  const narrowing = narrowingWith(id => id === HANDED)
  for (const id of [TOMARI, HANDED]) {
    const { tools, calls } = await recordToolsOf(narrowing, id)
    const names = tools.specs.map(s => s.name)
    assert.ok(names.includes('records_propose_ask'), id)
    assert.ok(!names.includes('task__assign'), id)
    const refused = JSON.parse(await tools.execute('records_create', { type: 'task', title: '見積を頼む', fields: { assignee: 'user_ito' } }))
    assert.equal(refused.code, 'OTHERS_NOT_HERE', id)
    assert.ok(!calls.some(c => c.path === '/item'), id)
  }
  // The handed one keeps the rest of an ordinary consultation's tools.
  assert.deepEqual(turnToolsOf(narrowing, HANDED), TOMARI_HANDED_TOOLS)
  assert.equal(TOMARI_HANDED_TOOLS.webResearch && TOMARI_HANDED_TOOLS.browser && TOMARI_HANDED_TOOLS.actionsAtRequest && TOMARI_HANDED_TOOLS.ownTools === 'all', true)
  // An ordinary consultation (U4, D7): the card too; its create keeps placement and goes to the server, which decides.
  const { tools, calls } = await recordToolsOf(narrowing, 'ordinary')
  assert.ok(tools.specs.some(s => s.name === 'records_propose_ask'))
  await tools.execute('records_create', { type: 'task', title: '見積を頼む', fields: { assignee: 'user_ito' } })
  assert.ok(calls.some(c => c.path === '/item' && c.method === 'POST'))
  assert.deepEqual(turnToolsOf(narrowing, 'ordinary'), CONSULTATION_TOOLS)
  // Once only: とまり's own reads carry it, and the ordinary one is not added again.
  assert.equal((await recordToolsOf(narrowing, TOMARI)).tools.specs.filter(s => s.name === 'records_propose_ask').length, 1)
})

test('no card tool where nobody presses it: a run-bound token (「AI の番」, a job, a step) or a turn that cannot show cards', async () => {
  const narrowing = narrowingWith(() => false)
  assert.ok(!(await recordToolsOf(narrowing, 'ordinary', { boundToRun: true })).tools.specs.some(s => s.name === 'records_propose_ask'))
  assert.ok(!(await recordToolsOf(narrowing, 'ordinary', { noCard: true })).tools.specs.some(s => s.name === 'records_propose_ask'))
})

test('a handed answer that cannot be read narrows (never wider); とまり gets the nudge card, a handed consultation does not', async () => {
  const narrowing = narrowingWith(() => { throw new Error('unreadable') })
  assert.deepEqual(turnToolsOf(narrowing, 'any'), TOMARI_HANDED_TOOLS)
  const plain = narrowingWith(id => id === HANDED)
  assert.ok((await recordToolsOf(plain, TOMARI)).tools.specs.some(s => s.name === 'nudge_text_draft'))
  assert.ok(!(await recordToolsOf(plain, HANDED)).tools.specs.some(s => s.name === 'nudge_text_draft'))
})

test('"handed" comes from とまり\'s file of the member signed in now, in any of their companies', () => {
  const root = makeTempDir('acb-tomari-ask-')
  roots.push(root)
  let user: string | null = 'user_a'
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => user, session: () => `cookie-${user}`, log: { warn: () => {} } })
  assert.equal(store.startedByTomariAnywhere('s1'), false, 'no file yet')
  const working = { sessionId: 's1', status: 'working', resultSeen: false, startedAt: 1, lastMoveAt: 5 } as const
  assert.equal(store.forSignedIn('co2')!.putRequest({ id: 'req1', askedAt: 1, messageId: 'm1', handoff: working, records: [], unpressedCards: 0 }), true)
  assert.equal(store.startedByTomariAnywhere('s1'), true)
  assert.equal(store.startedByTomariAnywhere('s2'), false)
  user = 'user_b'
  assert.equal(store.startedByTomariAnywhere('s1'), false, 'another account\'s とまり says nothing')
  assert.ok(fs.existsSync(path.join(root, 'tomari', 'user_a', 'co2')))
  // A company's file that does not read (and has no good backup) cannot tell: the answer throws, so the turn narrows.
  user = 'user_a'
  const broken = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => user, session: () => `cookie-${user}`, log: { warn: () => {} } })
  fs.mkdirSync(path.join(root, 'tomari', 'user_a', 'co3'), { recursive: true })
  fs.writeFileSync(path.join(root, 'tomari', 'user_a', 'co3', 'state.json'), '{ not json')
  assert.equal(broken.startedByTomariAnywhere('s1'), true, 'found in a company that reads')
  assert.throws(() => broken.startedByTomariAnywhere('s2'))
})

// ─── The nudge ───────────────────────────────────────────────────────────────────────────────

test('the nudge is a card the member copies: nothing is written, and a やること not readable gives none', async () => {
  const { access, calls } = fakeAccess({ [BASIS]: { version: 1 } })
  const cards: NudgeTextCardRef[] = []
  const tools = (await nudgeTextProvider('co', { conversationId: TOMARI, onAppCard: p => { if (p.type === NUDGE_TEXT_PART_TYPE) cards.push(p.data as NudgeTextCardRef) } })(access))!
  const ok = JSON.parse(await tools.execute('nudge_text_draft', { text: '西村さん、例の件いかがでしょう？', person: 'user_n', recordId: BASIS }))
  assert.ok(ok.shown)
  assert.equal(JSON.parse(await tools.execute('nudge_text_draft', { text: 'x', recordId: 'task-ffffffffffff' })).code, 'NOT_FOUND')
  assert.deepEqual(cards.map(c => [c.text, c.person, c.recordId]), [['西村さん、例の件いかがでしょう？', 'user_n', BASIS]])
  assert.deepEqual(calls.filter(c => c.method !== 'GET'), [])
  const { fields } = storedAppCardsOf([{ type: NUDGE_TEXT_PART_TYPE, data: cards[0] }])
  assert.deepEqual(appCardPartsOf(fields).map(p => p.data), cards)
})
