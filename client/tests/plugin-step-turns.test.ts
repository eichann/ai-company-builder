// A business plugin's step run as 「AI の番」 (plan C5, plugin-steps.md), the app's part: main
// claims the server's run of `<pluginId>__<step>`, reads the pinned procedure on this PC (the
// package C2 keeps, or the company Skill at the pinned tree), makes the first message from it and
// holds the step's tool ceiling for that consultation only; the record leaving the step's state is
// done. A fake company server answers the turns, the claim (with the pin), the step on the record.
import { test } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import path from 'path'
import { createAiTurnClaims, type AiTurnClaimsDeps } from '../electron/features/ai-turns/claims'
import { createProcedureReader } from '../electron/features/ai-turns/procedures'
import { createRecordsApi } from '../electron/records/api'
import { createRunRegistry } from '../electron/records/runs'
import { createPersonStepBinder, registerPluginStepsIpc } from '../electron/features/plugin-steps/ipc'
import { buildChatRequestBody, type ChatRequestSources } from '../src/features/chat/chatRequestBody'
import type { IpcRegistrar } from '../electron/ipc/registrar'
import { parsePluginStepsOn, parsePluginStepTurns, pluginRunStep, pluginTurnCandidate, pluginStepToolAccess, type PluginStepProcedurePin } from '../shared/ai-turn-steps/plugin'
import { goesOnWords, parseGoesOn } from '../shared/ai-turn-steps/goes-on'
import { AI_RUN_STEP_RE } from '../../shared/core/ai-runs'
import { stepRunNameProblems } from '../../shared/core/plugin-run-step-name'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const COMPANY = 'acme'
const DEAL = 'deal-0a1b2c3d4e5f'
const FP = 'a'.repeat(64)
const TREE = 'b'.repeat(40)
const PLUGIN_PIN = { source: 'plugin', pluginId: 'sample-sales', version: '0.1.0', fingerprint: FP }

test('a step the app would leave out is the one installing refuses: one length for the app, the server\'s run and the install', () => {
  const fits = 's'.repeat(37) // p__sss… = 40
  const over = 's'.repeat(38) // 41
  assert.equal(pluginRunStep('p', fits), `p__${fits}`)
  assert.ok(AI_RUN_STEP_RE.test(`p__${fits}`))
  assert.deepEqual(stepRunNameProblems({ id: 'p', steps: { [fits]: {} } }), [])
  assert.equal(pluginRunStep('p', over), null)
  assert.ok(!AI_RUN_STEP_RE.test(`p__${over}`))
  assert.equal(stepRunNameProblems({ id: 'p', steps: { [over]: {}, [fits]: {} } }).length, 1)
  // A queued turn of such a step is still left out (installed before this check), never run under a name the server refuses.
  assert.deepEqual(parsePluginStepTurns({ turns: [{ recordId: DEAL, version: 1, pluginId: 'p', step: over, label: 'x', start: 'ai_turn' }] }), [])
})

function fakeServer(opts: { pin?: unknown; tools?: string[] } = {}) {
  const record = { id: DEAL, type: 'deal', state: 'open', version: 4 }
  const calls: string[] = []
  const finished: unknown[] = []
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    calls.push(`${method} ${url.pathname}${method === 'POST' && body.step ? ` ${body.step}` : ''}`)
    const base = `/api/companies/${COMPANY}`
    if (url.pathname === `${base}/me/plugin-step-turns`) {
      return json(200, { data: { turns: [
        { recordId: DEAL, version: 4, pluginId: 'sample-sales', step: 'work', label: '案件を進める', start: 'ai_turn', tools: [], connectorRoles: [] },
        { recordId: 'deal-zzzzzzzz', version: 1, pluginId: 'Bad_Id', step: 'work', label: 'x', start: 'ai_turn' },
      ] } })
    }
    if (url.pathname === `${base}/ai-run-claims` && method === 'POST') {
      return json(201, { data: { run: { id: 'run-p1', generation: 1, procedure: { step: body.step, app: null, plugins: [], pin: opts.pin ?? PLUGIN_PIN } } } })
    }
    if (url.pathname === `${base}/me/plugin-steps/records/${DEAL}`) {
      return json(200, { data: { steps: [{
        pluginId: 'sample-sales', step: 'work', label: '案件を進める', start: 'ai_turn', procedure: 'steps/work.md',
        tools: opts.tools ?? ['records', 'plugin_operations'], connectorRoles: [], pin: opts.pin ?? PLUGIN_PIN,
      }] } })
    }
    if (url.pathname === `${base}/records/item/${DEAL}`) return json(200, { data: { record } })
    if (url.pathname === `${base}/ai-runs/run-p1/finish` && method === 'POST') { finished.push(body); return json(200, { data: {} }) }
    return json(404, { code: 'NOT_FOUND' })
  }) as typeof fetch
  return { record, calls, finished, fetch }
}

function claimsFor(server: ReturnType<typeof fakeServer>, over: Partial<AiTurnClaimsDeps> = {}) {
  const base = { baseUrl: () => 'https://acb.example', cookies: () => ['s=1'] }
  const runs = createRunRegistry()
  return createAiTurnClaims({
    ...base, records: createRecordsApi({ ...base, fetch: server.fetch, runOf: runs.runOf }), runs, deviceId: 'device-plugin-1',
    renewEveryMs: 3_600_000, fetch: server.fetch, agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => true,
    log: { warn: () => {} },
    readProcedure: async (_c, pin) => pin.source === 'plugin' ? `# 案件を進める ${pin.version}\n手順の本文` : '# 会社の手順\n',
    ...over,
  })
}

test('the turns: only well-formed plugin steps are listed; the claim runs <pluginId>__<step> with the pinned procedure', async () => {
  const server = fakeServer()
  const claims = claimsFor(server)
  const turns = await claims.pluginTurns(COMPANY)
  assert.deepEqual(turns.map(t => t.runStep), ['sample-sales__work'])
  const result = await claims.claim(COMPANY, DEAL, 4, 'conv-plugin-0001')
  assert.equal(result.claimed, true)
  assert.ok(result.claimed && result.message?.includes('手順の本文') && result.message.includes('0.1.0'), 'the first message carries the pinned version\'s procedure')
  assert.ok(server.calls.includes(`POST /api/companies/${COMPANY}/ai-run-claims sample-sales__work`))
  // No type action is run as a claim: the server's run is the claim.
  assert.equal(server.calls.filter(c => c.includes('/actions/')).length, 0)
})

test("the step's tools are the consultation's ceiling, for that consultation and step only", async () => {
  const server = fakeServer({ tools: ['records'] })
  const claims = claimsFor(server)
  await claims.pluginTurns(COMPANY)
  assert.equal((await claims.claim(COMPANY, DEAL, 4, 'conv-plugin-0002')).claimed, true)
  const ceiling = claims.pluginStepTools('conv-plugin-0002', 'sample-sales__work')
  assert.ok(ceiling)
  assert.equal(ceiling.allowsRecordTool('records_get'), true)
  assert.equal(ceiling.allowsRecordTool('deal__win'), true)
  // `records` only: no plugin operations (the server's pinned step narrowed them), no mail, no other type.
  assert.equal(ceiling.allowsRecordTool('sample-sales__update_deal'), false)
  assert.equal(ceiling.allowsRecordTool('mail_draft_create'), false)
  assert.equal(ceiling.allowsRecordTool('meeting__start_reading'), false)
  assert.deepEqual(ceiling.builtinTools, [])
  assert.equal(claims.pluginStepTools('conv-other-00001', 'sample-sales__work'), null)
  assert.equal(claims.pluginStepTools('conv-plugin-0002', 'sample-sales__other'), null)
})

test('the tool ceiling maps each declared tool and nothing else', () => {
  const all = pluginStepToolAccess({ pluginId: 'sample-sales', tools: ['plugin_operations', 'outbound_draft', 'files_read'] }, 'deal')
  assert.equal(all.allowsRecordTool('sample-sales__update_deal'), true)
  assert.equal(all.allowsRecordTool('other-plugin__update_deal'), false)
  assert.equal(all.allowsRecordTool('mail_draft_create'), true)
  assert.equal(all.allowsRecordTool('records_get'), false)
  assert.equal(all.allowsRecordTool('deal__win'), false)
  assert.deepEqual(all.builtinTools, ['Read', 'Glob', 'Grep'])
  assert.equal(parsePluginStepTurns({ turns: 'x' }), null)
})

test('a step that says what it may do offers exactly that; a step that says nothing keeps its own type', () => {
  const said = pluginStepToolAccess({ pluginId: 'sample-sales', tools: ['records'], actions: ['meeting.close', 'deal.note'], creates: ['task'] }, 'deal')
  assert.deepEqual(['deal__note', 'meeting__close', 'deal__win', 'records_create', 'decisions_record', 'records_get'].map(n => said.allowsRecordTool(n)), [true, true, false, true, false, true])
  assert.deepEqual(said.createTypes, ['task'])
  // A name may hold `__` itself; a decision has its own tool.
  assert.equal(pluginStepToolAccess({ pluginId: 'p', tools: ['records'] }, 'deal').allowsRecordTool('deal__set__next'), true)
  const decides = pluginStepToolAccess({ pluginId: 'p', tools: ['records'], creates: ['decision'] }, 'deal')
  assert.deepEqual(['records_create', 'decisions_record'].map(n => decides.allowsRecordTool(n)), [false, true])
  const long = `${'t'.repeat(40)}.${'a'.repeat(40)}`
  const read = { pluginId: 'p', step: 's', label: 'x', start: 'person', procedure: 'steps/s.md', tools: ['records'], connectorRoles: [], actions: [long], creates: [] }
  assert.deepEqual(parsePluginStepsOn({ steps: [read] })?.map(s => s.actions), [[long]])
  const none = pluginStepToolAccess({ pluginId: 'sample-sales', tools: ['records'], actions: [], creates: [] }, 'deal')
  assert.deepEqual(['deal__note', 'records_create', 'decisions_record'].map(n => none.allowsRecordTool(n)), [false, false, false])
  const silent = pluginStepToolAccess({ pluginId: 'sample-sales', tools: ['records'] }, 'deal')
  assert.deepEqual(['deal__note', 'meeting__close', 'records_create', 'decisions_record'].map(n => silent.allowsRecordTool(n)), [true, false, true, true])
  assert.equal('createTypes' in silent, false)
})

test('a procedure not on this PC gives the run back for later; nothing is sent to the AI', async () => {
  const server = fakeServer()
  const claims = claimsFor(server, { readProcedure: async () => null })
  await claims.pluginTurns(COMPANY)
  assert.deepEqual(await claims.claim(COMPANY, DEAL, 4, 'conv-plugin-0003'), { claimed: false, reason: 'unavailable' })
  assert.deepEqual(server.finished, [{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'PROCEDURE_NOT_HERE' } }])
  assert.equal(claims.pluginStepTools('conv-plugin-0003', 'sample-sales__work'), null)
})

test('the emergency stop: no server call at all', async () => {
  const server = fakeServer()
  const claims = claimsFor(server, { aiAllowed: () => false })
  await claims.pluginTurns(COMPANY)
  const before = server.calls.length
  assert.deepEqual(await claims.claim(COMPANY, DEAL, 4, 'conv-plugin-0004'), { claimed: false, reason: 'not-allowed' })
  assert.equal(server.calls.length, before)
})

test('a stop policy the server has not confirmed: a plugin step is not claimed and the server is not asked (owner decision 2026-11-09)', async () => {
  const server = fakeServer()
  const claims = claimsFor(server, { stopPolicyConfirmed: async () => false })
  await claims.pluginTurns(COMPANY)
  const before = server.calls.length
  assert.deepEqual(await claims.claim(COMPANY, DEAL, 4, 'conv-plugin-0009'), { claimed: false, reason: 'not-allowed' })
  assert.equal(server.calls.length, before)
  assert.equal(claims.pluginStepTools('conv-plugin-0009', 'sample-sales__work'), null)
})

test('settle: the record left the step\'s state → done; still there → tried again later', async () => {
  for (const moved of [true, false]) {
    const server = fakeServer()
    const claims = claimsFor(server)
    await claims.pluginTurns(COMPANY)
    await claims.claim(COMPANY, DEAL, 4, `conv-plugin-000${moved ? 5 : 6}`)
    if (moved) server.record.state = 'won'
    const settled = await claims.settle(COMPANY, DEAL)
    assert.equal(settled.outcome, moved ? 'done' : 'put-back')
    assert.deepEqual(server.finished, [moved ? { generation: 1, outcome: 'done' } : { generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } }])
  }
})

test('the procedure on this PC: the pinned package file only inside its folder; a company Skill from the pinned tree', async () => {
  const dir = makeTempDir('acb-procedures-')
  try {
    const folder = path.join(dir, 'sample-sales@0.1.0')
    mkdirSync(path.join(folder, 'steps'), { recursive: true })
    writeFileSync(path.join(folder, 'steps', 'work.md'), '# 0.1.0 の手順\n')
    writeFileSync(path.join(dir, 'secret.md'), 'outside')
    const gitCalls: string[][] = []
    const read = createProcedureReader({
      folderOf: (c, id, v) => (c === COMPANY && id === 'sample-sales' && v === '0.1.0' ? folder : null),
      git: async (_root, args) => { gitCalls.push(args); return '# 会社の手順（固定した版）\n' },
    })
    const pin = PLUGIN_PIN as PluginStepProcedurePin
    assert.equal(await read(COMPANY, pin, 'steps/work.md', null), '# 0.1.0 の手順\n')
    assert.equal(await read(COMPANY, pin, 'steps/../../secret.md', null), null)
    assert.equal(await read(COMPANY, pin, '../secret.md', null), null)
    // Another version (not the pinned one listed for this company) is not here.
    assert.equal(await read(COMPANY, { ...pin, version: '0.2.0' } as PluginStepProcedurePin, 'steps/work.md', null), null)
    const skill: PluginStepProcedurePin = { source: 'company_skill', skill: 'deal-proposal', fingerprint: TREE }
    assert.equal(await read(COMPANY, skill, 'steps/work.md', '/company'), '# 会社の手順（固定した版）\n')
    assert.deepEqual(gitCalls, [['cat-file', 'blob', `${TREE}:SKILL.md`]])
    assert.equal(await read(COMPANY, skill, 'steps/work.md', null), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the chat server refuses a plugin step whose ceiling main does not hold (never runs it unrestricted)', async () => {
  const { startChatServer } = await import('../electron/chat-server')
  const asked: string[] = []
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    pluginStepTools: (conversationId, step) => { asked.push(`${conversationId} ${step}`); return null },
  })
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], companyId: 'co', appSessionId: 'conv-plugin-0009', aiTurnStep: 'sample-sales__work' }),
    })
    assert.equal(res.status, 400)
    assert.equal((await res.json() as { code: string }).code, 'AI_TURN_NOT_SUPPORTED')
    assert.deepEqual(asked, ['conv-plugin-0009 sample-sales__work'])
  } finally {
    server.server.close()
  }
})

// A person's start (`start: person` steps on the record's card).
function personIpc(opts: { pin?: unknown; readProcedure?: (pin: PluginStepProcedurePin) => string | null } = {}) {
  const calls: string[] = []
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) } } as unknown as IpcRegistrar
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    if (url.pathname === `/api/companies/${COMPANY}/me/plugin-steps/records/${DEAL}`) {
      return json(200, { data: { steps: [
        { pluginId: 'sample-sales', step: 'work', label: '案件を進める', start: 'ai_turn', procedure: 'steps/work.md', tools: [], connectorRoles: [], pin: null },
        { pluginId: 'sample-sales', step: 'prepare', label: '提案書を用意する', start: 'person', procedure: 'steps/prepare.md', tools: ['records'], connectorRoles: [], pin: null },
      ] } })
    }
    if (url.pathname.endsWith('/sample-sales/prepare/start')) {
      return json(200, { data: { recordId: DEAL, version: 4, pluginId: 'sample-sales', step: 'prepare', label: '提案書を用意する', start: 'person', procedure: 'steps/prepare.md', tools: ['records'], connectorRoles: [], pin: opts.pin ?? { source: 'company_skill', skill: 'deal-proposal', fingerprint: TREE } } })
    }
    return json(404, { error: 'この手順はありません', code: 'PLUGIN_STEP_NOT_FOUND' })
  }) as typeof fetch
  const roots: string[] = []
  registerPluginStepsIpc(ipc, {
    baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch,
    readProcedure: async (_c, pin, _file, root) => { roots.push(String(root)); return opts.readProcedure ? opts.readProcedure(pin) : '# 会社の提案書の手順\n' },
    paths: { validate: (p: string) => { if (!p.startsWith('/company')) throw new Error('outside'); return p }, add: () => {}, rootOf: () => null },
  })
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender: { id: 1 } }, ...args)
  return { calls, invoke, roots }
}

test("a person's start: only person steps are offered; the consultation's message carries the pinned procedure", async () => {
  const h = personIpc()
  assert.deepEqual(await h.invoke('pluginSteps:onRecord', COMPANY, DEAL), [{ pluginId: 'sample-sales', step: 'prepare', label: '提案書を用意する' }])
  const r = await h.invoke('pluginSteps:start', COMPANY, DEAL, 'sample-sales', 'prepare', '/company') as { ok: boolean; message?: string; title?: string }
  assert.equal(r.ok, true)
  assert.ok(r.message?.includes('会社の提案書の手順') && r.message.includes(DEAL))
  assert.ok(r.title?.startsWith('提案書を用意する'))
  assert.deepEqual(h.roots, ['/company'])
})

test("a person's start: a company folder outside the allowed roots is refused before any server call; a procedure not here is said", async () => {
  const h = personIpc()
  assert.equal((await h.invoke('pluginSteps:start', COMPANY, DEAL, 'sample-sales', 'prepare', '/elsewhere') as { ok: boolean }).ok, false)
  assert.deepEqual(h.calls, [])
  const missing = personIpc({ readProcedure: () => null })
  const r = await missing.invoke('pluginSteps:start', COMPANY, DEAL, 'sample-sales', 'prepare', '/company') as { ok: boolean; error?: string }
  assert.equal(r.ok, false)
  assert.match(String(r.error), /まだこの PC にありません/)
})

test("a person step's consultation: its first request binds it on the server, and an unbound one is never run", async () => {
  const ref = <T>(current: T) => ({ current })
  const sources: ChatRequestSources = {
    authMode: ref('claude-code'), agentSession: ref(null), workingDirectory: ref('/w'), companyId: ref('c'), companyRootPath: ref('/w'),
    activeDepartment: ref(undefined), modelId: ref(undefined), effort: ref('medium'), promptSuggestions: () => true,
    appSessionId: ref('s1'), claudeSessionId: ref(null), pendingImages: ref([]), pendingFilePaths: ref([]), handoffRequest: ref(null),
    pluginStep: ref({ recordId: DEAL, pluginId: 'sample-sales', step: 'prepare' }),
  }
  assert.deepEqual(buildChatRequestBody(sources).pluginStep, { recordId: DEAL, pluginId: 'sample-sales', step: 'prepare' })
  assert.equal(buildChatRequestBody(sources).pluginStep, undefined)

  const { startChatServer } = await import('../electron/chat-server')
  const bound: string[] = []
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    bindPluginStep: async (companyId, conversationId, step) => { bound.push(`${companyId} ${conversationId} ${step.pluginId}__${step.step}`); return false },
  })
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], companyId: 'co', appSessionId: 'conv-person-0001', pluginStep: { recordId: DEAL, pluginId: 'sample-sales', step: 'prepare' } }),
    })
    assert.equal(res.status, 409)
    assert.equal((await res.json() as { code: string }).code, 'PLUGIN_STEP_NOT_BOUND')
    assert.deepEqual(bound, ['co conv-person-0001 sample-sales__prepare'])
  } finally {
    server.server.close()
  }
})

test('the binder posts the consultation and the step to the server and says whether it was bound', async () => {
  const sent: unknown[] = []
  const binder = createPersonStepBinder({
    baseUrl: () => 'https://acb.example', cookies: () => ['s=1'],
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) })
      return new Response('{}', { status: sent.length === 1 ? 200 : 409 })
    }) as typeof fetch,
  })
  const step = { recordId: DEAL, pluginId: 'sample-sales', step: 'prepare' }
  assert.equal(await binder(COMPANY, 'conv-person-0002', step), true)
  assert.equal(await binder(COMPANY, 'conv-person-0002', step), false)
  assert.deepEqual(sent[0], { path: `/api/companies/${COMPANY}/me/plugin-steps/consultations`, body: { conversationId: 'conv-person-0002', ...step } })
})

test('a turn the server says the member pressed is kept as pressed (only `true`); an answer without it, as an older server sends, parses as before', () => {
  const turn = { recordId: DEAL, version: 2, pluginId: 'p', step: 'work', label: '進める', start: 'ai_turn' }
  const [plain] = parsePluginStepTurns({ turns: [turn] }) ?? []
  assert.equal('pressed' in plain, false)
  assert.equal(pluginTurnCandidate(plain).pressed, undefined)
  const [pressed] = parsePluginStepTurns({ turns: [{ ...turn, pressed: true }] }) ?? []
  assert.equal(pluginTurnCandidate(pressed).pressed, true)
  const [said] = parsePluginStepTurns({ turns: [{ ...turn, pressed: 'yes' }] }) ?? []
  assert.equal('pressed' in said, false)
  assert.deepEqual({ ...pressed, pressed: undefined }, { ...plain, pressed: undefined })
})

// 「人に聞いて続ける」 (goes-on.ts); the claim, its answer and the settle against the server's own rules: server/tests/integration/run-questions.test.ts.
test('what came reaches the AI whole: an answer the app cannot read is counted, one that is no answer at all starts nothing', async () => {
  const a = { question: '前回は何がありましたか？', answer: '入口の段差', by: 'u2', byName: '森', heardFrom: null, heardFromName: null, at: '2026-12-26T03:00:00Z' }
  const words = (v: unknown) => goesOnWords(parseGoesOn(v)!)
  assert.match(words({ soFar: '案を作った', answers: [a], withheld: 0 }), /案を作った[^]*質問：前回は何がありましたか？\n森さんの答え（2026\/12\/26）：入口の段差/)
  assert.match(words({ soFar: null, answers: [{ ...a, heardFrom: { name: '原さん' }, heardFromName: '原さん' }] }), /森さんが原さんから聞いた答え/)
  assert.match(words({ soFar: null, answers: [{ ...a, question: null }, a], withheld: 1 }), /済ませたことは、ここには渡されていません[^]*ほかに 2 件の答え/)
  assert.match(words({ soFar: '案を作った', answers: [], unanswered: ['前回は何がありましたか？'] }), /もう一度聞かないで[^]*案を作った[^]*取り下げた質問：前回は何がありましたか？\n答え：なし/)
  assert.deepEqual([undefined, null, {}, { answers: 'x' }].map(parseGoesOn), [null, null, null, null])

  const server = fakeServer()
  const fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const r = await server.fetch(url, init)
    return String(url).endsWith('/ai-run-claims') ? new Response(JSON.stringify({ data: { ...(await r.json()).data, continues: { answers: 'x' } } }), { status: 200 }) : r
  }) as typeof globalThis.fetch
  const claims = claimsFor(server, { fetch })
  await claims.pluginTurns(COMPANY)
  assert.deepEqual(await claims.claim(COMPANY, DEAL, 4, 'conv-plugin-0900'), { claimed: false, reason: 'unavailable' })
  assert.deepEqual(server.finished, [{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'ANSWER_NOT_READABLE' } }])
})
