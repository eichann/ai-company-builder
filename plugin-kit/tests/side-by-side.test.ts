/**
 * The sample of a work divided into records of its own (sample-side-by-side/): while one waits for a person's answer, its
 * person's AI does the others, and goes on with the first once the answer came. On the core's real server, with the
 * app's own rules of what runs next, claim, `ask_person` and settle (client/): only the AI's words are made up here, and
 * the app's timer (useAiTurnRunner.ts) is this file's loop.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createAiTurnClaims } from '../../client/electron/features/ai-turns/claims'
import type { ExtraRecordTools } from '../../client/electron/records/tools'
import { createRunRegistry } from '../../client/electron/records/runs'
import { RUN_QUESTIONS_APP_VERSION } from '../../shared/core/run-questions'
import { aiTurnQueue } from '../../client/shared/ai-turn-steps/registry'
import { freshLog, nextAiTurn, recordOutcome, recordStarted, withoutEarlierTurns } from '../../client/src/features/chat/aiTurns'
import { checkFolder } from '../src/checker'
import { must } from '../src/real/api'
import { startRealWorld, type RealWorld } from '../src/real/world'

const SAMPLE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'sample-side-by-side')
const root = mkdtempSync(join(tmpdir(), 'acb-side-by-side-'))
after(() => rmSync(root, { recursive: true, force: true }))

interface Work { dir: string; data: string; whole: string; part: string; parts: string[] }
const COURSE: Work = { dir: join(SAMPLE, 'sample-prepare@0.1.0'), data: join(SAMPLE, 'sample-prepare.sample.json'), whole: 'course', part: 'course_part', parts: ['教材の案', '受講者の一覧', '案内の文'] }

/** An unlike work — 取扱説明書の改訂, one record a chapter — from the sample, by its names and words alone. */
function manual(): Work {
  cpSync(SAMPLE, root, { recursive: true })
  const dir = join(root, 'sample-manual@0.1.0')
  renameSync(join(root, 'sample-prepare@0.1.0'), dir)
  renameSync(join(dir, 'types/course.md'), join(dir, 'types/product.md'))
  renameSync(join(dir, 'types/course_part.md'), join(dir, 'types/product_part.md'))
  const data = join(root, 'sample-prepare.sample.json')
  for (const f of [data, ...['plugin.yaml', 'types/product.md', 'types/product_part.md', 'steps/divide.md', 'steps/make.md'].map(x => join(dir, x))]) {
    writeFileSync(f, readFileSync(f, 'utf8').replaceAll('course', 'product').replaceAll('sample-prepare', 'sample-manual')
      .replaceAll('研修', '製品').replaceAll('準備の物', '説明書の章').replace('教材の案、受講者の一覧、案内の文', '安全、組み立て、手入れ'))
  }
  return { dir, data, whole: 'product', part: 'product_part', parts: ['安全', '組み立て', '手入れ'] }
}

/** The app of one member as far as an AI turn goes, its AI being `ai`. Each `next()` is one turn, or what it waits for. */
function appOf(w: RealWorld, person: string, ai: (turn: Turn) => Promise<void>) {
  const me = w.as(person)
  const runs = createRunRegistry()
  const settings = { enabled: true, dailyLimit: 50, stopAfterFailures: 3 }
  let log = freshLog(Date.now())
  let n = 0
  let sent = 0
  const claims = createAiTurnClaims({
    baseUrl: () => w.base, cookies: () => ['its session'], runs, records: {}, deviceId: 'acb-kit-side-by-side', renewEveryMs: 3_600_000,
    fetch: async (url: string, init: RequestInit) => {
      const r = await me(init.method!, new URL(url).pathname, init.body ? JSON.parse(String(init.body)) : undefined)
      return new Response(JSON.stringify(r.body), { status: r.status })
    },
    agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => true,
    readProcedure: async () => '# 手順', log: { warn: () => {} }, jobs: { stopTurn: () => {} },
  } as never)
  return {
    async next(now: number): Promise<{ ran: string; outcome: string; message: string } | { wait: string }> {
      const queue = aiTurnQueue({ minutes: [], tasks: [], plugins: await claims.pluginTurns(w.companyId) })
      log = withoutEarlierTurns(log, queue)
      // Its own pass each time: how many start in ten minutes is another rule's (aiTurns.test.ts).
      const chosen = nextAiTurn({ settings, agent: 'claude-code', agentReady: true, stopConfirmed: true, busy: false, log, queue, pass: null, now })
      if (!('run' in chosen)) return { wait: chosen.wait }
      const { run } = chosen
      const conversationId = `acb-kit-side-by-side-${++n}`
      const claimed = await claims.claim(w.companyId, run.id, run.version, conversationId)
      assert.ok(claimed.claimed && claimed.message, JSON.stringify(claimed))
      log = recordStarted(log, run.attemptKey ?? run.id)
      const { token } = must(await me('POST', `/api/companies/${w.companyId}/me/record-tokens`, { conversationId, agent: 'claude-code', scope: 'act', run: runs.runOf(w.companyId, conversationId) }), 'AI の合鍵')
      await ai({
        id: run.id, message: claimed.message,
        async send(method, path, body) {
          const r = await fetch(`${w.base}/api/records-ai${path}`, {
            method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': `${conversationId}-${++sent}` }, ...(body ? { body: JSON.stringify(body) } : {}),
          })
          const json = await r.json() as { data?: unknown }
          assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(json)}`)
          return json.data as never
        },
        ask: async input => {
          const tool = claims.runTools(conversationId).find((t): t is ExtraRecordTools => typeof t !== 'function' && t.specs.some(s => s.name === 'ask_person'))
          assert.ok(tool, 'ask_person')
          return JSON.parse(await tool.execute('ask_person', input))
        },
      })
      const { outcome } = await claims.settle(w.companyId, run.id)
      log = recordOutcome(log, run.id, outcome === 'done' || outcome === 'waits' ? 'done' : 'unfinished', settings, null, run.version, run.state ?? null, run.attemptKey)
      return { ran: run.id, outcome, message: claimed.message }
    },
  }
}
interface Turn {
  id: string
  message: string
  send(method: string, path: string, body?: unknown): Promise<any> // eslint-disable-line @typescript-eslint/no-explicit-any
  ask(input: { to: string | null; question: string; looked: string; done: string }): Promise<{ ok?: true; error?: string }>
}

const QUESTION = '前回問題になったのは、どの事ですか'
const ANSWER = '開始の時間を、2通りに書いていた事です'

for (const [name, work] of [['研修の準備', COURSE], ['取扱説明書の改訂', manual()]] as const) {
  test(`${name}: check --strict で直す所も確かめる所も無い`, () => {
    assert.deepEqual(checkFolder(work.dir, work.data).findings.filter(f => f.severity !== 'info'), [])
  })

  test(`${name}: 3件中1件が答えを待つ間に、2件が進む。答えが来たら、待っていた1件だけが続く`, { timeout: 300_000 }, async () => {
    const w = await startRealWorld({ pluginDir: work.dir, fixturePath: work.data })
    try {
      const mori = w.as('u-mori')
      const api = `/api/companies/${w.companyId}`
      const whole = w.recordIds[`${work.whole}-000001`]
      const made: string[] = []
      const app = appOf(w, 'u-mori', async t => {
        const { record } = await t.send('GET', `/item/${t.id}`)
        const press = (action: string, args: object = {}) => t.send('POST', `/item/${t.id}/actions/${action}`, { expectedVersion: record.version, ...args })
        if (record.type === work.whole) {
          for (const part of work.parts) {
            const { fields } = record
            made.push((await t.send('POST', '/item', { type: work.part, title: `${record.title} ${part}`, links: { [work.whole]: t.id }, fields: { [`${work.whole}_key`]: t.id, part, assignee: fields.assignee, next_actor: fields.assignee } })).record.id)
          }
          return press('divided')
        }
        if (record.id === made[0] && !t.message.includes(ANSWER)) {
          const input = { to: '田中（見本）', question: QUESTION, looked: '製品の記録', done: 'ほかの所は書ける' }
          assert.match((await t.ask(input)).error!, /まだ聞いていません/)
          assert.deepEqual((await t.ask(input)).ok, true)
          return
        }
        await press('made', { args: { draft: '書いた物' } })
      })
      const state = async (id: string) => must(await mori('GET', `${api}/records/item/${id}`), '記録').record.state as string
      const now = Date.now()

      assert.deepEqual(pick(await app.next(now)), [whole, 'done'])
      assert.equal(made.length, 3)
      // The one that waits is the first in line, so the others are reached only by getting past it.
      made.sort()
      assert.deepEqual(pick(await app.next(now)), [made[0], 'waits'])
      assert.deepEqual(pick(await app.next(now)), [made[1], 'done'])
      assert.deepEqual(pick(await app.next(now)), [made[2], 'done'])
      assert.deepEqual(await app.next(now), { wait: 'off' })
      assert.deepEqual(await Promise.all(made.map(state)), ['making', 'made', 'made'])
      assert.equal(await state(whole), 'gathering')

      // ACB takes a question only to one whose app shows it.
      must(await w.as('u-tanaka')('GET', `${api}/run-questions`, undefined, { 'x-acb-client-version': RUN_QUESTIONS_APP_VERSION! }), '相手のアプリ')
      const asked = must(await mori('GET', `${api}/run-questions`), '質問')
      const q = Object.values(asked as Record<string, Array<{ id: string; question?: string }>>).flat().find(x => x?.question === QUESTION)!
      must(await mori('POST', `${api}/run-questions/${q.id}/press`, { to: { member: w.userIds['u-tanaka'] }, question: QUESTION }), '送る')
      assert.deepEqual(await app.next(now), { wait: 'off' }, 'sent, and not answered')
      must(await w.as('u-tanaka')('POST', `${api}/run-questions/${q.id}/answer`, { text: ANSWER }), '答える')

      const on = await app.next(now)
      assert.deepEqual(pick(on), [made[0], 'done'])
      assert.ok('message' in on && on.message.includes(ANSWER))
      assert.deepEqual(await Promise.all(made.map(state)), ['made', 'made', 'made'])
      assert.deepEqual(await app.next(now), { wait: 'off' })
    } finally { await w.close() }
  })
}

test('同じ型の同じ状態で始まる AI の手順が2つあれば、check が案内する。状態が違えば言わない', () => {
  const dir = join(mkdtempSync(join(root, 'twice-')), 'sample-prepare@0.1.0')
  cpSync(COURSE.dir, dir, { recursive: true })
  const said = (state: string) => {
    const yaml = readFileSync(join(COURSE.dir, 'plugin.yaml'), 'utf8')
    writeFileSync(join(dir, 'plugin.yaml'), `${yaml}  look:\n    label: 見直す\n    for: { type: course_part, state: ${state} }\n    start: ai_turn\n    procedure: { default: steps/make.md, overridable: true }\n    tools: [records]\n    actions: []\n    creates: []\n`)
    return checkFolder(dir, COURSE.data).findings.filter(f => f.rule === 'same-turn').map(f => `${f.severity} ${f.where}`)
  }
  assert.deepEqual(said('making'), ['warning plugin.yaml: steps.make, look'])
  assert.deepEqual(said('dropped'), [])
})

test('自動の手順が作る子は、だれに見せるかが決まらないと断られる事を、check が案内する。親に従う型なら、親を渡すように言う', () => {
  const said = checkFolder(COURSE.dir, COURSE.data).findings.filter(f => f.rule === 'ai-make-range')
  assert.deepEqual(said.map(f => `${f.severity} ${f.where}`), ['info plugin.yaml: steps.divide.creates'])
  assert.match(said[0].message, /「研修」の相手を必ず渡す/)
})

const pick = (r: object) => ('ran' in r ? [r.ran, (r as unknown as { outcome: string }).outcome] : r)
