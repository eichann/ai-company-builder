/**
 * The life of a write run's cards as the person meets them (a write task run through `wireBrowserWork`, everything around
 * it a fake): when each card comes up and goes, how often it can be pressed, and what a press does when the run has
 * already ended. A fictional site only.
 *
 * The cards that hold the run: the plan's ［任せる］ (`approve`), ［書いてよい］／［書かない］ (`ask`), ［申請する］／［やめる］
 * (`press`). The ones a stopped or finished run leaves: the write in doubt, the operator's question, the login.
 *
 * Guards (each test fails when its guard is removed or inverted):
 * - a card is answered once, only by its own kind of press, and only on the run it belongs to; nothing is sent before it;
 * - a card's time is the shortest of the times that end it; past it, and after anything else that ends the run (the
 *   member's stop, the AI stop, the window, a changed setting, a sign-out), nothing is sent and a late press is refused;
 * - an answer on its way when the run is stopped sends nothing and does not bring the card back;
 * - "not known whether it was sent" never becomes "not sent" by a press, a lost answer or another write's state;
 * - another member, or the app started again, has none of it.
 */
import { BROWSER_WORK_CARD_WORDS as CARD } from '../shared/browser-frame-writes'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserContext } from '../electron/features/browser/context'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { wireBrowserWork } from '../electron/features/browser/work'
import { createWorkCards, doubtAskedAt, workCardView, type WorkCardShown } from '../electron/features/browser/work-cards'
import { readBrowserPageSnapshot, type BrowserBrowseSurface, type BrowserWorkHooks } from '../shared/browser-browse'
import { BROWSER_TRIAL_WORDS as TW, BROWSER_WORK_CARD_WORDS as CW, BROWSER_WORK_WORDS as W, workWordsForAi, type HeldPageWrite } from '../shared/browser-frame-writes'
import { BROWSER_STOP_ANSWER_WORDS as AW } from '../shared/browser-stop-answer'
import { BROWSER_WRITE_CARD_WORDS } from '../shared/browser-line-writes'
import type { WorkStopReason } from '../shared/browser-work-outcome'
import { BROWSER_FRAME_RUN_TIMES } from '../../shared/core/browser-run-budget'
import { BROWSER_PRESS_HOLD_MS } from '../../shared/core/browser-press'

const COMPANY = 'company-1'
const PLAN_HASH = `sha256:${'c'.repeat(64)}`
const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const MIN = 60_000

/** The three cards that hold a run until the person answers. */
type Kind = 'approve' | 'ask' | 'press'
const KINDS: readonly Kind[] = ['approve', 'ask', 'press']

/** A Skill of the fake server: its own site and frames run, so two can work at once. */
interface Skill { host: string; run: string; preview: string }
const SKILLS: Record<string, Skill> = {
  coupons: { host: 'shop.example.test', run: `bf_${'1'.repeat(32)}`, preview: `bo_${'1'.repeat(32)}` },
  tickets: { host: 'desk.example.test', run: `bf_${'2'.repeat(32)}`, preview: `bo_${'2'.repeat(32)}` },
}
const RUN = SKILLS.coupons.run

/** The frames run of an earlier request, whose write nobody knows the end of. */
const EARLIER_RUN = `bf_${'9'.repeat(32)}`

const PLAN = '{"do":"plan","summary":"クーポンを作ります","affects":"","values":[],"unread":[]}'
const SAVE = '{"do":"click","ref":1}'
const DONE = '{"do":"done","result":"作りました","unread":[]}'

type Answer = BrowserLinesAnswer
const ok = (value: unknown = {}): Answer => ({ kind: 'ok', value })
const LOST: Answer = { kind: 'no-answer' }
const refused = (code: string): Answer => ({ kind: 'refused', code } as Answer)

interface World {
  /** What the site answers to the write, with the number the approved frame names. */
  number?: string
  /** The card the run meets (a run without one: `none`). */
  card: Kind | 'none'
  /** How long a stopped card waits (default: the app's half hour). */
  decisionMs?: number
  /** The operator's answers, in order (default: what the card needs, then done). */
  answers?: string[]
  now?: () => number
  /** When the frames run ends, on the server's word (ISO; '' = not said). */
  runExpiresAt?: string
  /** How long the server lets the operator work. */
  operateMs?: number
  /** When the registered press ends, on the server's word. */
  pressExpiresAt?: () => string
  approve?: () => Promise<Answer>
  allowAdd?: () => Promise<Answer>
  register?: () => Promise<Answer>
  press?: () => Promise<Answer>
  confirm?: () => Promise<Answer>
  /** The run as the server holds it, when it is read again. */
  held?: () => Answer
  /** The site gives no answer to the write (it may have been taken). */
  noSiteAnswer?: true
  /** The server's start of the operator's run fails in a way nobody expects. */
  startThrows?: true
  /** Told before each call to the server, while the run waits for its answer. */
  onCall?: () => void
  /** An earlier request's write in doubt, which the server's start names for this run. */
  earlier?: true
  /** 催促 beside the request (none: the world knows nothing of them). */
  reminders?: Parameters<typeof wireBrowserWork>[0]['reminders']
  /** The server's id of the run made n-th for this Skill (default: always the Skill's own). */
  runId?: (skill: Skill, n: number, kind: 'run' | 'preview') => string
}

function world(o: World) {
  const calls: string[] = []
  const sent: string[] = []
  /** The windows a work was through with for certain (`finished`): one of them may be closed for a look. */
  const sure: string[] = []
  const told: string[] = []
  /** Told each step's material. */
  const heard: { material: (m: unknown) => void; send: (steps: { stopped(): boolean }) => void } = { material: () => {}, send: () => {} }
  const state = { member: 'u-1' as string | null, stopped: false, closed: false }
  const now = o.now ?? Date.now
  const context = createBrowserContext({ userId: () => state.member, aiSwitch: () => true })

  const surfaceOf = (host: string): BrowserBrowseSurface => {
    let hooks: BrowserWorkHooks | undefined
    const save: HeldPageWrite = {
      method: 'POST', url: `https://${host}/items`, contentType: 'application/json',
      // The ask's card: a field the run promised nothing of.
      body: { kind: 'text', text: o.card === 'ask' ? '{"title":"冬","memo":"x"}' : '{"title":"冬"}' },
      async send(steps) {
        heard.send(steps)
        if (!(await steps.ready())) return { sent: false, stage: 'ready' }
        if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
        sent.push(host)
        return o.noSiteAnswer ? { sent: true, answer: null } : { sent: true, answer: { status: 201, body: o.number ?? '{}', headers: [], bytes: new TextEncoder().encode(o.number ?? '{}') } }
      },
    }
    return {
      async enter(_stopped, h) { hooks = h; return true }, async leave() {}, finished() { sure.push(host) },
      async snapshot() {
        return readBrowserPageSnapshot(JSON.stringify({ address: `https://${host}/items/new`, title: '登録', text: '登録', truncated: false, elements: [{ ref: 1, role: 'button', name: '保存', logLabel: '保存' }] }), host)
      },
      async act(a) { if (a.do === 'click') await hooks?.holdWrite(save); return { outcome: 'ok' } },
      pageClean: () => true, closed: () => state.closed,
    }
  }
  const surfaces = new Map(Object.values(SKILLS).map(s => [s.host, surfaceOf(s.host)]))

  const made = new Map<string, number>()
  const idFor = (skill: Skill, kind: 'run' | 'preview') => {
    const n = (made.get(`${kind} ${skill.host}`) ?? 0) + 1
    made.set(`${kind} ${skill.host}`, n)
    return o.runId?.(skill, n, kind) ?? skill[kind]
  }
  const api = {
    async runStart(_c: string, body: { host: string }) {
      if (o.startThrows) throw new Error('unexpected')
      return ok({ runId: idFor(Object.values(SKILLS).find(s => s.host === body.host)!, 'preview'), leaseMs: 120_000, budget: 'skill', ...(o.operateMs !== undefined ? { operateMs: o.operateMs } : {}) })
    },
    async runContinue() { return ok() },
    async runFinish() { return ok() },
    async frameStart(_c: string, body: { skill: string; trial?: 1 }) {
      const skill = SKILLS[body.skill]
      const plan = o.card === 'approve'
      return ok({
        runId: idFor(skill, 'run'), state: plan ? 'waiting' : 'open', endReason: null, host: skill.host, source: 'skill', skill: body.skill, planHash: PLAN_HASH,
        needsApproval: plan, approval: plan ? null : 'pre_approved', createdAt: '', expiresAt: o.runExpiresAt ?? '', endedAt: null, writes: [], ...(o.earlier ? { doubts: [{ write: 9, runId: EARLIER_RUN, confirmableAt: new Date(T0).toISOString(), frame: { method: 'POST', path: '/items', query: null } }] } : {}), ...(body.trial ? { trial: true } : {}), approvalToken: plan ? 'f'.repeat(64) : null, afterRead: [], neverRead: [],
        frames: [{ frame: 1, method: 'POST', path: '/items', fields: {}, max: 1, used: 0, left: 1, body: ['title'], ...(o.number ? { receipt: { label: '受付番号', number: 'R-{n}' } } : {}), ...(o.card === 'press' ? { confirm: 'person', show: {} } : {}), ...(o.card === 'ask' || o.card === 'press' ? { bind: { title: '名前' } } : {}) }],
      })
    },
    async framePromise() { return ok({ made: true }) },
    async framePromiseAdd() { calls.push('allowAdd'); return o.allowAdd?.() ?? ok({ added: 1 }) },
    async frameApprove(_c: string, run: string) { calls.push(`approve ${run}`); return o.approve?.() ?? ok() },
    async framePressRegister() { calls.push('register'); return o.register?.() ?? ok({ press: 3, pressToken: 'e'.repeat(64), expiresAt: o.pressExpiresAt?.() ?? new Date(now() + 20 * MIN).toISOString() }) },
    async framePress(_c: string, run: string) { calls.push(`press ${run}`); return o.press?.() ?? ok({ press: 3, expiresAt: '' }) },
    async framePermit(_c: string, _r: string, body: { frame: number }) { calls.push('permit'); return ok({ write: 1, frame: body.frame, permittedAt: new Date(now()).toISOString(), validMs: 5000 }) },
    async frameReport() { return ok() },
    async frameGet() { return o.held?.() ?? LOST },
    async frameConfirm() { calls.push('confirm'); return o.confirm?.() ?? ok() },
    async frameEnd() { return ok() },
  }
  const answers = o.answers ?? [...(o.card === 'approve' ? [PLAN] : []), SAVE, DONE]
  const asked = new Map<string, number>()
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return { ok: true, cli: { path: '/bin/operator', pathDirs: [] } } },
    async step(job) {
      // Each request has its own answers, so two can work at once.
      const { request } = job.material as { request: string }
      heard.material(job.material)
      const n = asked.get(request) ?? 0
      asked.set(request, n + 1)
      return { ok: true, text: answers[n % answers.length] }
    },
  }
  const wire = () => wireBrowserWork({
    aiSwitch: () => true, userId: () => state.member, context, stopped: () => state.stopped,
    window: (_c, host) => surfaces.get(host) ?? null, reader: () => ({ async read() { return { status: 404, body: '' } }, closed: () => false }), registered: () => true,
    api: new Proxy(api, { get: (all, name) => { o.onCall?.(); return Reflect.get(all, name) } }) as never, operator: () => operator, cliPath: () => '/bin/operator', parentEnv: () => ({}), now, writeStartMs: 1, pressGapMs: 1, ...(o.reminders ? { reminders: o.reminders } : {}), log: { info() {} }, onWaiting: c => told.push(c), ...(o.decisionMs ? { decisionMs: o.decisionMs } : {}),
  })
  return { calls, sent, sure, told, heard, state, context, wire, wiring: wire() }
}

type Wiring = ReturnType<typeof world>['wiring']
const pause = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))
async function until(what: string, seen: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000; i++) { if (seen()) return; await pause(2) }
  assert.fail(`never came: ${what}`)
}
/** A request of the consultation: its words when over, and the member's stop. */
function request(w: ReturnType<typeof world>, over: { skill?: string | null; site?: string; task?: string; conversationId?: string; decision?: string; trial?: true; remind?: string; onCard?: (id: string) => void } = {}) {
  const turn = new AbortController()
  const skill = over.skill === undefined ? 'coupons' : over.skill
  const words = w.wiring.work({
    companyId: COMPANY, conversationId: over.conversationId ?? 'conv-1', companyRoot: null, site: over.site ?? SKILLS[skill ?? 'coupons'].host, task: over.task ?? `${skill ?? '品物'} を1つ作って`, skill, items: [], values: [{ label: '名前', value: '冬' }],
    ...(over.decision ? { decision: over.decision } : {}), ...(over.trial ? { trial: true } : {}), ...(over.remind ? { remind: { record: over.remind, title: '見本', steps: [] } } : {}), signal: turn.signal, onCard: over.onCard ?? (() => {}),
  }).then(r => r.words)
  return { words, stop: () => turn.abort() }
}
/** The number of the question on the card now, as its buttons send it. */
const askSeq = (wiring: Wiring, run: string) => { const c = wiring.card(COMPANY, run); return c?.ok ? c.view.ask?.seq : undefined }
/** The run's words, which must come by themselves: a card that waits on is let go with 「いいえ」, and the test fails. */
async function endsItself(w: ReturnType<typeof world>, words: Promise<string>, what: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = await Promise.race([words.then(() => false), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), 5_000) })])
  clearTimeout(timer)
  if (late) { w.wiring.cancel(COMPANY, RUN); w.wiring.allow(COMPANY, RUN, askSeq(w.wiring, RUN), false); await w.wiring.press(COMPANY, RUN, 3, false) }
  const said = await words
  assert.equal(late, false, `${what}: the card waited on`)
  return said
}
const waitingKinds = (wiring: Wiring) => wiring.waiting(COMPANY).map(c => c.kind)
const cardUp = (w: ReturnType<typeof world>, kind: Kind) => until(`the ${kind} card`, () => waitingKinds(w.wiring).includes(kind))
const view = (wiring: Wiring, run = RUN) => { const c = wiring.card(COMPANY, run); assert.ok(c?.ok, 'the card is there'); return c.view }
/** The person's 「はい」 on each card, as its button sends it. */
const yes: Record<Kind, (wiring: Wiring, run?: string) => ReturnType<Wiring['approve']>> = {
  approve: (wiring, run = RUN) => wiring.approve(COMPANY, run, PLAN_HASH),
  ask: async (wiring, run = RUN) => wiring.allow(COMPANY, run, askSeq(wiring, run), true),
  press: (wiring, run = RUN) => wiring.press(COMPANY, run, 3, true),
}
/** Every press there is on a run's card, none of which it waits for now: refused, or (`null`) not a card here. */
async function nothingToPress(wiring: Wiring, expected: 'refused' | 'unknown', run = RUN) {
  for (const answer of [
    await wiring.approve(COMPANY, run, PLAN_HASH), wiring.allow(COMPANY, run, askSeq(wiring, run), true), wiring.allow(COMPANY, run, askSeq(wiring, run), false),
    await wiring.press(COMPANY, run, 3, true), await wiring.press(COMPANY, run, 3, false), await wiring.confirm(COMPANY, run, 'not_done'), await wiring.confirm(COMPANY, run, 'done'),
  ]) assert.equal(answer === null ? 'unknown' : answer.ok ? 'taken' : 'refused', expected)
}
// The `ask` and `press` cards wait with the page's write held: stopped there, the app knows nothing reached the site.
const stopped = (why: WorkStopReason, card: Kind = 'approve') => workWordsForAi({ kind: 'stopped', why, ...(card === 'approve' ? {} : { nothingReached: true as const }) }, [], [], [], false, [], { now: ['見る'], later: [] })

test('each card comes up, is listed as what it is, takes only its own press, once, and is gone: one write leaves, after the press', async () => {
  for (const kind of KINDS) {
    const w = world({ card: kind })
    await nothingToPress(w.wiring, 'unknown')
    const { words } = request(w)
    await cardUp(w, kind)
    assert.deepEqual(waitingKinds(w.wiring), [kind])
    assert.deepEqual([w.sent, w.calls.includes('permit')], [[], false], `${kind}: nothing before the press`)
    // The other cards' presses are not this one's.
    for (const other of KINDS.filter(k => k !== kind)) assert.equal((await yes[other](w.wiring))?.ok, false, `${other} on the ${kind} card`)
    assert.equal((await w.wiring.confirm(COMPANY, RUN, 'done'))?.ok, false)
    if (kind !== 'approve') { w.wiring.cancel(COMPANY, RUN); assert.deepEqual(waitingKinds(w.wiring), [kind], `［やめる］ of the plan is not the ${kind} card's`) }
    assert.deepEqual([w.sent, waitingKinds(w.wiring)], [[], [kind]])

    assert.equal((await yes[kind](w.wiring))?.ok, true)
    await words
    assert.deepEqual(w.sent, [SKILLS.coupons.host], kind)
    assert.deepEqual(w.wiring.waiting(COMPANY), [])
    assert.deepEqual(w.told, [COMPANY, COMPANY], `${kind}: the window is told as it comes and as it goes`)
    const after = view(w.wiring)
    assert.deepEqual([after.phase, after.ask, after.press, after.cancellable, after.contentHash], ['finished', undefined, undefined, undefined, null])
    await nothingToPress(w.wiring, 'refused')
    assert.deepEqual(w.sent, [SKILLS.coupons.host], `${kind}: nothing sent again`)
  }
})

test('［申請する］ waits while what an earlier try’s 催促 left at the record is not known to be gone; pressed again, it goes', async () => {
  let waits: string | null = '前の催促を確かめられません'
  const w = world({ card: 'press', reminders: { prepare: async () => null, clearWaiting: async () => waits } })
  const { words } = request(w, { remind: 'r1' })
  await cardUp(w, 'press')
  assert.deepEqual(await w.wiring.press(COMPANY, RUN, 3, true), { ok: false, message: waits })
  assert.deepEqual([w.sent, waitingKinds(w.wiring)], [[], ['press']], 'nothing left, and the card stays')
  waits = null
  assert.equal((await w.wiring.press(COMPANY, RUN, 3, true))?.ok, true)
  await words
  assert.deepEqual(w.sent, [SKILLS.coupons.host])
})

test('a send the server says was made before: the one card asks to send it again, with when and who; an answer without that shows no card', async () => {
  const again = { at: '2026-12-01T03:00:00.000Z', by: '佐藤', unsure: false, later: false, count: 1 }
  const answers = (second: object) => {
    let n = 0
    return async () => (n++ === 0 ? refused('BROWSER_ALREADY_SENT') : ok({ press: 3, pressToken: 'e'.repeat(64), expiresAt: new Date(Date.now() + 20 * MIN).toISOString(), ...second }))
  }
  const w = world({ card: 'press', register: answers({ resend: again }) })
  const { words } = request(w)
  await cardUp(w, 'press')
  const press = view(w.wiring).press
  assert.deepEqual([press?.sent, press?.verb], [again, CARD.resendVerb])
  await yes.press(w.wiring)
  await words
  assert.deepEqual(w.sent, [SKILLS.coupons.host])

  const bare = world({ card: 'press', register: answers({}) })
  await request(bare).words
  assert.deepEqual([bare.told, bare.sent], [[], []])
})

test('a press out of its shape answers nothing: the card waits on', async () => {
  const odd = [undefined, null, 'true', 1, {}]
  for (const kind of KINDS) {
    const w = world({ card: kind })
    const { words } = request(w)
    await cardUp(w, kind)
    for (const v of odd) {
      const a = kind === 'approve' ? await w.wiring.approve(COMPANY, RUN, v) : kind === 'ask' ? w.wiring.allow(COMPANY, RUN, askSeq(w.wiring, RUN), v) : await w.wiring.press(COMPANY, RUN, 3, v)
      assert.equal(a?.ok, false, `${kind} ${String(v)}`)
    }
    if (kind === 'press') for (const seq of [2, 4, '3', undefined]) assert.equal((await w.wiring.press(COMPANY, RUN, seq, true))?.ok, false, `seq ${String(seq)}`)
    assert.deepEqual(waitingKinds(w.wiring), [kind])
    await yes[kind](w.wiring)
    await words
    assert.equal(w.sent.length, 1)
  }
})

test('a card\'s time is the shortest of the times that end it', async () => {
  const iso = (ms: number) => new Date(T0 + ms).toISOString()
  const cases: Array<[string, Kind, Partial<World>, number]> = [
    ['the plan: as long as the server keeps the run waiting', 'approve', {}, BROWSER_FRAME_RUN_TIMES.approveSkill],
    ['an ask: ten minutes', 'ask', { runExpiresAt: iso(40 * MIN), operateMs: 30 * MIN }, 10 * MIN],
    ['an ask: the run\'s end', 'ask', { runExpiresAt: iso(3 * MIN), operateMs: 5 * MIN }, 3 * MIN],
    ['an ask: the operator\'s time', 'ask', { runExpiresAt: iso(40 * MIN), operateMs: 2 * MIN }, 2 * MIN],
    ['a press: the time it is held', 'press', { runExpiresAt: iso(40 * MIN), operateMs: 30 * MIN }, BROWSER_PRESS_HOLD_MS],
    ['a press: the server\'s own time for it', 'press', { runExpiresAt: iso(40 * MIN), pressExpiresAt: () => iso(MIN) }, MIN],
    ['a press: the run\'s end', 'press', { runExpiresAt: iso(3 * MIN), operateMs: 5 * MIN }, 3 * MIN],
    ['a press: the operator\'s time', 'press', { runExpiresAt: iso(40 * MIN), operateMs: 2 * MIN }, 2 * MIN],
  ]
  for (const [what, kind, over, ms] of cases) {
    const w = world({ card: kind, now: () => T0, ...over })
    const { words, stop } = request(w)
    await cardUp(w, kind)
    assert.deepEqual(w.wiring.waiting(COMPANY).map(c => [c.since, c.until]), [[iso(0), iso(ms)]], what)
    stop()
    await endsItself(w, words, what)
    assert.deepEqual(w.sent, [], what)
  }
})

test('past its time a card sends nothing: it goes by itself, and a late press is refused', async () => {
  let t = T0
  const soon = 40
  const at = new Date(T0 + soon).toISOString()
  const late: Record<Kind, Partial<World>> = { approve: {}, ask: { runExpiresAt: at }, press: { pressExpiresAt: () => at } }
  for (const kind of KINDS) {
    t = T0
    const w = world({ card: kind, now: () => t, ...late[kind] })
    // The plan's time counts from when the run was asked for: here almost all of it went before the card came up.
    const { words } = request(w, kind === 'approve' ? { onCard: () => { t = T0 + BROWSER_FRAME_RUN_TIMES.approveSkill - soon } } : {})
    await cardUp(w, kind)
    const said = await endsItself(w, words, kind)
    if (kind === 'approve') assert.equal(said, stopped('not-approved'))
    assert.deepEqual(w.calls.filter(c => /^(approve|allowAdd|press)/.test(c)), [], `${kind}: no answer is told for the person`)
    assert.deepEqual([w.sent, w.calls.includes('permit'), w.wiring.waiting(COMPANY)], [[], false, []], kind)
    await nothingToPress(w.wiring, 'refused')
  }
})

test('a card whose time is over is off the list even before its own clock rings', async () => {
  let t = T0
  const w = world({ card: 'press', now: () => t })
  const { words, stop } = request(w)
  await cardUp(w, 'press')
  t = Date.parse(w.wiring.waiting(COMPANY)[0].until!)
  assert.deepEqual(w.wiring.waiting(COMPANY), [])
  stop()
  await words
})

test('whatever ends the run while a card waits, nothing is sent, the card goes and a late press is refused', async () => {
  const ends: Array<[string, (w: ReturnType<typeof world>, stop: () => void) => void, WorkStopReason]> = [
    ['the member\'s stop', (_w, stop) => stop(), 'stop-button'],
    ['the AI stop', w => { w.state.stopped = true }, 'ai-stopped'],
  ]
  for (const kind of KINDS) for (const [what, end, why] of ends) {
    const w = world({ card: kind })
    const { words, stop } = request(w)
    await cardUp(w, kind)
    end(w, stop)
    assert.equal(await endsItself(w, words, `${kind}, ${what}`), stopped(why, kind), `${kind}, ${what}`)
    assert.deepEqual([w.sent, w.calls.includes('permit'), w.wiring.waiting(COMPANY)], [[], false, []], `${kind}, ${what}`)
    // The end of the wait is never told to the server as the person's 「はい」.
    assert.deepEqual(w.calls.filter(c => /^(approve|allowAdd|press)/.test(c)), [], `${kind}, ${what}`)
    await nothingToPress(w.wiring, 'refused')
  }
})

test('the site\'s window closed or a setting changed while a card waits: the press is heard, and still sends nothing', async () => {
  const ends: Array<[string, (w: ReturnType<typeof world>) => void, WorkStopReason]> = [
    ['the window', w => { w.state.closed = true }, 'window-closed'],
    ['a setting', w => { w.context.advance() }, 'context-changed'],
  ]
  for (const kind of KINDS) for (const [what, end, why] of ends) {
    const w = world({ card: kind })
    const { words } = request(w)
    await cardUp(w, kind)
    end(w)
    await yes[kind](w.wiring)
    assert.equal(await words, stopped(why, kind), `${kind}, ${what}`)
    assert.deepEqual([w.sent, w.calls.includes('permit'), w.wiring.waiting(COMPANY)], [[], false, []], `${kind}, ${what}`)
    await nothingToPress(w.wiring, 'refused')
  }
})

test('the run stopped before its card is up: the card never waits', async () => {
  // Stopped as the plan's card is put into the reply, and as the server answers the press's registration.
  const plan = world({ card: 'approve' })
  const r = request(plan, { onCard: () => r.stop() })
  assert.equal(await endsItself(plan, r.words, 'the plan'), stopped('stop-button'))
  let end = () => {}
  const press = world({ card: 'press', register: async () => { end(); return ok({ press: 3, pressToken: 'e'.repeat(64), expiresAt: new Date(Date.now() + MIN).toISOString() }) } })
  const p = request(press)
  end = p.stop
  await p.words
  assert.deepEqual(press.told, [], 'no card came up')
  for (const w of [plan, press]) {
    assert.deepEqual([w.sent, w.wiring.waiting(COMPANY)], [[], []])
    await nothingToPress(w.wiring, 'refused')
  }
})

test('an answer on its way when the run is stopped sends nothing, and the card stays as the stop left it', async () => {
  for (const kind of KINDS) {
    let release: () => void = () => {}
    const slow = () => new Promise<Answer>(resolve => { release = () => resolve(ok({ press: 3, expiresAt: '' })) })
    const w = world({ card: kind, approve: slow, allowAdd: slow, press: slow })
    const { words, stop } = request(w)
    await cardUp(w, kind)
    const pressing = yes[kind](w.wiring)
    await until('the answer on its way', () => w.calls.some(c => c.startsWith(kind === 'ask' ? 'allowAdd' : kind)))
    stop()
    // The plan's and the press's wait end with the stop; an ask's answer was already given (its card is gone).
    if (kind !== 'ask') assert.equal(await words, stopped('stop-button', kind), kind)
    release()
    const answer = await pressing
    await words
    if (kind === 'press') assert.deepEqual(answer, { ok: false, message: CW.pressGone })
    assert.equal(view(w.wiring).phase, kind === 'approve' ? 'failed' : 'finished', kind)
    assert.deepEqual([w.sent, w.calls.includes('permit'), w.wiring.waiting(COMPANY)], [[], false, []], kind)
    await nothingToPress(w.wiring, 'refused')
  }
})

test('the one-time value of ［任せる］ is kept nowhere once the card was answered or let go', async (t) => {
  const token = 'f'.repeat(64)
  // Whatever the app keeps by a key, it keeps in a map: every value put in one meanwhile is looked through.
  const kept: unknown[] = []
  const set = Map.prototype.set
  t.after(() => { Map.prototype.set = set })
  Map.prototype.set = function (k: unknown, v: unknown) { if (v !== null && typeof v === 'object') kept.push(v); return set.call(this, k, v) }
  const holds = () => kept.some(v => { try { return JSON.stringify(v)?.includes(token) } catch { return false } })
  for (const answer of ['approve', 'cancel'] as const) {
    kept.length = 0
    const w = world({ card: 'approve' })
    const { words } = request(w)
    await cardUp(w, 'approve')
    assert.equal(holds(), true, 'the card has it while it waits')
    if (answer === 'approve') await yes.approve(w.wiring)
    else w.wiring.cancel(COMPANY, RUN)
    await words
    assert.equal(holds(), false, answer)
  }
})

test('a run that broke off in a way nobody expected leaves a failed card, never one still working', async () => {
  const w = world({ card: 'none', startThrows: true })
  await assert.rejects(request(w).words, /unexpected/)
  assert.deepEqual([view(w.wiring).phase, w.sent, w.wiring.waiting(COMPANY)], ['failed', [], []])
  await nothingToPress(w.wiring, 'refused')
})

test('two windows press the same card: the server is asked once, both see the card as it then stands', async () => {
  let release: () => void = () => {}
  const w = world({ card: 'press', press: () => new Promise(resolve => { release = () => resolve(ok({ press: 3, expiresAt: '' })) }) })
  const { words } = request(w)
  await cardUp(w, 'press')
  const first = yes.press(w.wiring)
  // The other window presses ［やめる］ on the same card meanwhile: the first press stands.
  const second = w.wiring.press(COMPANY, RUN, 3, false)
  await pause()
  release()
  for (const a of [await first, await second]) assert.deepEqual([a?.ok, a?.ok && a.view.press], [true, undefined])
  await words
  assert.deepEqual([w.calls.filter(c => c.startsWith('press')), w.sent.length], [[`press ${RUN}`], 1])
})

test('the server does not take the person\'s answer: nothing is sent, and the person is told', async () => {
  // The press: refused is not asked again; lost is, three times in all.
  for (const [answer, times] of [[refused('BROWSER_PRESS_GONE'), 1], [LOST, 3]] as const) {
    const w = world({ card: 'press', press: async () => answer })
    const { words } = request(w)
    await cardUp(w, 'press')
    assert.deepEqual(await yes.press(w.wiring), { ok: false, message: CW.pressFailed })
    await words
    assert.deepEqual([w.calls.filter(c => c.startsWith('press')).length, w.sent, w.wiring.waiting(COMPANY)], [times, [], []])
  }
  // The registration itself: no card comes up.
  for (const register of [async () => refused('X'), async () => LOST, async () => ok({ press: 3 }), async () => { throw new Error('gone') }]) {
    const w = world({ card: 'press', register })
    await request(w).words
    assert.deepEqual([w.told, w.sent], [[], []])
  }
  // The ask's 「書いてよい」.
  for (const allowAdd of [async () => refused('X'), async () => LOST]) {
    const w = world({ card: 'ask', allowAdd })
    const { words } = request(w)
    await cardUp(w, 'ask')
    await yes.ask(w.wiring)
    await words
    assert.deepEqual([w.sent, w.calls.includes('permit')], [[], false])
  }
  // The plan's ［任せる］ refused: the card says why, once, and the run is over.
  const plan = world({ card: 'approve', approve: async () => refused('BROWSER_AI_STOPPED') })
  const { words } = request(plan)
  await cardUp(plan, 'approve')
  const pressed = await yes.approve(plan.wiring)
  assert.deepEqual(pressed?.ok && [pressed.view.phase, pressed.view.message], ['failed', W.stopped])
  assert.equal(await words, stopped('not-approved'))
  assert.deepEqual([plan.sent, plan.calls.includes('permit')], [[], false])
  await nothingToPress(plan.wiring, 'refused')
  // Lost: the card waits on, and the same press again is asked again.
  let n = 0
  const lost = world({ card: 'approve', approve: async () => (++n === 1 ? LOST : ok()) })
  const again = request(lost)
  await cardUp(lost, 'approve')
  await yes.approve(lost.wiring)
  assert.deepEqual([waitingKinds(lost.wiring), view(lost.wiring).phase], [['approve'], 'ready'])
  await yes.approve(lost.wiring)
  await again.words
  assert.equal(lost.sent.length, 1)
})

test('two runs at once: a press goes to the run it names, also when both cards show the same number', async () => {
  for (const kind of KINDS) {
    const w = world({ card: kind })
    const one = request(w)
    await cardUp(w, kind)
    const two = request(w, { skill: 'tickets', conversationId: 'conv-2' })
    await until('both cards', () => w.wiring.waiting(COMPANY).length === 2)
    // The oldest first, each with its own site and consultation.
    assert.deepEqual(w.wiring.waiting(COMPANY).map(c => c.host), [SKILLS.coupons.host, SKILLS.tickets.host])
    assert.deepEqual([w.wiring.placeOf(COMPANY, RUN), w.wiring.placeOf(COMPANY, SKILLS.tickets.run)], [{ conversationId: 'conv-1' }, { conversationId: 'conv-2' }])
    await yes[kind](w.wiring, SKILLS.tickets.run)
    await two.words
    assert.deepEqual([w.sent, w.wiring.waiting(COMPANY).map(c => c.cardId)], [[SKILLS.tickets.host], [RUN]], kind)
    await yes[kind](w.wiring)
    await one.words
    assert.deepEqual(w.sent, [SKILLS.tickets.host, SKILLS.coupons.host])
  }
})

test('another member, another company or the app started again has none of the card; signed out, nothing is sent', async () => {
  for (const kind of KINDS) {
    const w = world({ card: kind })
    const { words, stop } = request(w)
    await cardUp(w, kind)
    const none = async (wiring: Wiring) => {
      assert.deepEqual([wiring.card(COMPANY, RUN), wiring.placeOf(COMPANY, RUN), wiring.cancel(COMPANY, RUN), wiring.waiting(COMPANY)], [null, null, null, []])
      await nothingToPress(wiring, 'unknown')
    }
    assert.deepEqual([w.wiring.card('company-2', RUN), w.wiring.placeOf('company-2', RUN), w.wiring.waiting('company-2')], [null, null, []])
    // The cards are this app run's memory only: started again, there is none to press.
    await none(w.wire())
    for (const member of ['u-2', null]) { w.state.member = member; await none(w.wiring) }
    // Signed out and back in: the cards went with the sign-out.
    w.wiring.clear()
    w.state.member = 'u-1'
    await none(w.wiring)
    stop()
    await words
    assert.deepEqual(w.sent, [], kind)
  }
})

test('signed out while the run waits for the server, at any of its calls: nothing of it is left once signed in again, also as the same member', async () => {
  const cases: Array<[string, Partial<World>]> = [...KINDS.map((k): [string, Partial<World>] => [k, { card: k }]),
    ['a question', { answers: [ASKS] }], ['a login', { answers: [LOGIN] }], ['a preview that asks', { card: 'approve', answers: [ASKS] }], ['a write in doubt', { noSiteAnswer: true }], ['an earlier one', { earlier: true }]]
  for (const [what, over] of cases) {
    let calls = 0
    for (let at = 1; calls === at - 1; at++) {
      calls = 0
      const w: ReturnType<typeof world> = world({ card: 'none', ...over, onCall: () => {
        if (++calls !== at) return
        // …and signed in again at once, as the same member: nobody can tell the old run by who it is of.
        w.context.advance()
        w.wiring.clear()
      } })
      const { words, stop } = request(w)
      if (!await Promise.race([words.then(() => true), pause(30)])) { for (const kind of KINDS) await yes[kind](w.wiring); await w.wiring.confirm(COMPANY, RUN, 'not_done'); await pause(30) }
      stop()
      await words
      calls = Math.min(calls, at)
      if (calls === at) assert.deepEqual([w.wiring.waiting(COMPANY), w.wiring.card(COMPANY, RUN), w.wiring.previewCard('u-1', COMPANY, SKILLS.coupons.preview)], [[], null, undefined], `${what}, call ${at}`)
    }
    assert.ok(calls >= 5, `${what}: ${calls}`)
  }
})

const DOUBT_LINE = 'POST /items'
/** A run whose write got no answer from the site: its card offers ［済んでいた］／［されていなかった］. */
async function inDoubt(over: Partial<World> = {}) {
  const w = world({ card: 'none', noSiteAnswer: true, now: () => T0 + MIN, ...over })
  assert.equal(await request(w).words, workWordsForAi({ kind: 'unknown' }, [], [], [], false, [], { now: ['見る'], later: ['済んでいた', 'されていなかった'] }))
  assert.deepEqual([view(w.wiring).result?.outcome, view(w.wiring).result?.unknown, view(w.wiring).result?.notDone], ['unknown', [DOUBT_LINE], []])
  return w
}

test('not known whether a write was sent stays so until the person or the server settles it: never by a press that is lost, refused, or about something else', async () => {
  const stillUnknown = (w: ReturnType<typeof world>) => {
    const r = view(w.wiring).result
    assert.deepEqual([r?.outcome, r?.unknown, r?.done, r?.notDone, r?.confirm !== null], ['unknown', [DOUBT_LINE], [], [], true])
  }
  for (const [what, confirm] of [['lost', async () => LOST], ['too early', async () => refused('BROWSER_TOO_EARLY')], ['refused', async () => refused('X')]] as const) {
    const w = await inDoubt({ confirm })
    for (const answer of ['not_done', 'done']) assert.equal((await w.wiring.confirm(COMPANY, RUN, answer))?.ok, false, what)
    stillUnknown(w)
    // The other cards' presses say nothing of it.
    await yes.approve(w.wiring); await yes.ask(w.wiring); await yes.press(w.wiring); w.wiring.cancel(COMPANY, RUN)
    stillUnknown(w)
  }
  // What the server holds that settles nothing: another write's state, a refusal nobody checked against the site.
  for (const writes of [[{ write: 2, state: 'refused', checked: true }], [{ write: 1, state: 'refused', checked: false }], [{ write: 1, state: 'refused' }], [{ write: 1, state: 'sending' }], 'x']) {
    const w = await inDoubt({ confirm: async () => LOST, held: () => ok({ writes }) })
    assert.equal((await w.wiring.confirm(COMPANY, RUN, 'not_done'))?.ok, false)
    stillUnknown(w)
  }
  // What settles it, and once: the person's answer the server kept, its own late one.
  const settled = async (over: Partial<World>, answer: string) => {
    const w = await inDoubt(over)
    assert.equal((await w.wiring.confirm(COMPANY, RUN, answer))?.ok, true)
    const r = view(w.wiring).result
    assert.equal(r?.confirm, null)
    assert.equal((await w.wiring.confirm(COMPANY, RUN, answer))?.ok, false, 'answered once')
    assert.deepEqual(w.sent.length, 1, 'never sent again')
    return [r?.headline, r?.done, r?.notDone, r?.unknown, r?.byHand]
  }
  assert.deepEqual(await settled({}, 'done'), [CW.confirmedDone, [DOUBT_LINE], [], [], []])
  assert.deepEqual(await settled({}, 'not_done'), [CW.confirmedNotDone, [], [DOUBT_LINE], [], []])
  let read = 0
  const late = (write: Record<string, unknown>) => ({ confirm: async () => LOST, held: () => (++read % 2 === 1 ? LOST : ok({ writes: [{ write: 1, ...write }] })) })
  assert.deepEqual(await settled(late({ state: 'refused', checked: true }), 'done'), [CW.lateRefused, [], [DOUBT_LINE], [], []])
  assert.deepEqual(await settled(late({ state: 'done' }), 'not_done'), [CW.lateDone, [DOUBT_LINE], [], [], []])
  // The app's own word that it did not send is not the site's: never said as an answer of the site.
  assert.deepEqual(await settled(late({ state: 'not_sent' }), 'done'), [CW.confirmSettledElsewhere, [], [DOUBT_LINE], [], []])
})

test('a write in doubt may be answered from its time on, to the millisecond; at once when the server names none, never by a time nobody can read', () => {
  const from = new Date(T0).toISOString()
  const can = (of: string | null, at: number) => doubtAskedAt({ from: of, line: DOUBT_LINE }, at).canNow
  assert.deepEqual([can(from, T0 - 1), can(from, T0), can(from, T0 + 1)], [false, true, true])
  assert.deepEqual([can(null, 0), can('soon', T0)], [true, false])
  assert.deepEqual(doubtAskedAt({ from, line: DOUBT_LINE }, T0), { from, canNow: true, line: DOUBT_LINE })
})

test('the card as shown, by its state alone: the buttons of its phase, the member\'s own value by its name, 催促 as they stand, the question by the time given', () => {
  const shown = (over: Partial<WorkCardShown> = {}): WorkCardShown => ({
    host: SKILLS.coupons.host, phase: 'ready', values: [{ label: '件名', value: '<<値1>>' }] as never, mine: [{ label: '名前', value: 'みほん' }], sentences: ['書く'], planHash: 'h', card: null, readAt: null, message: null,
    result: null, inDoubt: null, trails: [], next: null, screen: null, ...over,
  })
  const ready = workCardView(shown(), T0, undefined)
  assert.deepEqual([ready.contentHash, ready.cancellable, ready.values[0].value, 'reminders' in ready], ['h', true, BROWSER_WRITE_CARD_WORDS.ownValueRef('名前'), false])
  const working = workCardView(shown({ phase: 'running' }), T0, { is: 'none' })
  // The plan is pressed for only while it waits, and 「none」 is said only where the request is pressed for.
  assert.deepEqual([working.contentHash, working.cancellable, 'reminders' in working], [null, undefined, false])
  const pressing = shown({ phase: 'running', press: { seq: 1, does: '申請する', address: '/a', verb: '申請する', items: [] } })
  assert.deepEqual(workCardView(pressing, T0, { is: 'none' }).reminders, { is: 'none' })
  const doubt = shown({ phase: 'finished', result: { outcome: 'unknown', headline: '', done: [], notDone: [], unknown: [DOUBT_LINE], byHand: [], confirm: null }, inDoubt: { write: 1, from: new Date(T0).toISOString(), line: DOUBT_LINE } })
  assert.deepEqual([T0 - 1, T0].map(at => workCardView(doubt, at, undefined).result?.confirm?.canNow), [false, true])
})

test('an earlier request\'s write in doubt is asked only while this run waits for it: once the run is over the card asks no more', async () => {
  let t = T0
  const late = world({ card: 'none', earlier: true, now: () => t })
  const r = request(late)
  await until('the question', () => late.wiring.card(COMPANY, RUN) !== null && view(late.wiring).result?.confirm?.canNow === true)
  t += BROWSER_FRAME_RUN_TIMES.approveSkill
  assert.equal(await r.words, stopped('earlier-unknown'))
  const cut = world({ card: 'none', earlier: true, now: () => T0 })
  const c = request(cut)
  await until('the question', () => cut.wiring.card(COMPANY, RUN) !== null && view(cut.wiring).result?.confirm?.canNow === true)
  c.stop()
  assert.equal(await c.words, stopped('stop-button'))
  for (const w of [late, cut]) {
    assert.deepEqual([view(w.wiring).phase, view(w.wiring).result?.confirm], ['failed', null])
    await nothingToPress(w.wiring, 'refused')
    assert.deepEqual([w.sent, w.calls.includes('confirm')], [[], false])
  }
})

const ASKS = '{"do":"stop","why":"need-person","unread":[],"question":"同じ名前の品物があります。続けますか？"}'
const LOGIN = '{"do":"stop","why":"need-login","unread":[],"question":null}'

test('a stopped card\'s question is answered once, the first answer stands, and an answer goes stale after half an hour', async () => {
  let t = T0
  const w = world({ card: 'none', answers: [ASKS], now: () => t })
  await request(w).words
  assert.deepEqual(view(w.wiring).next?.kind, 'decide')
  assert.deepEqual(w.wiring.decidePlace(COMPANY, RUN), { conversationId: 'conv-1' })
  for (const odd of [undefined, true, 'returned', 'login', 'yes']) assert.equal(w.wiring.decide(COMPANY, RUN, odd)?.ok, false, String(odd))
  // One answer per card: a second press, the same or the other, from any window, is refused (so no second message goes).
  assert.deepEqual([w.wiring.decide(COMPANY, RUN, 'proceed'), w.wiring.decide(COMPANY, RUN, 'proceed')], [{ ok: true }, { ok: false, message: AW.answered }])
  assert.deepEqual(w.wiring.decide(COMPANY, RUN, 'stop'), { ok: false, message: AW.answered })
  // Continued only from its own consultation, and in time.
  assert.equal(await request(w, { decision: RUN, conversationId: 'conv-2' }).words, W.badDecision)
  assert.equal(await request(w, { decision: RUN, site: SKILLS.tickets.host }).words, W.badDecision, 'another site')
  t += 30 * MIN + 1
  assert.equal(await request(w, { decision: RUN }).words, W.badDecision)

  const no = world({ card: 'none', answers: [ASKS] })
  await request(no).words
  assert.deepEqual(no.wiring.decide(COMPANY, RUN, 'stop'), { ok: true })
  assert.deepEqual(no.wiring.decide(COMPANY, RUN, 'proceed'), { ok: false, message: AW.answered })
  assert.equal(await request(no, { decision: RUN }).words, W.badDecision, '［やめる］ never goes on')
})

test('a stopped card that asks is listed as waiting until it is answered: its member\'s only, with the time it stops waiting, and the window is told when it comes and goes', async () => {
  const ASK = '{"do":"stop","why":"need-person","unread":[],"question":"同じ名前があります。使ってよいですか？"}'
  const PREVIEW = SKILLS.coupons.preview
  for (const [stop, kind, answers] of [[ASK, 'decide', ['stop']], [LOGIN, 'login', ['login', 'signedIn']]] as const) {
    let t = T0
    const w = world({ card: 'approve', answers: [stop], now: () => t })
    await request(w).words
    assert.deepEqual(w.wiring.waiting(COMPANY), [{
      cardId: PREVIEW, kind, host: SKILLS.coupons.host, verb: null, since: new Date(T0).toISOString(), until: new Date(T0 + 30 * MIN).toISOString(),
    }])
    assert.deepEqual(w.told, [COMPANY], 'told once it waits')
    assert.deepEqual(w.wiring.waiting('company-2'), [])
    w.state.member = 'u-2'
    assert.deepEqual(w.wiring.waiting(COMPANY), [], 'another member lists none')
    w.state.member = 'u-1'
    // Past its time nobody waits for it; a login card pressed late in it waits for the member to come back.
    t = T0 + 30 * MIN
    assert.deepEqual(w.wiring.waiting(COMPANY), [])
    t = T0 + 25 * MIN
    for (const answer of answers) {
      if (answer === 'signedIn') assert.equal(w.wiring.waiting(COMPANY)[0].until, new Date(T0 + 35 * MIN).toISOString())
      assert.equal(w.wiring.decide(COMPANY, PREVIEW, answer)?.ok, true)
    }
    assert.deepEqual(w.wiring.waiting(COMPANY), [], 'answered')
    assert.deepEqual(w.told, [COMPANY, COMPANY], 'told once it is answered')
  }
  // A question after a write has no answer button, so nobody is waited for.
  const wrote = world({ card: 'none', answers: [SAVE, ASK] })
  await request(wrote).words
  assert.equal(view(wrote.wiring).next?.kind, 'question')
  assert.deepEqual(wrote.wiring.waiting(COMPANY), [])
})

test('nobody answers a stopped card: the window is told once when its time is over', async () => {
  let t = T0
  const w = world({ card: 'approve', answers: [LOGIN], decisionMs: 40, now: () => t })
  await request(w).words
  assert.deepEqual(w.told, [COMPANY])
  t += 40
  await until('told', () => w.told.length === 2)
  assert.deepEqual(w.wiring.waiting(COMPANY), [])
  await pause(100)
  assert.equal(w.told.length, 2)
})

test('a stopped card\'s answer is the member\'s who saw it: another member, or the app started again, has none to answer', async () => {
  for (const [answers, choice] of [[[ASKS], 'proceed'], [[LOGIN], 'login']] as const) {
    const w = world({ card: 'none', answers: [...answers] })
    await request(w).words
    const none = (wiring: Wiring) => assert.deepEqual([wiring.decide(COMPANY, RUN, choice), wiring.decidePlace(COMPANY, RUN)], [null, null])
    none(w.wire())
    for (const member of ['u-2', null]) { w.state.member = member; none(w.wiring) }
    w.state.member = 'u-1'
    assert.equal(w.wiring.decide('company-2', RUN, choice), null)
    assert.deepEqual(w.wiring.decide(COMPANY, RUN, choice), { ok: true })
    w.wiring.clear()
    none(w.wiring)
  }
})

test('a request that names no card takes the pressed one only when it is the one: two pressed, too old, or another site\'s or member\'s, none is taken', async () => {
  // What the run was told the person decided shows in the operator's material.
  const run = async (prepare: (w: ReturnType<typeof world>, tick: (ms: number) => void) => Promise<void>) => {
    let t = T0
    const seen: unknown[] = []
    const w = world({ card: 'none', answers: [ASKS], now: () => t, runId: (s, n, k) => (k === 'run' ? `bf_${String(n).repeat(32)}` : s.preview) })
    w.heard.material = m => { seen.push(m) }
    await prepare(w, ms => { t += ms })
    seen.length = 0
    await request(w).words
    return (seen[0] as { person: { decided?: unknown[] } }).person.decided?.length ?? 0
  }
  const press = async (w: ReturnType<typeof world>, id: string) => { await request(w).words; assert.deepEqual(w.wiring.decide(COMPANY, id, 'proceed'), { ok: true }) }
  const [first, second] = [`bf_${'1'.repeat(32)}`, `bf_${'2'.repeat(32)}`]
  assert.equal(await run(async w => { await press(w, first) }), 1)
  assert.equal(await run(async w => { await request(w).words; await request(w).words; w.wiring.decide(COMPANY, first, 'proceed'); w.wiring.decide(COMPANY, second, 'proceed') }), 0, 'two pressed')
  assert.equal(await run(async (w, tick) => { await press(w, first); tick(30 * MIN + 1) }), 0, 'too old')
  assert.equal(await run(async w => { await request(w).words; w.wiring.decide(COMPANY, first, 'stop') }), 0, '［やめる］')
  assert.equal(await run(async w => { await press(w, first); w.state.member = 'u-2' }), 0, 'another member')
  // Asked in words, without a Skill: the same words for another site are another request.
  const seen: unknown[] = []
  const w = world({ card: 'none', answers: [ASKS] })
  await request(w, { skill: null }).words
  assert.deepEqual(w.wiring.decide(COMPANY, SKILLS.coupons.preview, 'proceed'), { ok: true })
  w.heard.material = m => { seen.push(m) }
  const decided = () => (seen.at(-1) as { person: { decided?: unknown[] } }).person.decided?.length ?? 0
  await request(w, { skill: null, site: SKILLS.tickets.host }).words
  assert.equal(decided(), 0, 'another site')
  await request(w, { task: '品物 を1つ作って' }).words
  assert.equal(decided(), 0, 'the same words with a Skill')
  await request(w, { skill: null }).words
  assert.equal(decided(), 1)
})

test('a 事前テスト\'s card pressed, then a request without its number: said once that it goes on only as a test, and the next request starts afresh', async () => {
  const w = world({ card: 'approve', answers: [ASKS] })
  await request(w, { trial: true }).words
  assert.deepEqual(w.wiring.decide(COMPANY, SKILLS.coupons.preview, 'proceed'), { ok: true })
  assert.equal(await request(w).words, TW.decisionTrialPressed)
  let decided: unknown = 'not asked'
  w.heard.material = m => { decided = (m as { person: { decided?: unknown[] } }).person.decided }
  await request(w).words
  assert.equal(decided, undefined, 'it runs, without the test\'s answer')
})

test('the newest hundred cards are kept: an older one is gone from every screen, never answered for another', async () => {
  const id = (kind: string, n: number) => `${kind}_${n.toString(16).padStart(32, '0')}`
  const w = world({ card: 'none', answers: [ASKS], runId: (_s, n, kind) => id(kind === 'run' ? 'bf' : 'bo', n) })
  for (let i = 0; i < 101; i++) await request(w).words
  assert.deepEqual([w.wiring.card(COMPANY, id('bf', 1)), w.wiring.decide(COMPANY, id('bf', 1), 'proceed')], [null, null])
  for (const n of [2, 101]) assert.deepEqual([w.wiring.card(COMPANY, id('bf', n))?.ok, w.wiring.decide(COMPANY, id('bf', n), 'proceed')], [true, { ok: true }], String(n))
  // A preview that stopped leaves its own card, kept the same way.
  const p = world({ card: 'approve', answers: [ASKS], runId: (_s, n, kind) => id(kind === 'run' ? 'bf' : 'bo', n) })
  for (let i = 0; i < 101; i++) await request(p).words
  assert.equal(p.wiring.previewCard('u-1', COMPANY, id('bo', 1)), undefined)
  for (const n of [2, 101]) assert.ok(p.wiring.previewCard('u-1', COMPANY, id('bo', n)), String(n))
  assert.equal(p.wiring.previewCard('u-2', COMPANY, id('bo', 2)), undefined, 'another member\'s')
  p.wiring.clear()
  assert.equal(p.wiring.previewCard('u-1', COMPANY, id('bo', 101)), undefined, 'gone with the sign-out')
})

test('a window is given up for a look only by a work that ended for certain: not in doubt, not a trial, not stopped, not waiting', async () => {
  const host = SKILLS.coupons.host
  const number = '{"no":"R-2041"}'
  const whole = world({ number })
  await request(whole).words
  assert.deepEqual([whole.sent, whole.sure], [[host], [host]])
  const numberless = world({})
  await request(numberless).words
  assert.deepEqual([numberless.sent, numberless.sure], [[host], []], 'its number was not taken: the page stays')
  const doubt = world({ number, noSiteAnswer: true })
  await request(doubt).words
  assert.deepEqual([doubt.sent, doubt.sure], [[host], []], 'nobody knows whether it was sent')
  const trial = world({ number })
  await request(trial, { trial: true }).words
  assert.deepEqual(trial.sure, [], 'a trial\'s form stays to be looked at')
  const waits = world({ number, card: 'press' })
  const r = request(waits)
  await cardUp(waits, 'press')
  assert.deepEqual(waits.sure, [], 'it waits for the person')
  r.stop()
  await r.words
  assert.deepEqual(waits.sure, [], 'stopped')
})

test('the pictures of the files a send carries that only the app holds reach the card it is pressed on', async () => {
  const cards = createWorkCards({ userId: () => 'u-1', window: () => null, api: {} as never })
  const card = cards.open({ signIn: cards.signIn(), userId: 'u-1', companyId: COMPANY, host: SKILLS.coupons.host, conversationId: 'conv-1', follows: null, trial: false, task: '送る', kept: { task: '送る' } as never, record: null, answers: [] }, { runId: RUN, phase: 'running', sentences: [], addresses: [] })
  const shots = [{ name: '領収書.pdf', screen: { mediaType: 'image/jpeg' as const, base64: 'AQID' } }, { name: '別紙.jpg', screen: null }]
  const pressed = card.pressed({ frame: 1, does: '送る', address: '/items', items: [], verb: '申請する', fingerprint: 'f', shots }, null, 3, { until: Date.now() + MIN, signal: new AbortController().signal }, async () => ok())
  const up = cards.memberSide.card(COMPANY, RUN)
  assert.deepEqual(up?.ok && up.view.press?.shots, shots)
  await cards.memberSide.press(COMPANY, RUN, 3, false)
  assert.deepEqual(await pressed, { kind: 'denied' })
})

test('a write on its way is given the stops of a work: the person\'s and the administrator\'s', async () => {
  for (const by of ['person', 'administrator'] as const) {
    const w = world({})
    const seen: boolean[] = []
    w.heard.send = steps => {
      seen.push(steps.stopped())
      if (by === 'person') asked.stop()
      else w.state.stopped = true
      seen.push(steps.stopped())
    }
    const asked = request(w)
    await endsItself(w, asked.words, by)
    assert.deepEqual(seen, [false, true], by)
  }
})
