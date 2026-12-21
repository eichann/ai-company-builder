/**
 * 番組づくり（見本）: each of the four stages is a screen of its own, in the exported demo (the real ACB around it).
 * Run by `acb-kit test-ui sample-show/sample-show-making@0.1.0 --specs sample-show/tests/ui`.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { buildDemo, demoHost } from '../../../src/demo/export'
import { pluginUnderTest } from '../../../ui-test/fixtures'

test.use({ actionTimeout: 15_000 })
test.beforeAll(() => { test.setTimeout(600_000); demoHost() })
test.beforeEach(() => { test.setTimeout(240_000) })

const WAIT = { timeout: 40_000 }
const frame = (page: Page) => page.frameLocator('iframe[sandbox="allow-scripts"][data-demo-screen]')
const tab = (page: Page, name: string) => frame(page).getByRole('button', { name, exact: true })
const stage = (page: Page) => frame(page).locator('.stage')

async function open(page: Page, width = 1440) {
  const out = join(mkdtempSync(join(tmpdir(), 'acb-kit-stages-')), 'demo.html')
  writeFileSync(out, await buildDemo({ ...pluginUnderTest(), script: process.env.ACB_KIT_DEMO! }))
  await page.setViewportSize({ width, height: 900 })
  await page.goto(pathToFileURL(out).href)
  await at(page, 1)
}
/** The guide is at step `n` and what the step shows is there. */
async function at(page: Page, n: number) {
  await expect(page.locator('#step-count')).toHaveText(`${n} / 10`, WAIT)
  await expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', WAIT)
}
async function goTo(page: Page, from: number, to: number) {
  for (let i = from; i < to; i++) { await page.locator('#next').click(); await at(page, i + 1) }
}
/** Nothing of the stage runs out sideways. */
const fits = async (page: Page) => expect(await stage(page).evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)

test('段階を押すと、その段階の画面が開く: まだの段階は次に何をするかを言い、終わった段階は結果だけを見せる', async ({ page }) => {
  await open(page)
  // Not begun: what comes next, and nothing to press.
  await tab(page, '④ 台本').click()
  await expect(stage(page)).toContainText('④ 台本は、準備のあとに始まります')
  await expect(stage(page)).toContainText('台本を読んで直す')
  await expect(stage(page).getByRole('button')).toHaveCount(0)
  await tab(page, '① ネタ').click()

  // ①: the ideas side by side, each with the same rows at the same height.
  await goTo(page, 1, 3)
  const tops = await stage(page).locator('.idea [data-row="outline"]').evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().top)))
  expect(tops).toHaveLength(3)
  expect(new Set(tops).size).toBe(1)
  await expect(page.locator('#screen-context')).toContainText('（ネタ・切り口）')

  // ②: the people and the thread; ACB is told that this stage is the one on view.
  await goTo(page, 3, 5)
  await expect(stage(page).locator('.person')).toHaveCount(3)
  await expect(page.locator('#screen-context')).toContainText('出演する専門家')
  // Back to the finished ①: what was decided, and no button of it.
  await tab(page, '① ネタ').click()
  await expect(stage(page)).toContainText('これに決めました')
  await expect(stage(page).getByRole('button', { name: /^案\d/ })).toHaveCount(0)
  await expect(page.locator('#screen-context')).toContainText('（ネタ・切り口）')
  // The AI's question waits elsewhere: one line says so and leads there.
  await expect(frame(page).getByRole('status')).toHaveText('② 専門家：あなたが決めるのを待っています')
  await frame(page).getByRole('button', { name: 'その画面を開く' }).click()
  await expect(stage(page).locator('.person')).toHaveCount(3)
  // Another person can be looked at; the mail is with the one asked.
  await stage(page).locator('.person-open', { hasText: '見本 花子' }).click()
  await expect(stage(page).locator('.thread')).toContainText('テレビの経験も多い')
  // Choosing one brings their thread to the front, whoever was being looked at.
  await stage(page).getByRole('button', { name: '見本 一郎さんに頼む' }).click()
  await expect(stage(page).locator('.thread')).toContainText('見本 一郎さんへの依頼メール', WAIT)
})

test('③ 準備は人がすることに印をつけられ、④ 台本は文字を押してその場で直せて、AI が直した行に印がつく。送ったあとの台本は見るだけ', async ({ page }) => {
  await open(page)
  await goTo(page, 1, 7)
  const booking = stage(page).getByRole('checkbox', { name: '第2スタジオを予約する' })
  await booking.click()
  await expect(booking).toHaveAttribute('aria-checked', 'true')
  await expect(stage(page)).toContainText('人がすることが、あと 2 つあります')

  await goTo(page, 7, 8)
  const line = (text: string) => stage(page).locator('.line-text', { hasText: text })
  // Esc leaves the line as it was; Enter keeps the new words.
  await line('なぜ今、始まったのでしょう').click()
  await page.keyboard.type('まちがい')
  await page.keyboard.press('Escape')
  await expect(stage(page)).not.toContainText('まちがい')
  await line('なぜ今、始まったのでしょう').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('なぜ、いまなのでしょう？')
  await page.keyboard.press('Enter')
  await page.locator('#demo-more').click()
  await page.locator('#consult-asks button', { hasText: '第2部の質問を' }).click()
  await expect(page.getByText('直した行には、画面で印と前の文がついています').first()).toBeVisible(WAIT)
  await expect(stage(page).locator('.line[data-ai]')).toHaveCount(2)
  await expect(stage(page).locator('.line[data-ai]').first()).toContainText('前：うまくいくのは、どんなお店ですか？')
  await expect(line('なぜ、いまなのでしょう？')).toBeVisible()

  // To the end: the script and the plan stay, and nothing of them can be changed.
  await at(page, 8)
  await goTo(page, 8, 10)
  await page.locator('#next').click()
  await expect(stage(page)).toContainText('台本まで送りました', WAIT)
  await expect(line('なぜ、いまなのでしょう？')).toBeVisible()
  await expect(stage(page).locator('[contenteditable]')).toHaveCount(0)
  await tab(page, '③ 準備').click()
  // What the person does for the day itself is still theirs to tick; the AI's question is not there any more.
  await expect(stage(page)).toContainText('③ 準備で人がすることが、あと 2 つあります')
  await stage(page).getByRole('checkbox', { name: '依頼文を技術の担当に送る' }).click()
  await expect(stage(page)).toContainText('③ 準備で人がすることが、あと 1 つあります')
  await expect(stage(page).getByRole('button', { name: 'この予定で台本に進む' })).toHaveCount(0)
  // Another 収録 done earlier (no run to read) still shows what its record holds.
  await frame(page).getByRole('button', { name: /第11回/ }).click()
  await expect(stage(page)).toContainText('お客さんが戻ってきたお店は、何をしたのですか？')
})

test('窓が狭くても（1024）、4つの画面はどれも横にはみ出さず、① の案は横に並んだまま', async ({ page }) => {
  await open(page, 1024)
  await fits(page)
  await goTo(page, 1, 3)
  await fits(page)
  // Still side by side: comparing is what this stage is for.
  const lefts = await stage(page).locator('.idea').evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().left)))
  expect(new Set(lefts).size).toBe(3)
  for (const [from, to] of [[3, 5], [5, 7], [7, 9]]) { await goTo(page, from, to); await fits(page) }
})

// ---- the screen alone, over a bridge the test answers: what comes in between a person's own presses ----------------

interface Alone { calls: Array<{ op: string; args: Record<string, unknown> }>; change(fields: Record<string, unknown>, tell?: boolean): void; hold(): void; release(): void; refuse: string | null; record: { state: string } }
type Win = Window & { alone: Alone }
const RUN = (kind: string, seq: number, more: Record<string, unknown> = {}) => ({ kind, seq, runId: 'r1', at: '2026-12-21T00:00:00Z', ...more })
const PLAN = [{ before: 1, items: [{ who: 'person', field: 'studio_booked', text: '部屋を予約する' }, { who: 'person', field: 'tech_asked', text: '技術に頼む' }] }]

async function alone(page: Page, start: { state: string; fields: Record<string, unknown>; run?: { step: string; events: unknown[] } }) {
  await page.goto(pathToFileURL(join(pluginUnderTest().dir, 'ui', 'index.html')).href)
  await page.evaluate(({ state, fields, run }) => {
    const record = { id: 'episode-1', type: 'episode', title: '第1回', state, version: 1, fields: { ...fields } as Record<string, unknown> }
    const copy = () => JSON.parse(JSON.stringify(record))
    const other = { id: 'episode-0', type: 'episode', title: '第0回', state: 'script', version: 1, fields: { script_1: 'Q 前の文' } }
    const told: unknown[] = []
    const held: Array<() => void> = []
    let holding = false
    const me: Alone = {
      calls: [], refuse: null, record,
      // The record changed elsewhere (the consult AI, another person); `tell`: the consult says so to this screen.
      change(f, tell = true) { Object.assign(record.fields, f); record.version++; if (tell) told.push({ kind: 'consult_changed', seq: told.length + 1, recordIds: [record.id] }) },
      // The next reading is answered only at `release`, with what was true when it was asked.
      hold() { holding = true },
      release() { for (const f of held.splice(0)) f() },
    }
    ;(window as unknown as Win).alone = me
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = e => {
      const { id, op, args } = e.data
      me.calls.push({ op, args })
      const answer = (data: unknown) => port1.postMessage({ id, ok: true, data })
      if (op === 'records.query') answer({ records: [copy(), other] })
      else if (op.startsWith('records.') && args.recordId === other.id) answer({ record: other })
      else if (op === 'records.get') { const now = { record: copy() }; if (holding) { holding = false; held.push(() => answer(now)) } else answer(now) }
      else if (op === 'records.act') {
        if (me.refuse) { port1.postMessage({ id, ok: false, error: { code: 'NOT_ALLOWED', message: me.refuse } }); return }
        if (args.expectedVersion !== record.version) { port1.postMessage({ id, ok: false, error: { code: 'VERSION_CONFLICT', message: 'ほかの人が先に変えました' } }); return }
        Object.assign(record.fields, args.args); record.version++; answer({ record: copy() })
      } else if (op === 'consult.events') answer({ events: told.filter(x => (x as { seq: number }).seq > args.after), retryAfterMs: 200 })
      else if (op === 'runs.list') answer({ runs: run ? [{ runId: 'r1', step: run.step, state: 'waiting' }] : [] })
      else if (op === 'runs.events') answer({ state: 'waiting', events: (run!.events as Array<{ seq: number }>).filter(x => x.seq > args.after), retryAfterMs: 200 })
      else answer({})
    }
    window.postMessage({ type: 'acb-bridge', bridge: 1, context: { slot: 'tab' } }, '*', [port2])
  }, start)
  await expect(page.locator('.stage')).toBeVisible()
}
const on = <T>(page: Page, f: (a: Alone) => T) => page.evaluate(`(${f.toString()})(window.alone)`) as Promise<T>
const LINE = (page: Page, text: string) => page.locator('.line-text', { hasText: text })
async function retype(page: Page, from: string, to: string) {
  await LINE(page, from).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(to)
}

test('文字を直している間に AI がほかの部を直しても、書いている文とカーソルはそのままで、決めた後にどちらも残る', async ({ page }) => {
  await alone(page, { state: 'script', fields: { script_1: 'Q 前の文', script_2: 'Q 二つ目' } })
  await retype(page, '前の文', '直した文')
  await on(page, a => a.change({ script_2: 'Q AI の文' }))
  await page.waitForTimeout(600)
  await expect(LINE(page, '直した文')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(LINE(page, 'AI の文')).toBeVisible()
  await expect(page.locator('.line[data-ai]')).toContainText('前：二つ目')
  await expect(LINE(page, '直した文')).toBeVisible()
})

test('同じ行を AI が先に直していたら、上書きせずに、書いた文を添えて知らせる', async ({ page }) => {
  await alone(page, { state: 'script', fields: { script_1: 'Q 前の文' } })
  await retype(page, '前の文', '直した文')
  await on(page, a => a.change({ script_1: 'Q AI の文' }, false))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('書いた文：「直した文」')
  await expect(LINE(page, 'AI の文')).toBeVisible()
})

test('古い読み取りの答えがあとから届いても、その場で直した文は消えない', async ({ page }) => {
  await alone(page, { state: 'script', fields: { script_1: 'Q 前の文' } })
  // The reading the consult's change asks for is held until after the correction.
  await on(page, a => { a.hold(); a.change({ angle: 'x' }) })
  await expect.poll(() => on(page, a => a.calls.filter(c => c.op === 'records.get').length)).toBe(2)
  await retype(page, '前の文', '直した文')
  await page.keyboard.press('Enter')
  await expect.poll(() => on(page, a => a.calls.filter(c => c.op === 'records.act').length)).toBeGreaterThan(0)
  await on(page, a => a.release())
  await expect(LINE(page, '直した文')).toBeVisible()
  await page.waitForTimeout(400)
  await expect(page.locator('.line-text')).toHaveText('直した文')
})

test('直した文が保存できなかった時は、［この台本で進める］を押しても先へ進まず、わけを出す', async ({ page }) => {
  const ask = RUN('ask', 2, { waitId: 'w1', question: '進みますか？', choices: [{ id: 'ok', label: 'この台本で進める' }], freeText: false })
  await alone(page, { state: 'script', fields: { script_1: 'Q 前の文', script_2: 'Q 二つ目' }, run: { step: 'script_write', events: [RUN('run_started', 1, { step: { name: 'script_write', label: '台本' }, record: { id: 'episode-1' } }), ask] } })
  await on(page, a => { a.refuse = 'いまは直せません' })
  await retype(page, '前の文', '直した文')
  await page.getByRole('button', { name: 'この台本で進める' }).click()
  await expect(page.getByRole('alert')).toContainText('書いた文：「直した文」')
  expect(await on(page, a => a.calls.filter(c => c.op === 'runs.answer').length)).toBe(0)
  // A later correction that is saved does not hide it; closed by the person, they can go on with the script as it is.
  await on(page, a => { a.refuse = null })
  await retype(page, '二つ目', '直せた文')
  await page.keyboard.press('Enter')
  await expect(LINE(page, '直せた文')).toBeVisible()
  await page.getByRole('button', { name: 'この台本で進める' }).click()
  await expect(page.getByRole('alert')).toContainText('書いた文：「直した文」')
  await page.waitForTimeout(300)
  expect(await on(page, a => a.calls.filter(c => c.op === 'runs.answer').length)).toBe(0)
  await page.getByRole('button', { name: '閉じる' }).click()
  await page.getByRole('button', { name: 'この台本で進める' }).click()
  await expect.poll(() => on(page, a => a.calls.filter(c => c.op === 'runs.answer').length)).toBe(1)
})

test('直してすぐほかの回を開いても、直した文は元の回に保存される', async ({ page }) => {
  await alone(page, { state: 'script', fields: { script_1: 'Q 前の文', script_2: 'Q 二つ目' } })
  await on(page, a => a.hold())
  await retype(page, '前の文', '直した文')
  await page.keyboard.press('Enter')
  // A second one waits behind the first when the person leaves.
  await retype(page, '二つ目', '直した二つ目')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: /第0回/ }).click()
  await expect(page.getByRole('heading', { name: '第0回' })).toBeVisible()
  await on(page, a => a.release())
  await expect.poll(() => on(page, a => a.calls.filter(c => c.op === 'records.act').map(c => c.args.recordId))).toEqual(['episode-1', 'episode-1'])
  await page.getByRole('button', { name: /第1回/ }).click()
  await expect(LINE(page, '直した文')).toBeVisible()
  await expect(LINE(page, '直した二つ目')).toBeVisible()
})

test('書きかけの答えは、ほかの段階を見て戻っても残っている', async ({ page }) => {
  const ask = RUN('ask', 1, { waitId: 'w1', question: 'どの案で行きますか？', choices: [{ id: 't1', label: '案1で行く' }], freeText: true })
  await alone(page, { state: 'topic', fields: {}, run: { step: 'topic_pick', events: [ask] } })
  await page.getByLabel('ほかの考えを書いて答える').fill('書きかけ')
  await page.getByRole('button', { name: '② 専門家', exact: true }).click()
  await page.getByRole('button', { name: '① ネタ', exact: true }).click()
  await expect(page.getByLabel('ほかの考えを書いて答える')).toHaveValue('書きかけ')
})

test('終わった段階には、答えるボタンが残らない（その段階の問いが開いたままでも）', async ({ page }) => {
  const events = [RUN('show', 1, { shape: 'prep_plan', data: PLAN }), RUN('ask', 2, { waitId: 'w1', question: '進みますか？', choices: [{ id: 'go', label: 'この予定で台本に進む' }], freeText: false })]
  await alone(page, { state: 'script', fields: { record_date: '2026-12-26', script_1: 'Q 文' }, run: { step: 'prep', events } })
  await page.getByRole('button', { name: '③ 準備', exact: true }).click()
  await expect(page.locator('.plan-item')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'この予定で台本に進む' })).toHaveCount(0)
})

test('印をつけるボタンを押す間にほかの印が変わっても、その印を消さない', async ({ page }) => {
  await alone(page, { state: 'prep', fields: { record_date: '2026-12-26' }, run: { step: 'prep', events: [RUN('show', 1, { shape: 'prep_plan', data: PLAN })] } })
  const box = (await page.getByRole('checkbox', { name: '技術に頼む' }).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await on(page, a => a.change({ studio_booked: true }))
  await page.waitForTimeout(600)
  await page.mouse.up()
  await expect(page.getByRole('checkbox', { name: '技術に頼む' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('checkbox', { name: '部屋を予約する' })).toHaveAttribute('aria-checked', 'true')
})

test('文字の行を Tab で移っても、キーボードの場所を見失わない', async ({ page }) => {
  await alone(page, { state: 'script', fields: { script_1: 'Q 一つ目\n- 二つ目' } })
  await LINE(page, '一つ目').focus()
  await page.keyboard.press('Tab')
  await page.waitForTimeout(300)
  await expect(LINE(page, '二つ目')).toBeFocused()
})
