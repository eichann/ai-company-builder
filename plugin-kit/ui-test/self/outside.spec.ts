/**
 * The part `outside` (ui-parts/acb/outside.js) in Chromium, on a stand-in for the bridge: the line that says as of when
 * copied records are, and one more reading of the screen when what changed outside has come. Two made-up companies'
 * systems, one with a 業務の関数 and one without, so that nothing in the part is one plugin's.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test as base, type Page } from '@playwright/test'

const PARTS = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui-parts')
const js = (file: string) => `<script>${readFileSync(join(PARTS, file), 'utf8')}</script>`

interface Stand { name: string; state: 'read' | 'reading' | 'not-read'; readAt: string | null }
interface Answer { ok: boolean; data?: unknown; error?: { code: string; message: string } }
interface Part { el: HTMLElement; load(): Promise<void> }
interface World { outside: Stand | null; total: number; offline: boolean; moved: number; loadFails: boolean; calls: string[]; slow: (() => void)[] | null; slowAsk: (() => void)[] | null }
interface PartWindow {
  world: World
  copied: Part
  acbUi: { el(tag: string, attrs?: Record<string, unknown> | null, ...c: unknown[]): HTMLElement; draw(root: Element, ...c: unknown[]): void; outside: ((o: unknown) => Part) & { steady(call: () => Promise<Answer>): Promise<Answer> } }
}

/** Two subjects: what is copied, from where, and how its total is made. */
const SUBJECTS = [
  { name: '見本CRM', type: 'deal', title: '今月の見込み', op: 'compute.run' },
  { name: '見本デスク', type: 'ticket', title: '返事待ちの件数', op: 'records.count' },
] as const
type Subject = (typeof SUBJECTS)[number]
const NOW = '2026-12-27T05:10:00Z' // 14:10 in Japan
const at = (state: Stand['state'], readAt: string | null = '2026-12-27T05:02:00Z') => (s: Subject): Stand => ({ name: s.name, state, readAt })

const test = base.extend<{ failures: string[] }>({
  failures: [async ({ page }, use) => {
    const failures: string[] = []
    page.on('pageerror', e => failures.push(e.message))
    await use(failures)
    expect(failures).toEqual([])
  }, { auto: true }],
})

/** A screen of the subject as a plugin's writer makes one. */
async function open(page: Page, s: Subject, first: Stand | null, more: Partial<World> = {}, now = NOW): Promise<void> {
  await page.clock.install({ time: new Date(now) })
  await page.setContent(`<!doctype html><html lang="ja"><body><main id="app"></main>${js('acb/base.js')}${js('acb/outside.js')}</body></html>`)
  await page.evaluate(({ s, first, more }) => {
    const w = window as unknown as PartWindow
    w.world = { outside: first, total: 100, offline: false, moved: 0, loadFails: false, calls: [], slow: null, slowAsk: null, ...more }
    const refused = (code: string): Answer => ({ ok: false, error: { code, message: 'できませんでした' } })
    const call = async (op: string, args: Record<string, unknown>): Promise<Answer> => {
      const { world } = w
      world.calls.push(op === 'records.query' && args.limit === 1 ? 'ask' : op)
      if (world.offline) return refused('OFFLINE')
      const total = world.total
      const stands = world.outside
      if (op === 'records.query' && world.slowAsk) await new Promise<void>(done => world.slowAsk!.push(done))
      if (op !== 'records.query' && world.slow) await new Promise<void>(done => world.slow!.push(done))
      if (op === 'compute.run' && world.moved > 0) { world.moved--; return refused('COMPUTE_CHANGED') }
      if (op === 'records.query') return { ok: true, data: { total: 1, records: [], ...(stands ? { outside: stands } : {}) } }
      return { ok: true, data: { answer: total } }
    }
    const { el, draw, outside } = w.acbUi
    w.copied = outside({
      ask: () => call('records.query', { type: s.type, limit: 1 }),
      load: async () => {
        const got = await outside.steady(() => call(s.op, { type: s.type }))
        if (!got.ok || w.world.loadFails) throw new Error(got.error?.code ?? '読めませんでした')
        draw(document.getElementById('app')!, el('h1', {}, s.title), w.copied.el, el('p', { class: 'total' }, String((got.data as { answer: number }).answer)), el('input', { 'aria-label': 'メモ', value: '' }))
      },
    })
  }, { s, first, more })
}
const load = (page: Page) => page.evaluate(() => (window as unknown as PartWindow).copied.load().then(() => 'ok', (e: Error) => e.message))
const change = (page: Page, to: Partial<World>) => page.evaluate(t => { Object.assign((window as unknown as PartWindow).world, t) }, to)
const calls = (page: Page) => page.evaluate(() => (window as unknown as PartWindow).world.calls.splice(0))
const line = (page: Page) => page.locator('.acb-ui-outside')
const total = (page: Page) => page.locator('.total')

for (const s of SUBJECTS) {
  test.describe(s.name, () => {
    test('古い合計をすぐ出し、読み終わったら1回だけ読み込み直す。打ちかけの文は残り、その後は何も聞かない', async ({ page }) => {
      await open(page, s, at('reading')(s))
      expect(await load(page)).toBe('ok')
      await expect(total(page)).toHaveText('100')
      await expect(line(page)).toHaveText(`${s.name} の 14:02 の内容です。新しい内容を読んでいます`)
      expect(await calls(page)).toEqual(['ask', s.op])
      await page.getByLabel('メモ').fill('打ちかけ')
      await page.clock.runFor(3_000)
      expect(await calls(page)).toEqual(['ask'])
      await change(page, { outside: at('read', '2026-12-27T05:10:00Z')(s), total: 250 })
      await page.clock.runFor(4_500)
      await expect(total(page)).toHaveText('250')
      await expect(line(page)).toHaveText(`${s.name} の 14:10 の内容です`)
      await expect(page.getByLabel('メモ')).toHaveValue('打ちかけ')
      expect(await calls(page)).toEqual(['ask', s.op])
      await page.clock.runFor(30 * 60_000)
      expect(await calls(page)).toEqual([])
    })

    test('もう読んである時は、1行だけ出して聞き直さない。写しでない記録には何も出さない', async ({ page }) => {
      await open(page, s, at('read')(s))
      await load(page)
      await expect(line(page)).toHaveText(`${s.name} の 14:02 の内容です`)
      await change(page, { outside: null })
      await load(page)
      await expect(line(page)).toHaveText('')
      await calls(page)
      await page.clock.runFor(10 * 60_000)
      expect(await calls(page)).toEqual([])
    })
  })
}

const [crm, desk] = SUBJECTS

test('1行の文は、本体の「記録の一覧」と同じ（同じ表を、両方の試験が読む）', async ({ page }) => {
  const said = JSON.parse(readFileSync(resolve(PARTS, '..', '..', 'shared', 'testing', 'outside-line.json'), 'utf8')) as { now: string; lines: { state: Stand['state']; readAt: string | null; text: string }[] }
  expect(said.lines.length).toBeGreaterThanOrEqual(8)
  await open(page, desk, null, {}, said.now)
  for (const { text, ...stand } of said.lines) {
    await change(page, { outside: { name: desk.name, ...stand } })
    await load(page)
    await expect(line(page)).toHaveText(text.replace('{name}', desk.name))
  }
})

test('計算の間に記録が変わったら、1回だけ計算し直す。2回続けば止まり、読み終わった後に自分で出し直す', async ({ page }) => {
  await open(page, crm, at('reading')(crm), { moved: 1 })
  expect(await load(page)).toBe('ok')
  expect(await calls(page)).toEqual(['ask', 'compute.run', 'compute.run'])
  await change(page, { moved: 2 })
  expect(await load(page)).toBe('COMPUTE_CHANGED')
  expect(await calls(page)).toEqual(['ask', 'compute.run', 'compute.run'])
  await change(page, { outside: at('read', '2026-12-27T05:10:00Z')(crm), total: 250 })
  await page.clock.runFor(3_000)
  await expect(total(page)).toHaveText('250')
})

test('ほかの断りは、計算し直さずにそのまま返す', async ({ page }) => {
  await open(page, crm, at('read')(crm), { offline: true })
  expect(await load(page)).toBe('OFFLINE')
  expect(await calls(page)).toEqual(['ask', 'compute.run'])
})

test('読んでいる間は、だんだん間をあけて聞く（長くて30秒おき）。続けて3回答えが無ければやめて、そう言う', async ({ page }) => {
  await open(page, desk, at('reading')(desk))
  await load(page)
  await calls(page)
  await page.clock.runFor(5 * 60_000)
  const asked = await calls(page)
  expect(asked.length).toBeGreaterThanOrEqual(10)
  expect(asked.length).toBeLessThanOrEqual(16)
  await change(page, { offline: true })
  await page.clock.runFor(10 * 60_000)
  expect(await calls(page)).toEqual(['ask', 'ask', 'ask'])
  await expect(line(page)).toHaveText('見本デスク の 14:02 の内容です。新しい内容は、いまは読めませんでした')
})

test('読み込み直しに失敗したら、前の内容と前の時刻のまま、そう言う', async ({ page }) => {
  await open(page, desk, at('reading')(desk))
  await load(page)
  await change(page, { outside: at('read', '2026-12-27T05:10:00Z')(desk), total: 250, loadFails: true })
  await page.clock.runFor(3_000)
  await expect(line(page)).toHaveText('見本デスク の 14:02 の内容です。新しい内容は、開き直すと出ます')
  await expect(total(page)).toHaveText('100')
})

test('画面からの読み込みに失敗した時も、出ている内容より新しい時刻は言わない', async ({ page }) => {
  await open(page, desk, at('read')(desk))
  await load(page)
  await change(page, { outside: at('read', '2026-12-27T05:10:00Z')(desk), loadFails: true })
  expect(await load(page)).not.toBe('ok')
  await expect(line(page)).toHaveText('見本デスク の 14:02 の内容です')
})

test('聞き直しの答えを待つ間に画面が読み込んだら、古い答えは捨てる', async ({ page }) => {
  await open(page, desk, at('reading')(desk))
  await load(page)
  await change(page, { slowAsk: [] })
  await page.clock.runFor(3_000)
  // Its answer ("reading") is on its way; meanwhile the screen loads, and all is read.
  await page.evaluate(now => { const { world } = window as unknown as PartWindow; (window as unknown as { late: (() => void)[] }).late = world.slowAsk!; Object.assign(world, { slowAsk: null, outside: now }) }, at('read', '2026-12-27T05:10:00Z')(desk))
  await load(page)
  await calls(page)
  await page.evaluate(() => { (window as unknown as { late: (() => void)[] }).late.forEach(go => go()) })
  await page.clock.runFor(60_000)
  expect(await calls(page)).toEqual([])
  await expect(line(page)).toHaveText('見本デスク の 14:10 の内容です')
})

test('保存の後の読み込みが重なっても1つずつ。前の聞き直しは残らず、古い合計が後から出ない', async ({ page }) => {
  await open(page, desk, at('reading')(desk))
  await load(page)
  await calls(page)
  await change(page, { slow: [] })
  // Two saves while the first one's reading is still on its way: that one, and one more for both.
  const done = page.evaluate(async () => {
    const w = window as unknown as PartWindow
    const first = w.copied.load()
    while (!w.world.slow!.length) await Promise.resolve()
    w.world.total = 250
    const rest = [w.copied.load(), w.copied.load()]
    // Time for the others to begin, if they would; the newest answers first.
    for (let i = 0; i < 100; i++) await Promise.resolve()
    const held = w.world.slow!
    w.world.slow = null
    held.reverse().forEach(go => go())
    await Promise.all([first, ...rest])
  })
  await done
  expect(await calls(page)).toEqual(['ask', 'records.count', 'ask', 'records.count'])
  await expect(total(page)).toHaveText('250')
  await page.clock.runFor(3_000)
  expect(await calls(page)).toEqual(['ask'])
})
