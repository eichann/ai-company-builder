// A business plugin's screen follows a person's step it started (features/plugin-steps/runs.ts, design 「係 B：AI の動きを
// 画面に」 12/22): who may follow and answer, what reaches the screen, and that the AI never goes on without the person.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPluginRuns, DONE_GRACE_MS, RECHECK_MS, RUN_WORDS, type PluginRunsDeps, type RunAccount } from '../electron/features/plugin-steps/runs'
import { AGENT_EVENTS_TURN_END_DELAY_MS } from '../electron/services/agent-event-sender'
import type { HiddenStartOwner } from '../electron/features/chat/hidden-starts'
import type { AgentInteraction, AgentInteractionResponse } from '../shared/agent-interaction'
import type { ChoiceAnswer } from '../shared/choice-prompt'
import type { PluginBridgeAnswer } from '../shared/plugin-bridge-ops'
import { parseRunEvent, runEventsProblems, type RunEvent } from '../../shared/core/run-events'
import type { OutboundMailState } from '../../shared/core/outbound-words'
import { appCardPart } from '../shared/app-card'
import { createToolEventTracker } from '../shared/agent-events'
import { recordToolEnd } from '../electron/agents/claude-tool-events'
import { recordCodexItem } from '../electron/agents/codex-tool-events'
import { MAIL_DRAFT_CARD } from '../shared/outbound-mail'

const CO = 'co1'
const PLUGIN = { id: 'sales-desk', version: '1.0.0' }
const DEAL = 'deal-00000001'
const PIN = { source: 'plugin', pluginId: 'sales-desk', version: '1.0.0', fingerprint: 'a'.repeat(64) }
const REFUSED = { ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この画面からはできない操作です' } }

function world(opts: { roles?: string[]; bind?: boolean | (() => Promise<boolean>); door?: () => Promise<void>; noMail?: boolean } = {}) {
  /** The server's state of each mail, as the person's session reads it (`mailState`). */
  const mails = new Map<string, OutboundMailState | null>()
  const mailReads: string[] = []
  let mailHold: Promise<void> | null = null
  let t = 1_000_000
  let n = 0
  let account: RunAccount | null = { userId: 'u1', generation: 1 }
  const owners: HiddenStartOwner[] = []
  const doorCalls: string[] = []
  const doorMarks: Array<[string, boolean]> = []
  let listed: Array<{ conversationId: string; step: string }> = []
  let doorSees = true
  const stopped: string[] = []
  const cancelled: string[] = []
  const later: Array<() => void> = []
  // The chat's open choice prompt: the person's answer (here, or on its card) closes it.
  let open: { resolve: (r: AgentInteractionResponse) => void } | null = null
  const deps: PluginRunsDeps = {
    door: async (_co, _plugin, op, args, how): Promise<PluginBridgeAnswer> => {
      doorCalls.push(op)
      doorMarks.push([op, how?.pressed === true])
      if (op === 'runs.start') await opts.door?.()
      if (!doorSees) return REFUSED as PluginBridgeAnswer
      if (op === 'runs.list') return { ok: true, data: { runs: listed } }
      return { ok: true, data: { step: { name: args.step, label: '提案書を作る', procedure: 'steps/proposal.md', connectorRoles: opts.roles ?? ['records.read'] }, pin: PIN } }
    },
    readProcedure: async () => '手順書の本文',
    bind: async () => (typeof opts.bind === 'function' ? opts.bind() : opts.bind ?? true),
    hidden: {
      start: owner => { owners.push(owner); return `start-${owners.length}` },
      cancel: id => { cancelled.push(id) },
    },
    stopTurn: id => { stopped.push(id) },
    answerChoices: (_id, answers: ChoiceAnswer[]) => {
      if (!open) return false
      const o = open
      open = null
      o.resolve({ choices: answers })
      return true
    },
    account: () => account,
    ...(opts.noMail ? {} : { mailState: async (_co: string, id: string) => { mailReads.push(id); if (mailHold) await mailHold; return mails.get(id) ?? null } }),
    now: () => t,
    newId: () => `id${++n}x`,
    later: (_ms, fn) => { later.push(fn) },
    log: { warn: () => {}, info: () => {} },
  }
  const runs = createPluginRuns(deps)
  const call = (op: string, args: unknown, plugin = PLUGIN, co = CO) => runs.handle(co, plugin, op, args)!
  return {
    runs, call, owners, doorCalls, doorMarks, stopped, cancelled, later, mails, mailReads,
    holdMail: (p: Promise<void> | null) => { mailHold = p },
    runLater: () => { for (const fn of later.splice(0)) fn() },
    signIn: (a: RunAccount | null) => { account = a },
    tick: (ms: number) => { t += ms },
    list: (l: typeof listed) => { listed = l },
    doorSees: (v: boolean) => { doorSees = v },
    /** The AI asks with the chat's choice prompt; resolves when a person answers (or it is cancelled). */
    ask: (conversationId: string, request: AgentInteraction) => runs.interaction(request, conversationId, new AbortController().signal,
      () => new Promise<AgentInteractionResponse>(resolve => { open = { resolve } })),
    cancelOpen: (r: AgentInteractionResponse) => { const o = open; open = null; o?.resolve(r) },
  }
}

const QUESTION: AgentInteraction = {
  kind: 'choices', agent: 'claude',
  questions: [{ question: 'どの案で作りますか？', header: '案', multiSelect: false, options: [{ label: '値引きあり', description: '先方の予算に合わせる' }, { label: '値引きなし', description: '' }] }],
}

async function started(w: ReturnType<typeof world>, conversationId = 'conv-1') {
  const r = await w.call('runs.start', { recordId: DEAL, step: 'prepare_proposal', requestId: 'req-00000001' })
  assert.equal(r.ok, true, JSON.stringify(r))
  const runId = (r as { data: { runId: string } }).data.runId
  const message = await w.owners.at(-1)!.claim(conversationId)
  w.list([{ conversationId, step: 'prepare_proposal' }])
  return { runId, message }
}
const eventsOf = async (w: ReturnType<typeof world>, runId: string, after = 0) => {
  const r = await w.call('runs.events', { runId, after, version: 1 })
  assert.equal(r.ok, true, JSON.stringify(r))
  return (r as { data: { events: RunEvent[]; state: string } }).data
}

test('a run from the screen: its tools in fixed words, the question, the person\'s answer from the screen, the end — a stream the contract takes', async () => {
  const w = world()
  const { runId, message } = await started(w)
  assert.match(message!, /手順書の本文/)
  // The tool's input (what it read) never reaches the screen: only the tool's fixed words.
  w.runs.toolEvent({ conversationId: 'conv-1', tool: 'Read', decision: 'auto-allowed', outcome: 'ok', input: { file_path: '/秘密/顧客.md' } } as never)
  const asked = w.ask('conv-1', QUESTION)
  let seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'waiting')
  const ask = seen.events.find(e => e.kind === 'ask') as Extract<RunEvent, { kind: 'ask' }>
  assert.deepEqual(ask.choices.map(c => c.label), ['値引きあり', '値引きなし'])
  const answered = await w.call('runs.answer', { runId, waitId: ask.waitId, choice: ask.choices[0].id })
  assert.deepEqual(answered, { ok: true, data: { accepted: true } })
  // The AI hears the person's pick, as the chat's card would give it.
  assert.deepEqual(await asked, { choices: [{ selected: ['値引きあり'] }] })
  w.runs.turnEnded('conv-1')
  w.runLater()
  seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'ended')
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'activity', 'ask', 'answered', 'run_done'])
  assert.deepEqual(runEventsProblems(seen.events), [])
  for (const e of seen.events) assert.equal(parseRunEvent(e).ok, true, e.kind)
  assert.ok(!JSON.stringify(seen.events).includes('秘密'))
  assert.equal((seen.events[3] as { choice?: string }).choice, ask.choices[0].id)
})

test('only the person who started it, signed in the same way, on its own plugin\'s screen of its company, may follow, answer or stop it', async () => {
  const w = world()
  const { runId } = await started(w)
  void w.ask('conv-1', QUESTION)
  const { events } = await eventsOf(w, runId)
  const waitId = (events.find(e => e.kind === 'ask') as { waitId: string }).waitId
  const answer = { runId, waitId, choice: 'c1' }
  assert.deepEqual(await w.call('runs.answer', answer, { id: 'other-plugin', version: '1.0.0' }), REFUSED)
  assert.deepEqual(await w.call('runs.answer', answer, PLUGIN, 'co2'), REFUSED)
  w.signIn({ userId: 'u2', generation: 1 })
  assert.deepEqual(await w.call('runs.answer', answer), REFUSED)
  assert.deepEqual(await w.call('runs.events', { runId, after: 0, version: 1 }), REFUSED)
  assert.deepEqual(await w.call('runs.stop', { runId }), REFUSED)
  // The same person signed in again is another sign-in: the run was the first one's.
  w.signIn({ userId: 'u1', generation: 2 })
  assert.deepEqual(await w.call('runs.answer', answer), REFUSED)
  w.signIn({ userId: 'u1', generation: 1 })
  // The door no longer lets the screen see the record (or no longer lists the run as the person's): refused, asked
  // every time before an answer, and when due for events.
  w.list([])
  assert.deepEqual(await w.call('runs.answer', answer), REFUSED)
  w.list([{ conversationId: 'conv-1', step: 'prepare_proposal' }])
  w.doorSees(false)
  assert.deepEqual(await w.call('runs.stop', { runId }), REFUSED)
  assert.equal((await w.call('runs.events', { runId, after: 0, version: 1 })).ok, true, 'checked a moment ago')
  w.tick(RECHECK_MS)
  assert.deepEqual(await w.call('runs.events', { runId, after: 0, version: 1 }), REFUSED)
})

test('an answer counts once, to the open question only, as one of its choices or words', async () => {
  const w = world()
  const { runId } = await started(w)
  const asked = w.ask('conv-1', QUESTION)
  const { events } = await eventsOf(w, runId)
  const waitId = (events.find(e => e.kind === 'ask') as { waitId: string }).waitId
  assert.equal((await w.call('runs.answer', { runId, waitId: 'other-wait', choice: 'c1' }) as { error: { code: string } }).error.code, 'RUN_NOT_WAITING')
  assert.equal((await w.call('runs.answer', { runId, waitId, choice: 'c9' }) as { error: { code: string } }).error.code, 'BAD_REQUEST')
  assert.equal((await w.call('runs.answer', { runId, waitId, choice: 'c1', text: '両方' }) as { error: { code: string } }).error.code, 'BAD_REQUEST')
  assert.deepEqual(await w.call('runs.answer', { runId, waitId, text: '値引きは5%まで' }), { ok: true, data: { accepted: true } })
  assert.deepEqual(await asked, { choices: [{ selected: [], other: '値引きは5%まで' }] })
  assert.equal((await w.call('runs.answer', { runId, waitId, choice: 'c1' }) as { error: { code: string } }).error.code, 'RUN_NOT_WAITING')
})

test('the AI never goes on without the person: its own choice tool is no answer, and an unanswered question stops the turn before it hears', async () => {
  const w = world()
  const { runId } = await started(w)
  const asked = w.ask('conv-1', QUESTION)
  // The AI's call of its own choice tool is not an answer and not a line.
  w.runs.toolEvent({ conversationId: 'conv-1', tool: 'AskUserQuestion', decision: 'auto-allowed', outcome: 'ok' })
  assert.equal((await eventsOf(w, runId)).state, 'waiting')
  w.cancelOpen({ cancelled: true, reason: 'timeout' })
  assert.deepEqual(await asked, { cancelled: true, reason: 'timeout' })
  assert.deepEqual(w.stopped, ['conv-1'])
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'stopped')
  assert.equal(seen.events.at(-1)!.kind, 'run_stopped')
  // Its turn ending afterwards does not make it done.
  w.runs.turnEnded('conv-1')
  assert.equal((await eventsOf(w, runId)).state, 'stopped')
})

test('a step that reads mail is sealed: the screen sees the start and the end, not the question, and cannot answer it', async () => {
  const w = world({ roles: ['mail.read'] })
  const { runId } = await started(w)
  w.runs.toolEvent({ conversationId: 'conv-1', tool: 'Read', decision: 'auto-allowed', outcome: 'ok' })
  void w.ask('conv-1', QUESTION)
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'waiting')
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started'])
  assert.equal((await w.call('runs.answer', { runId, waitId: 'id2x', choice: 'c1' }) as { error: { code: string } }).error.code, 'RUN_NOT_WAITING')
})

test('one press is one run: the same request, or the step still going, answers that run without asking the door again', async () => {
  const w = world()
  const args = { recordId: DEAL, step: 'prepare_proposal', requestId: 'req-00000001' }
  const [a, b] = await Promise.all([w.call('runs.start', args), w.call('runs.start', args)])
  assert.equal(w.doorCalls.filter(op => op === 'runs.start').length, 1)
  assert.deepEqual((b as { data: unknown }).data, { runId: (a as { data: { runId: string } }).data.runId, reused: true })
  const again = await w.call('runs.start', { ...args, requestId: 'req-00000002' })
  assert.deepEqual((again as { data: { reused: boolean } }).data.reused, true)
  assert.equal(w.owners.length, 1)
})

test('stopped from the screen: before its consultation began nothing is sent; once begun its turn is stopped', async () => {
  const w = world()
  const r = await w.call('runs.start', { recordId: DEAL, step: 'prepare_proposal', requestId: 'req-00000001' })
  const runId = (r as { data: { runId: string } }).data.runId
  assert.deepEqual(await w.call('runs.stop', { runId }), { ok: true, data: { stopped: true } })
  assert.deepEqual(w.cancelled, ['start-1'])
  assert.equal(await w.owners[0].claim('conv-1'), null)
  // The wait for its consultation running out later does not turn the stop into a failure.
  w.runLater()
  assert.equal((await eventsOf(w, runId)).state, 'stopped')
  const w2 = world()
  const { runId: r2 } = await started(w2, 'conv-9')
  assert.deepEqual(await w2.call('runs.stop', { runId: r2 }), { ok: true, data: { stopped: true } })
  assert.deepEqual(w2.stopped, ['conv-9'])
  assert.equal(((await eventsOf(w2, r2)).events.at(-1) as { text?: string }).text, RUN_WORDS.stopped)
})

test('a consultation that cannot be bound to its step sends nothing and the run fails', async () => {
  const w = world({ bind: false })
  const r = await w.call('runs.start', { recordId: DEAL, step: 'prepare_proposal', requestId: 'req-00000001' })
  const runId = (r as { data: { runId: string } }).data.runId
  assert.equal(await w.owners[0].claim('conv-1'), null)
  w.list([])
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'ended')
  assert.equal(seen.events.at(-1)!.kind, 'run_failed')
})

test('a turn that ended and failed just after is said as failed, never 「終わりました」', async () => {
  const w = world()
  const { runId } = await started(w)
  w.runs.turnEnded('conv-1')
  w.owners[0].status({ state: 'failed' })
  w.runLater()
  const seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'run_failed'])
})

test('stopped while the door was asked: no consultation is opened, and it stays stopped (not failed)', async () => {
  let go: () => void = () => {}
  const w = world({ door: () => new Promise<void>(r => { go = r }) })
  const starting = w.call('runs.start', { recordId: DEAL, step: 'prepare_proposal', requestId: 'req-00000001' })
  await new Promise(r => setImmediate(r))
  const listed = await w.call('runs.list', { recordId: DEAL })
  const runId = (listed as { data: { runs: Array<{ runId: string }> } }).data.runs[0].runId
  assert.deepEqual(await w.call('runs.stop', { runId }), { ok: true, data: { stopped: true } })
  go()
  assert.equal((await starting).ok, true)
  assert.equal(w.owners.length, 0)
  w.runLater()
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'stopped')
  assert.deepEqual(seen.events.map(e => e.kind), ['run_stopped'])
})

test('signed out while its consultation was bound: nothing is sent', async () => {
  let bound: (v: boolean) => void = () => {}
  const w = world({ bind: () => new Promise<boolean>(r => { bound = r }) })
  await w.call('runs.start', { recordId: DEAL, step: 'prepare_proposal', requestId: 'req-00000001' })
  const claiming = w.owners[0].claim('conv-1')
  await new Promise(r => setImmediate(r))
  w.signIn({ userId: 'u2', generation: 2 })
  bound(true)
  assert.equal(await claiming, null)
})

test("a busy AI's many lines never crowd out its question or the end", async () => {
  const w = world()
  const { runId } = await started(w)
  for (let i = 0; i < 600; i++) w.runs.toolEvent({ conversationId: 'conv-1', tool: 'Read', decision: 'auto-allowed', outcome: 'ok' })
  void w.ask('conv-1', QUESTION)
  const seen = await eventsOf(w, runId)
  assert.ok(seen.events.length <= 500)
  assert.equal(seen.events.at(-1)!.kind, 'ask')
})

// ── ui.confirm: a mail draft the run's AI made waits for the person in ACB's own sheet (v3 段15) ──

/** The record tools' mail card in a consultation (records/tools.ts), as the AI's draft shows. */
function mailCard(id: string, state: OutboundMailState = 'draft', subject = '本日のお礼（極秘の値引き18%）') {
  return appCardPart(MAIL_DRAFT_CARD, {
    id: `card-${id}`, companyId: CO, conversationId: 'conv-1', byAi: true, at: '2026-12-23T10:00:00.000Z',
    draft: {
      id, state, version: 1, hash: `sha256:${'a'.repeat(64)}`, from: 'me@example.test', to: [{ ref: 'r1', email: 'taro@example.test', name: '架空 太郎', source: 'member', firstTime: false }], cc: [],
      subject, body: '本文（架空）', channel: 'email', interactionId: null, bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: null, sentAt: null, providerMessageId: null,
      lastChangedBy: 'ai', updatedAt: '2026-12-23T10:00:00.000Z', attachments: [],
    },
  } as never)
}
const MAIL1 = 'outbound_message-aaa111'
const MAIL2 = 'outbound_message-bbb222'
/** The AI's turn is over, and its grace too: its drafts are asked about from here on. */
const turnOver = (w: ReturnType<typeof world>) => { w.runs.turnEnded('conv-1'); w.runLater() }
const confirmOf = (events: RunEvent[]) => events.filter(e => e.kind === 'confirm') as Array<Extract<RunEvent, { kind: 'confirm' }>>

test('a draft the run\'s AI made opens one confirm; the run waits for the person; only the mail\'s state on the server closes it, then the run is done', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  // The same draft again (changed or shown again): no second confirm.
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  // The AI's turn ends: not done while the person has not sent it.
  turnOver(w)
  // The AI says nothing on the screen while the person is asked (the contract).
  w.runs.toolEvent({ conversationId: 'conv-1', tool: 'Read', decision: 'auto-allowed', outcome: 'ok' })
  let seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'waiting')
  const [confirm] = confirmOf(seen.events)
  assert.equal(confirmOf(seen.events).length, 1)
  assert.deepEqual({ action: confirm.action, ref: confirm.ref, title: confirm.title }, { action: 'send', ref: { kind: 'mail_draft', id: MAIL1 }, title: RUN_WORDS.confirmMail })
  // The draft's words and its recipients never reach the screen.
  assert.ok(!/極秘|taro|架空 太郎/.test(JSON.stringify(seen.events)))
  assert.ok(!seen.events.some(e => e.kind === 'activity'))
  w.tick(10_000)
  seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'waiting')
  assert.ok(!seen.events.some(e => e.kind === 'run_done'))
  // The screen's button: main names the sheet (the frame opens it and tells the screen { opened } only).
  assert.deepEqual(await w.call('ui.confirm', { runId, waitId: confirm.waitId }), { ok: true, data: { opened: true, sheet: { kind: 'mail', id: MAIL1 } } })
  // The person sends it in ACB's window: the server says so, and that alone closes the confirm.
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'ended')
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'confirm', 'confirmed', 'run_done'])
  assert.equal((seen.events[2] as { outcome?: string }).outcome, 'sent')
  assert.deepEqual(runEventsProblems(seen.events), [])
  for (const e of seen.events) assert.equal(parseRunEvent(e).ok, true, e.kind)
  // Closed: the button opens nothing more.
  assert.deepEqual(await w.call('ui.confirm', { runId, waitId: confirm.waitId }), { ok: true, data: { opened: false } })
})

test('not known whether it went is said once and keeps it open until it is known', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  w.runs.cardShown('conv-1', mailCard(MAIL2))
  w.runs.turnEnded('conv-1')
  w.runLater()
  // Not known whether it went: said once; the run ends neither done nor failed (closing the consultation waits too).
  w.mails.set(MAIL1, 'unknown')
  w.tick(10_000)
  await eventsOf(w, runId)
  w.owners[0].closed()
  w.tick(10_000)
  let seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'confirm', 'confirm_unsure'])
  assert.equal(seen.state, 'waiting')
  // Known now: went out. The failure kept for then is written; the consultation is closed, so the next draft is not asked about.
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'confirm', 'confirm_unsure', 'confirmed', 'run_failed'])
  assert.deepEqual(runEventsProblems(seen.events), [])
})

test('the person discards the draft: cancelled as discarded, and the next draft is asked about', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'discarded')
  w.mails.set(MAIL2, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  w.runs.cardShown('conv-1', mailCard(MAIL2))
  turnOver(w)
  const seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'confirm', 'cancelled', 'confirm'])
  assert.equal((seen.events[2] as { reason?: string }).reason, 'discarded')
  assert.deepEqual(confirmOf(seen.events).map(c => c.ref.id), [MAIL1, MAIL2])
  assert.deepEqual(runEventsProblems(seen.events), [])
})

test('ui.confirm: only the run\'s person on its plugin\'s screen, only the open confirm, and the mail is read again before anything opens', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  turnOver(w)
  const [confirm] = confirmOf((await eventsOf(w, runId)).events)
  const args = { runId, waitId: confirm.waitId }
  assert.deepEqual(await w.call('ui.confirm', args, { id: 'other-plugin', version: '1.0.0' }), REFUSED)
  assert.deepEqual(await w.call('ui.confirm', args, PLUGIN, 'co2'), REFUSED)
  w.signIn({ userId: 'u2', generation: 1 })
  assert.deepEqual(await w.call('ui.confirm', args), REFUSED)
  w.signIn({ userId: 'u1', generation: 1 })
  // The door no longer lets this screen see the record: refused, whatever is open.
  w.doorSees(false)
  assert.deepEqual(await w.call('ui.confirm', args), REFUSED)
  w.doorSees(true)
  assert.deepEqual(await w.call('ui.confirm', { runId, waitId: 'not-the-one' }), { ok: true, data: { opened: false } })
  assert.equal((await w.call('ui.confirm', { runId })).ok, false)
  // Sent meanwhile (from the inbox): read again at the press, it closes and nothing opens.
  w.mails.set(MAIL1, 'sent')
  const reads = w.mailReads.length
  assert.deepEqual(await w.call('ui.confirm', args), { ok: true, data: { opened: false } })
  assert.equal(w.mailReads.length, reads + 1)
  assert.equal(confirmOf((await eventsOf(w, runId)).events).length, 1)
  assert.ok((await eventsOf(w, runId)).events.some(e => e.kind === 'confirmed'))
})

test('stopping keeps the confirm open until its mail\'s result, and the stopped run does not end on its own; a card outside a run opens nothing', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  turnOver(w)
  assert.deepEqual(await w.call('runs.stop', { runId }), { ok: true, data: { stopped: true } })
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'stopped')
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'confirm', 'run_stopped', 'confirmed'])
  assert.deepEqual(runEventsProblems(seen.events), [])
  // Another consultation's card, a draft already sent, or an app that cannot read mails: no confirm anywhere.
  w.runs.cardShown('conv-other', mailCard(MAIL2))
  const v = world({ noMail: true })
  const r2 = await started(v)
  v.runs.cardShown('conv-1', mailCard(MAIL2))
  v.runs.cardShown('conv-1', mailCard(MAIL1, 'sent'))
  turnOver(v)
  assert.deepEqual(confirmOf((await eventsOf(v, r2.runId)).events), [])
  const u = world()
  const r3 = await started(u)
  u.runs.cardShown('conv-1', mailCard(MAIL1, 'sent'))
  turnOver(u)
  assert.deepEqual(confirmOf((await eventsOf(u, r3.runId)).events), [])
})

test('the mail is not read more often than every few seconds while the screen follows the run', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  turnOver(w)
  for (let i = 0; i < 5; i++) { await eventsOf(w, runId); w.tick(1_000) }
  assert.equal(w.mailReads.length, 1)
})

test('a stopped run whose confirm still waits is not forgotten when many runs come after it', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  turnOver(w)
  await w.call('runs.stop', { runId })
  for (let i = 0; i < 35; i++) {
    const r = await w.call('runs.start', { recordId: `deal-${String(i).padStart(8, '0')}`, step: 'prepare_proposal', requestId: `req-${String(i).padStart(8, '0')}x` })
    assert.equal(r.ok, true)
    await w.call('runs.stop', { runId: (r as { data: { runId: string } }).data.runId })
  }
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  assert.ok((await eventsOf(w, runId)).events.some(e => e.kind === 'confirmed'))
})

test('signed out while the mail was read: the run\'s events are not handed', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  turnOver(w)
  let release!: () => void
  w.holdMail(new Promise<void>(r => { release = r }))
  const pending = w.call('runs.events', { runId, after: 0, version: 1 })
  await new Promise(r => setImmediate(r))
  w.signIn({ userId: 'u2', generation: 1 })
  release()
  assert.deepEqual(await pending, REFUSED)
})

test('a draft that is no longer the person\'s to read closes as stale; ui.confirm pressed again at once asks nothing more', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  turnOver(w)
  const [confirm] = confirmOf((await eventsOf(w, runId)).events)
  w.tick(10_000)
  assert.equal((await w.call('ui.confirm', { runId, waitId: confirm.waitId }) as { data: { opened: boolean } }).data.opened, true)
  const doors = w.doorCalls.length
  const reads = w.mailReads.length
  assert.deepEqual(await w.call('ui.confirm', { runId, waitId: confirm.waitId }), { ok: true, data: { opened: false } })
  assert.equal(w.doorCalls.length, doors)
  assert.equal(w.mailReads.length, reads)
  w.mails.set(MAIL1, 'gone' as never)
  w.tick(10_000)
  const seen = await eventsOf(w, runId)
  assert.equal((seen.events.find(e => e.kind === 'cancelled') as { reason?: string } | undefined)?.reason, 'stale')
  assert.equal(seen.state, 'ended')
  assert.deepEqual(runEventsProblems(seen.events), [])
})

test('a draft made while a question is open is asked about once the turn is over; stopping drops drafts not yet asked about', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.mails.set(MAIL2, 'draft')
  const asked = w.ask('conv-1', QUESTION)
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  const ask = (await eventsOf(w, runId)).events.find(e => e.kind === 'ask') as Extract<RunEvent, { kind: 'ask' }>
  await w.call('runs.answer', { runId, waitId: ask.waitId, choice: ask.choices[0].id })
  await asked
  w.runs.cardShown('conv-1', mailCard(MAIL2))
  turnOver(w)
  let seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'ask', 'answered', 'confirm'])
  // Stopped: MAIL2 (waiting its turn) is never asked about; MAIL1's confirm closes from its mail only.
  await w.call('runs.stop', { runId })
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'ask', 'answered', 'confirm', 'run_stopped', 'confirmed'])
  assert.deepEqual(runEventsProblems(seen.events), [])
})

test('the consultation closed while a confirm is open: the failure waits for the mail\'s result, never closing it unread', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  turnOver(w)
  w.owners[0].closed()
  let seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'confirm'])
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'confirm', 'confirmed', 'run_failed'])
  assert.deepEqual(runEventsProblems(seen.events), [])
})

// The 12/23 run-through (gaps 21, 22): the screen stayed on 「AI がサイトを操作しています」 with its button gone, while the
// AI waited on the person in a consultation nobody could see, or after its turn was over.
test('the AI waits on the person in its consultation (a permission, a review): the run waits and says where to answer; working again, it runs', async () => {
  const w = world()
  const { runId } = await started(w)
  const title = w.owners.at(-1)!.title
  w.owners.at(-1)!.status({ state: 'working' })
  w.owners.at(-1)!.status({ state: 'needs-you', kind: 'approve' })
  let seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'waiting', 'not 「操作しています」 while the AI waits on the person')
  assert.equal((seen.events.at(-1) as { text?: string }).text, RUN_WORDS.waitsInChat(title))
  assert.match(RUN_WORDS.waitsInChat(title), /「AIへの相談」/)
  w.owners.at(-1)!.status({ state: 'working' })
  seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'running')
})

test('the turn\'s end is not heard, but the consultation says it is over: the run ends and says where the AI\'s words are', async () => {
  const w = world()
  const { runId } = await started(w)
  const owner = w.owners.at(-1)!
  // An idle tab before its first turn is not an end.
  owner.status({ state: 'idle' })
  w.runLater()
  assert.equal((await eventsOf(w, runId)).state, 'running')
  owner.status({ state: 'working' })
  owner.status({ state: 'unseen' })
  w.runLater()
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'ended')
  const end = seen.events.at(-1) as { kind: string; text: string }
  assert.deepEqual([end.kind, end.text], ['run_done', RUN_WORDS.doneIn(owner.title)])
  assert.deepEqual(runEventsProblems(seen.events), [])
})

test('a consultation that went on within the grace is not ended; a turn that ends while the AI waits on a review ends the run', async () => {
  const w = world()
  const { runId } = await started(w)
  const owner = w.owners.at(-1)!
  owner.status({ state: 'working' })
  owner.status({ state: 'idle' })
  owner.status({ state: 'working' })
  w.runLater()
  assert.equal((await eventsOf(w, runId)).state, 'running')
  owner.status({ state: 'needs-you', kind: 'review' })
  w.runs.turnEnded('conv-1')
  w.runLater()
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'ended', 'never left waiting with nothing to wait for on the screen')
  assert.equal((seen.events.at(-1) as { kind: string }).kind, 'run_done')
})

test('the consultation is over with a draft to send and the turn\'s end was not heard: its confirm opens, done once the person sent it, never stuck', async () => {
  const w = world()
  const { runId } = await started(w)
  const owner = w.owners.at(-1)!
  owner.status({ state: 'working' })
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  owner.status({ state: 'unseen' })
  w.runLater()
  assert.equal((await eventsOf(w, runId)).state, 'waiting')
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'ended')
  assert.equal((seen.events.at(-1) as { kind: string }).kind, 'run_done')
})

test('the AI asks a permission in the consultation after it made a draft: the run waits there, not 「操作しています」 nor for the mail', async () => {
  const w = world()
  const { runId } = await started(w)
  const owner = w.owners.at(-1)!
  owner.status({ state: 'working' })
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  owner.status({ state: 'needs-you', kind: 'approve' })
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  const seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'waiting')
  assert.equal((seen.events.at(-1) as { text?: string }).text, RUN_WORDS.waitsInChat(owner.title))
})

test('［答える］ (runs.open): the person\'s own run names its consultation for the frame; another plugin, account or a run not begun gets nothing', async () => {
  const w = world()
  const { runId } = await started(w)
  assert.deepEqual(await w.call('runs.open', { runId }), { ok: true, data: { opened: true, consultation: { id: 'conv-1' } } })
  // Pressed again at once: the person's chat is not taken again.
  assert.deepEqual(await w.call('runs.open', { runId }), { ok: true, data: { opened: false } })
  w.tick(10_000)
  assert.deepEqual(await w.call('runs.open', { runId }, { id: 'other-plugin', version: '1.0.0' }), REFUSED)
  w.signIn({ userId: 'u2', generation: 1 })
  assert.deepEqual(await w.call('runs.open', { runId }), REFUSED)
  w.signIn({ userId: 'u1', generation: 1 })
  // The door no longer lets this screen see the record: refused, nothing named.
  w.doorSees(false)
  assert.deepEqual(await w.call('runs.open', { runId }), REFUSED)
  w.doorSees(true)
  // A run whose consultation has not begun yet: nothing to open.
  const r = await w.call('runs.start', { recordId: 'deal-00000002', step: 'prepare_proposal', requestId: 'req-00000002' })
  const second = (r as { data: { runId: string } }).data.runId
  assert.deepEqual(await w.call('runs.open', { runId: second }), { ok: true, data: { opened: false } })
})

test('a run\'s start takes the person\'s press to the server\'s door (it decides, ui.app 3 on); the app\'s own checks never claim one', async () => {
  const w = world()
  const r = await w.runs.handle(CO, PLUGIN, 'runs.start', { recordId: DEAL, step: 'prepare_proposal', requestId: 'req-00000001' }, true)!
  assert.equal(r.ok, true, JSON.stringify(r))
  await w.runs.handle(CO, PLUGIN, 'runs.start', { recordId: 'deal-00000002', step: 'prepare_proposal', requestId: 'req-00000002' })!
  await w.call('runs.list', { recordId: DEAL })
  assert.deepEqual(w.doorMarks, [['runs.start', true], ['runs.start', false], ['runs.list', false]])
})

test('a run works alone until the person opens its consultation, and no longer once it ended', async () => {
  const w = world()
  const { runId } = await started(w)
  assert.equal(w.runs.worksAlone('conv-1'), true)
  assert.equal(w.runs.worksAlone('conv-other'), false)
  w.tick(60_000)
  assert.deepEqual(await w.call('runs.open', { runId }), { ok: true, data: { opened: true, consultation: { id: 'conv-1' } } })
  assert.equal(w.runs.worksAlone('conv-1'), false)

  const ended = world()
  await started(ended)
  ended.runs.turnEnded('conv-1')
  ended.runLater()
  assert.equal(ended.runs.worksAlone('conv-1'), false)
})

test('its turn over with a draft still waiting: the person who comes to the consultation is asked as usual', async () => {
  const w = world()
  const { runId } = await started(w)
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  assert.equal(w.runs.worksAlone('conv-1'), true)
  w.runs.turnEnded('conv-1')
  w.runLater()
  // The run itself still waits for the mail's result.
  assert.ok(!(await eventsOf(w, runId)).events.some(e => e.kind === 'run_done'))
  assert.equal(w.runs.worksAlone('conv-1'), false)
})

// The 12/24 run-through: the AI showed the deal's earlier mail draft before it asked, and wrote its own draft before its
// turn was over. The screen read 「waiting for the mail」, so it stopped showing the AI at work, and its question.
test('a draft the AI shows while it is still at work is asked about once its turn is over: until then it is at work, and its question reaches the screen', async () => {
  const w = world()
  const { runId } = await started(w)
  const owner = w.owners.at(-1)!
  owner.status({ state: 'working' })
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  assert.equal((await eventsOf(w, runId)).state, 'running')
  const asked = w.ask('conv-1', QUESTION)
  owner.status({ state: 'needs-you', kind: 'answer' })
  const ask = (await eventsOf(w, runId)).events.find(e => e.kind === 'ask') as Extract<RunEvent, { kind: 'ask' }>
  assert.ok(ask, 'the question is on the screen')
  await w.call('runs.answer', { runId, waitId: ask.waitId, choice: ask.choices[0].id })
  await asked
  owner.status({ state: 'working' })
  w.runs.toolEvent({ conversationId: 'conv-1', tool: 'Write', decision: 'auto-allowed', outcome: 'ok' })
  let seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'running')
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'ask', 'answered', 'activity'])
  // The state changes only after the turn's grace: the files it made have reached the server by then (the screen reads them on that change).
  w.runs.turnEnded('conv-1')
  assert.equal((await eventsOf(w, runId)).state, 'running')
  w.runLater()
  seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'waiting')
  assert.deepEqual(confirmOf(seen.events).map(c => c.ref.id), [MAIL1])
  assert.deepEqual(runEventsProblems(seen.events), [])
})

test('a turn that fails after it made a draft waits for that mail and says it failed; the step pressed again is the same run, no second draft', async () => {
  const w = world()
  const { runId } = await started(w)
  const owner = w.owners.at(-1)!
  owner.status({ state: 'working' })
  w.mails.set(MAIL1, 'draft')
  w.runs.cardShown('conv-1', mailCard(MAIL1))
  w.runs.cardShown('conv-1', mailCard(MAIL2))
  owner.status({ state: 'failed' })
  let seen = await eventsOf(w, runId)
  assert.equal(seen.state, 'waiting')
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'activity', 'confirm'])
  assert.equal((seen.events[1] as { text?: string }).text, RUN_WORDS.failed)
  const again = await w.call('runs.start', { recordId: DEAL, step: 'prepare_proposal', requestId: 'req-00000002' })
  assert.deepEqual(again, { ok: true, data: { runId, reused: true } })
  assert.equal(w.owners.length, 1, 'no second consultation')
  w.mails.set(MAIL1, 'sent')
  w.tick(10_000)
  seen = await eventsOf(w, runId)
  assert.deepEqual(seen.events.map(e => e.kind), ['run_started', 'activity', 'confirm', 'confirmed', 'run_failed'])
  assert.deepEqual(runEventsProblems(seen.events), [])
})

test('the screen is told a run\'s turn is over only after its made files were sent to the server', () => {
  assert.ok(DONE_GRACE_MS > AGENT_EVENTS_TURN_END_DELAY_MS)
})

test('a refused, failed or cut-off call never reads as done on the screen', async () => {
  const w = world()
  const { runId } = await started(w)
  // The agents' own reports, through the action log's tracker, into the run: the path a real call takes.
  const tracker = createToolEventTracker({ agent: 'claude-code', conversationId: 'conv-1' }, event => w.runs.toolEvent(event))
  const tool = 'mcp__acb_records__mail_draft_create'
  const answer = (text: string) => [{ type: 'text', text }]
  const refusal = answer(JSON.stringify({ error: 'Slack の許可が要ります。', code: 'SLACK_CONSENT_NEEDED' }))
  // Claude Code hands a refusal to PostToolUse, as MCP content (seen with the real CLI).
  recordToolEnd(tracker, { hook_event_name: 'PostToolUse', tool_use_id: 't1', tool_name: tool, tool_input: {}, tool_response: refusal })
  recordToolEnd(tracker, { hook_event_name: 'PostToolUseFailure', tool_use_id: 't2', tool_name: tool, tool_input: {}, error: 'boom' })
  recordCodexItem(tracker, 'item/completed', { id: 't3', type: 'mcpToolCall', server: 'acb_records', tool: 'mail_draft_create', status: 'completed', result: { content: refusal } } as never)
  tracker.start('t4', { tool, input: {} })
  tracker.close()
  recordToolEnd(tracker, { hook_event_name: 'PostToolUse', tool_use_id: 't5', tool_name: tool, tool_input: {}, tool_response: answer('{"id":"msg-1"}') })
  const texts = (await eventsOf(w, runId)).events.flatMap(e => e.kind === 'activity' ? [e.text] : [])
  assert.deepEqual(texts, ['できませんでした', 'できませんでした', 'できませんでした', 'メールの下書きを作りました'], 'the cut-off call says nothing')
})
