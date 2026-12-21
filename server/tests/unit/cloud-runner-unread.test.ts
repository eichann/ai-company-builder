/**
 * A 任せた仕事 in the cloud whose material was not all read: how much was left out goes with the result, where its requester
 * and its checker read it, whatever the AI wrote (4原則の点検 1回目 §4). The runner's real program over the real wire shapes.
 */
import { describe, expect, it } from 'vitest'
import { createAcbHttp } from '../../../runner/src/acb-http'
import { claudeProvider } from '../../../runner/src/cli'
import { createRunnerLog } from '../../../runner/src/log'
import { createRunMachine, type Step } from '../../../runner/src/run-machine'
import type { CliCommand, Workspace } from '../../../runner/src/ports'
import { parseWorkResult, WORK_ANSWER_MAX, WORK_RESULT_MAX, workUnreadNote } from '../../../shared/core/works'

type Entry = { path: string; type: 'file' | 'folder' }
const file = (path: string): Entry => ({ path, type: 'file' })

/** One work over `営業部/案件`, run to its end: what the AI was asked, and the result ACB was sent. */
async function run(o: { entries: Entry[]; inputs?: string[]; listTruncated?: boolean; content?: (path: string) => Record<string, unknown>; answer?: string }) {
  const nowMs = Date.parse('2026-12-21T00:00:00.000Z')
  let asked = ''
  let sent: { outcome?: string; result?: string } = {}
  const runView = { id: 'run-1', state: 'running', generation: 1, claimExpiresAt: new Date(nowMs + 600_000).toISOString(), createdAt: new Date(nowMs).toISOString() }
  const answers: Record<string, (url: URL, init: RequestInit) => unknown> = {
    'POST /claim': () => ({ run: runView, runToken: 't'.repeat(43), kind: 'work', work: { workId: `wk_${'1'.repeat(32)}`, title: '案件', goal: '全案件を調べる', doneWhen: '表がある', inputs: o.inputs ?? ['営業部/案件'], progress: null } }),
    'GET /stop': () => ({ stopped: false }),
    'POST /renew': () => ({ run: runView }),
    'GET /files': () => ({ commit: 'c', path: '営業部/案件', depth: 5, entries: o.entries, truncated: o.listTruncated ?? false }),
    'GET /file': url => (o.content ?? (() => ({ content: '本文', hasMore: false, truncated: false })))(url.searchParams.get('path')!),
    'POST /finish': (_u, init) => { sent = JSON.parse(String(init.body)); return { run: { ...runView, state: 'done' } } },
  }
  const fetchFake = async (raw: string, init: RequestInit = {}) => {
    const url = new URL(raw)
    const key = `${init.method ?? 'GET'} ${url.pathname.replace('/api/cloud-runner', '')}`
    return new Response(JSON.stringify({ success: true, data: answers[key]!(url, init) }), { status: 200 })
  }
  const workspace: Workspace = {
    async prepare() {}, async stop() {},
    async start(c: CliCommand) { asked = c.argv.join('\n') },
    async poll() { return { state: 'exited', exitCode: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ result: o.answer ?? '全案件を調べました。' }) }), answer: null, stderrHead: '' } },
  }
  const acb = createAcbHttp({ origin: 'http://acb.local', runnerKey: 'k'.repeat(40), runnerId: 'runner-unread', pass: 'p'.repeat(43), fetch: fetchFake as never })
  const machine = createRunMachine({ acb, workspace, cli: claudeProvider('t'.repeat(40)), deviceId: 'runner-unread', nowMs: () => nowMs, log: createRunnerLog(() => {}), save: async () => {} })
  let step: Step = await machine.begin(`wk_${'1'.repeat(32)}`)
  for (let i = 0; i < 3 && step.kind === 'working'; i++) step = await machine.tick(step.run)
  return { step, asked, result: sent.result ?? null }
}
const PARTIAL = '資料を全部は読めていません'
const many = (n: number) => Array.from({ length: n }, (_, i) => file(`営業部/案件/${i}.md`))

describe('クラウドが読み残した資料は、できたものと一緒に必ず伝わる', () => {
  it('全部読めたときは、できたものに何も足さない', async () => {
    const r = await run({ entries: many(200) })
    expect(r.result).toBe('全案件を調べました。')
    expect(r.asked).not.toContain(PARTIAL)
  })

  it('201件あれば、渡せなかった1件が結果と AI への頼みに出る', async () => {
    const r = await run({ entries: many(201) })
    expect(r.result).toMatch(/^【資料を全部は読めていません】[\s\S]*1件[\s\S]*全案件を調べました。$/)
    expect(r.asked).toContain(`${PARTIAL}】\n・多すぎて渡せなかったファイル 1件`)
  })

  it('容量を超えて省いたファイルが出る', async () => {
    const r = await run({ entries: many(3), content: () => ({ content: 'あ'.repeat(300_000), hasMore: false, truncated: false }) })
    expect(r.result).toContain('多すぎて渡せなかったファイル 1件')
  })

  it('一覧が途中で切れたら出る（数が分からないことも言う）', async () => {
    const r = await run({ entries: many(2), listTruncated: true })
    expect(r.result).toContain('一覧に出しきれなかったファイル（数は分かりません）')
  })

  it('深すぎて一覧に中身が出ないフォルダも、読み残しとして出る', async () => {
    const r = await run({ entries: [...many(1), { path: '営業部/案件/a/b/c/d/e', type: 'folder' }] })
    expect(r.result).toContain('一覧に出しきれなかったファイル')
    expect((await run({ entries: [...many(1), { path: '営業部/案件/a', type: 'folder' }] })).result).toBe('全案件を調べました。')
  })

  it('PDF や画像など読めない形式と、長くて途中までのファイルが、それぞれの数で出る', async () => {
    const r = await run({
      entries: many(4),
      content: p => p.endsWith('/0.md') || p.endsWith('/1.md') ? { binary: true, content: '' } : { content: '長い本文', hasMore: p.endsWith('/2.md'), truncated: false },
    })
    expect(r.result).toContain('文字として読めないファイル（PDF・画像など） 2件')
    expect(r.result).toContain('長くて途中までしか読めなかったファイル 1件')
  })

  it('重なったフォルダを頼まれても、同じファイルは1回だけ渡し、読み残しに数えない', async () => {
    const r = await run({ entries: many(200), inputs: ['営業部/案件', '営業部/案件'] })
    expect(r.result).toBe('全案件を調べました。')
  })

  it('長さは ACB と同じ数え方（濁点が分かれた文字は1字）で確かめる', async () => {
    const r = await run({ entries: many(201), answer: 'か\u3099'.repeat(5000) })
    expect(r.result?.endsWith('が'.repeat(5000))).toBe(true)
  })

  it('AI に伝えた長さいっぱいの答えに、いちばん長い断り書きを足しても、ACB が受け取れる', async () => {
    const r = await run({ entries: many(201), answer: 'あ'.repeat(WORK_ANSWER_MAX) })
    expect(r.asked).toContain(`${WORK_ANSWER_MAX}字まで`)
    expect(r.step).toMatchObject({ kind: 'ended', end: 'finished' })
    expect(r.result).toContain('あ'.repeat(WORK_ANSWER_MAX))
    expect(parseWorkResult(r.result)).toBe(r.result)
    const longest = workUnreadNote({ leftOut: 100_000, notText: 100_000, cutShort: 100_000, listCut: true })!
    expect(longest.length + WORK_ANSWER_MAX).toBeLessThanOrEqual(WORK_RESULT_MAX)
  })
})
