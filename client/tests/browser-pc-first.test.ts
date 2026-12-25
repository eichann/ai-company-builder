/**
 * 「ブラウザ操作」 asked for in a consultation whose PC is not usable for it yet (shared/browser-pc-card.ts,
 * electron/browser-request/pc-first.ts). What these protect:
 * - a company that set sites has its browser tools offered whatever this PC's registration is; one that set none does not;
 * - a call that cannot run stops before the tool itself, tells the AI fixed words, and the reply has one card for the
 *   person, however many calls stopped; a call after the PC became usable runs, in the same turn too;
 * - an AI that cannot operate a site has one tool that says so, never one that acts.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { trustingChatPlace } from './chat-place-trusting.ts'
import { createBrowserPcFirst } from '../electron/browser-request/pc-first'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { BROWSER_NOT_READY_AI_WORDS as AI, browserNotReady } from '../shared/browser-not-ready'
import { BROWSER_PC_CARD, readBrowserPcCard, type BrowserPcCardRef } from '../shared/browser-pc-card'
import type { BrowserPcView } from '../shared/browser-device'
import type { AppCardPart } from '../shared/app-card'

const CO = 'co-1'
const HOST = 'shop.example.test'

function setup(o: { sites?: string[]; state?: BrowserPcView['state']; on?: boolean } = {}) {
  const pc = { state: o.state ?? 'none' as BrowserPcView['state'], heard: o.state === 'enabled', on: o.on ?? o.state === 'enabled', asked: 0 }
  const ran: string[] = []
  const cards: AppCardPart[] = []
  const first = createBrowserPcFirst({
    sites: () => o.sites ?? [HOST], enabledFor: () => pc.heard,
    state: async () => { pc.asked++; return pc.state }, now: () => '2026-12-25T00:00:00.000Z',
  })
  const on = () => pc.on
  const turn = {
    companyId: CO, conversationId: 'conv-1', signal: new AbortController().signal, onPlan: () => {}, onCard: () => {},
    pc: { cardId: 'turn-1', onAppCard: (p: AppCardPart) => { cards.push(p) } },
  }
  const plans = {
    inspections: { inspectAvailable: on, inspect: async () => { ran.push('inspect'); return { kind: 'refused' as const, words: 'x' } } },
    writes: { writeAvailable: on, propose: async () => { ran.push('write'); return { kind: 'refused' as const, words: 'x' } } },
    browses: { available: on, domains: () => [HOST], browse: async () => { ran.push('browse'); return { kind: 'refused' as const, words: 'read' } } },
    works: { available: on, work: async () => { ran.push('work'); return { words: 'worked' } } },
    drafts: { available: on, list: async () => { ran.push('draft'); return { kind: 'no-answer' as const } } },
  } as unknown as Parameters<typeof first.inspect>[0]
  const request = () => first.request({ requestAvailable: on, request: async () => { ran.push('request'); return { outcome: 'not-found' as const } } } as never, turn)
  return { pc, ran, cards, first, turn, inspect: () => first.inspect(plans, turn), request }
}

const CALLS = {
  browse: { site: HOST, task: '一覧を読む' }, work: { site: HOST, task: '送る' }, write: { site: 'shop', line: 'add', values: { name: 'x' } },
  inspect: { site: 'shop', line: 'look', values: {} }, draft: { action: 'list' },
  request: { site: 'shop', operation: 'add', target_hints: {}, change_hints: {}, reason: 'x' },
}

test('why the tools cannot run: the AI first, then this PC\'s registration; only an enabled PC is ready', () => {
  const why = (pc: BrowserPcView['state'], agentOperates = true) => browserNotReady({ agentOperates, pc })
  assert.deepEqual((['none', 'pending', 'revoked', 'unavailable', 'unknown', 'enabled'] as const).map(s => why(s)), ['register', 'waiting', 'again', 'cannot', 'unknown', null])
  assert.equal(why('enabled', false), 'agent')
  assert.equal(why('none', false), 'agent', 'registering would not help this AI')
  assert.equal(why('unavailable', false), 'cannot', 'another AI would not help on this PC')
  // Every stop says nothing was opened and that it ends here.
  for (const words of Object.values(AI)) assert.match(words, /サイトは開いていません。.*ここで止まってください/)
})

/** What the chat server is told of a site: whether other tools are kept from it (shared/company-site-tools.ts). */
const kept = (s: ReturnType<typeof setup>, host = HOST) =>
  createChatServerConfig({ browserPc: s.first, claudeCli: {}, config: { load: () => ({}) }, shellEnv: { env: () => ({}) } } as unknown as ChatServerConfigDeps).isCompanySite!(CO, host)

test('another tool is not kept from a site while this PC cannot open it in ACB\'s browser: not registered, waiting, stopped', () => {
  for (const state of ['none', 'pending', 'revoked', 'unavailable', 'unknown'] as const) assert.equal(kept(setup({ state })), false, state)
  assert.equal(kept(setup({ state: 'enabled' })), true)
})

test('…nor from one this member may not use there, or the company did not set', () => {
  // `sites` is what this member may use: one turned off for them is not in it.
  assert.equal(kept(setup({ state: 'enabled', sites: ['other.example.test'] })), false)
  assert.equal(kept(setup({ state: 'enabled' }), 'other.example.test'), false)
})

test('a company with no site set: no browser tool while this PC is not usable, and its tools unasked once it is', async () => {
  const none = setup({ sites: [] })
  assert.equal(none.inspect(), undefined)
  assert.equal(none.request(), undefined)
  assert.equal(none.first.standIn({ ...none.turn, agent: 'codex' }), undefined)
  // This PC is usable in another company: as before, the tool answers for itself and no registration is asked for here.
  const elsewhere = setup({ sites: [], on: true })
  await elsewhere.inspect()!.browse!.execute(CALLS.browse)
  assert.deepEqual(elsewhere.ran, ['browse'])
  assert.deepEqual(elsewhere.cards, [])
})

test('not registered: every tool is there, none of them runs, and the reply gets one card however many stopped', async () => {
  const s = setup()
  const tools = s.inspect()!
  assert.ok(tools.browse && tools.work && tools.write && tools.draft)
  for (const [name, tool] of Object.entries({ inspect: tools, browse: tools.browse, work: tools.work, write: tools.write, draft: tools.draft, request: s.request()! })) {
    assert.equal(await tool.execute(CALLS[name as keyof typeof CALLS]), AI.register, name)
  }
  assert.deepEqual(s.ran, [])
  assert.deepEqual([...new Set(s.cards.map(c => c.id))], ['browser-pc-turn-1'], 'one id: the later copies are the same card')
  const card = BROWSER_PC_CARD.read(s.cards[0].data) as BrowserPcCardRef
  assert.deepEqual(card, { id: 'turn-1', companyId: CO, conversationId: 'conv-1', why: 'register', at: '2026-12-25T00:00:00.000Z' })
})

test('usable for another company only: this company\'s sites still ask for this PC here', async () => {
  const s = setup({ on: true })
  assert.equal(await s.inspect()!.work!.execute(CALLS.work), AI.register)
  assert.deepEqual(s.ran, [])
})

test('the PC became usable during the turn: the same tool runs; a usable one is not asked about', async () => {
  const s = setup({ state: 'pending' })
  const tools = s.inspect()!
  assert.equal(await tools.work!.execute(CALLS.work), AI.waiting)
  s.pc.state = 'enabled'
  assert.equal(await tools.work!.execute(CALLS.work), 'worked')
  const usable = setup({ state: 'enabled' })
  await usable.inspect()!.browse!.execute(CALLS.browse)
  assert.deepEqual([usable.pc.asked, usable.ran, usable.cards.length], [0, ['browse'], 0])
})

test('the server did not answer: the call stops and says so, with no card (nothing on it could be pressed)', async () => {
  const s = setup({ state: 'unknown' })
  assert.equal(await s.inspect()!.browse!.execute(CALLS.browse), AI.unknown)
  assert.deepEqual([s.ran, s.cards], [[], []])
})

test('an AI that cannot operate a site: its one tool names the company\'s sites, runs nothing and draws the card with that AI\'s name', async () => {
  const s = setup({ state: 'enabled' })
  const tool = s.first.standIn({ ...s.turn, agent: 'codex' })!
  assert.match(tool.description, new RegExp(HOST))
  assert.equal(await tool.execute(CALLS.browse), AI.agent)
  assert.match(AI.agent, /Claude Code/)
  const card = readBrowserPcCard(s.cards[0].data)
  assert.deepEqual(card?.why === 'agent' && card.agent, 'Codex')
  // A PC that can never do it: not told to change the AI.
  const never = setup({ state: 'unavailable' })
  assert.equal(await never.first.standIn({ ...never.turn, agent: 'codex' })!.execute(CALLS.browse), AI.cannot)
  assert.equal(readBrowserPcCard(never.cards[0].data)?.why, 'cannot')
  // The server did not answer: the AI is still the first thing to change.
  const quiet = setup({ state: 'unknown' })
  assert.equal(await quiet.first.standIn({ ...quiet.turn, agent: 'codex' })!.execute(CALLS.browse), AI.agent)
})

test('a card that is not one is neither drawn nor kept', () => {
  const card = { id: 'a', companyId: CO, conversationId: null, why: 'waiting', at: '2026-12-25T00:00:00.000Z' }
  const agent = { ...card, why: 'agent', agent: 'Codex' }
  assert.deepEqual(readBrowserPcCard(agent), agent)
  assert.deepEqual(readBrowserPcCard({ ...card, extra: 1 }), card)
  for (const bad of [null, {}, { ...card, id: '' }, { ...card, why: undefined }, { ...card, why: 'unknown' }, { ...card, why: 'toString' }, { ...agent, agent: undefined }, { ...agent, agent: 'x'.repeat(61) }]) assert.equal(readBrowserPcCard(bad), undefined)
})

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }

/** One turn of the real chat server: which browser tools its agent was handed, and what its step was told of sites. */
async function chatTurn(agent: 'claude-code' | 'codex', o: { step?: boolean; unattended?: boolean } = {}) {
  const { startChatServer } = await import('../electron/chat-server')
  let request: Record<string, unknown> | undefined
  let system = ''
  /** What the turn asked main for (the record tools: it got as far as making its tools). */
  const asked: string[] = []
  const s = setup()
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => agent, getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    stepWriteArea: async () => (o.step ? 'close/apply' : null), bindPluginStep: async () => true,
    createRecordTools: async () => { asked.push('records'); return null },
    createBrowserInspect: () => { asked.push('inspect'); return s.inspect() }, createBrowserStandIn: input => { asked.push('stand-in'); return s.first.standIn(input) },
    createConnection: () => ({
      id: agent, ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
      createTitleModel: () => { throw new Error('no title') },
      createChatModel: (req: Record<string, unknown>) => {
        request = req
        return new MockLanguageModelV3({
          doStream: async (options: { prompt: Array<{ role: string; content: unknown }> }) => {
            system = options.prompt.filter(m => m.role === 'system').map(m => String(m.content)).join('\n')
            return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] }) }
          },
        } as never)
      },
    }),
  } as never)
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'お願い' }] }], companyId: CO, workingDirectory: '/w', companyRootPath: '/w', appSessionId: 'conv-pcfirst-0001',
        ...(o.unattended ? { aiTurnStep: 'minutes-reading' } : {}),
      }),
    })
    await res.text()
  } finally { server.server.close() }
  return { request, system, asked }
}

test('the chat server: Claude Code gets the tools, Codex the one that says who can; a step is told of ACB\'s tools, not to give up', async () => {
  const claude = await chatTurn('claude-code', { step: true })
  assert.ok((claude.request?.browserInspect as { work?: unknown })?.work)
  assert.equal(claude.request?.browserStandIn, undefined)
  const codex = await chatTurn('codex', { step: true })
  assert.equal(codex.request?.browserInspect, undefined)
  assert.ok(codex.request?.browserStandIn)
  for (const { system } of [claude, codex]) assert.match(system, /ACB のブラウザ操作の道具（acb_browser）だけを使って/)
})

test('an unattended turn asks for none of them: there is no person to register this PC', async () => {
  assert.deepEqual((await chatTurn('claude-code', { unattended: true })).asked, ['records'])
  assert.deepEqual((await chatTurn('claude-code')).asked, ['inspect', 'records'])
})
