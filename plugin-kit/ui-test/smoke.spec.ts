/**
 * Every screen of the plugin, in every place the app shows it (tab, each record section on the sample's
 * records, file actions): it loads in the app's frame, gets its bridge, and runs without a console error,
 * a CSP refusal, a request leaving the machine or a call the bridge refuses as not this screen's, and never shows
 * 「null」 or 「undefined」 to a member (a field with no value, put on screen as it came).
 * `acb-kit test-ui` runs it for every plugin; the plugin repository's CI requires it to pass before merge.
 */
import { expect, pluginUnderTest, test } from './fixtures'
import { loadPlugin } from '../src/load'
import { FRAME_MIN_WIDTH, slotsOf } from '../src/preview-server'
import { strayEmptyValues } from '../src/screen-text'

const { dir, data } = pluginUnderTest()
const slots = slotsOf(loadPlugin(dir, data))

test('the plugin has a screen to test', () => {
  expect(slots.length, 'plugin.yaml の ui に画面がありません').toBeGreaterThan(0)
})

for (const slot of slots) {
  test(`${slot.label}: loads and calls the bridge cleanly`, async ({ kit }) => {
    const frame = await kit.open(slot.id)
    await kit.settle()
    // The screen's own errors first: a script that did not load calls nothing, and that is the reason to read.
    expect(kit.problems(), '画面でエラーが出ました').toEqual([])
    expect(kit.calls().length, '画面が橋を一度も呼びませんでした（acb-bridge.js を読み込んでいますか）').toBeGreaterThan(0)
    expect(strayEmptyValues(await frame.locator('body').innerText())).toEqual([])
  })
}

test('下見の画面の枠は、表がはみ出さない幅（800px 以上）をとる', async ({ kit, page }) => {
  await kit.open(slots[0].id)
  const width = await page.locator('#frame').evaluate(e => e.getBoundingClientRect().width)
  expect(width).toBeGreaterThanOrEqual(FRAME_MIN_WIDTH)
})

test('送る途中で変わってしまう値は、下見でもアプリと同じに断る', async ({ kit, page }) => {
  await page.addInitScript(() => addEventListener('message', e => { if (e.ports[0]) (window as unknown as { port: MessagePort }).port = e.ports[0] }))
  const frame = await kit.open(slots[0].id)
  await kit.settle()
  const answers = await frame.locator('body').evaluate(async () => {
    const { port } = window as unknown as { port: MessagePort }
    const looped: unknown[] = []
    looped.push(looped)
    const send = (id: string, op: string, args: unknown) => new Promise<unknown>(resolve => {
      port.addEventListener('message', e => { if (e.data.id === id) resolve(e.data.error?.message ?? 'ok') })
      port.postMessage({ id, op, args })
    })
    const ask = (id: string, limit: unknown) => send(id, 'records.query', { limit })
    return Promise.all([ask('v1', NaN), ask('v2', undefined), ask('v3', new Date(0)), ask('v4', new Array(2)), ask('v5', Object.assign([1], { note: 'x' })), ask('v6', looped), ask('v7', 1), send('v8', 'records.query', undefined)])
  })
  // The last two are carried — no arguments at all is a call with none — and the server's table answers them (no type was given).
  expect(answers).toEqual([...Array.from({ length: 6 }, () => 'args must be JSON'), 'type', 'type'])
})
