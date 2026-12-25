/**
 * Every screen of the plugin, in every place the app shows it (tab, each record section on the sample's
 * records, file actions): it loads in the app's frame, gets its bridge, and runs without a console error,
 * a CSP refusal, a request leaving the machine or a call the bridge refuses as not this screen's, and never shows
 * 「null」 or 「undefined」 to a member (a field with no value, put on screen as it came), nor an error and nothing else.
 * Then the screens a company sees on the day it starts, with no record at all: the same, and not a blank page.
 * `acb-kit test-ui` runs it for every plugin; the plugin repository's CI requires it to pass before merge.
 */
import { expect, pluginUnderTest, test, watch } from './fixtures'
import { loadPlugin, onTheFirstDay } from '../src/load'
import { FRAME_MIN_WIDTH, slotsOf, startPreviewServer } from '../src/preview-server'
import type { Page } from '@playwright/test'
import { ERROR_PLACES, lookNotes, onlyAnError, readSaid, readScreen } from '../src/screen-look'
import { strayEmptyValues } from '../src/screen-text'

const { dir, data } = pluginUnderTest()
const loaded = loadPlugin(dir, data)
const slots = slotsOf(loaded)
const stateNames = [...new Set(Object.values(loaded.world.types).flatMap(t => t.states))]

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
    // An error the screen caught and showed is on no console: with the sample's records, it is all the person would see.
    const refusals = kit.calls().flatMap(c => (c.message ? [c.message] : []))
    const error = () => frame.locator('body').evaluate(readSaid, ERROR_PLACES).then(said => onlyAnError(said, refusals))
    await expect.poll(error, { message: '画面にエラーの文しか出ていません', timeout: 3000 }).toBeNull()
    // Told, never failed: the look of a screen in use is its plugin's to change.
    for (const note of lookNotes(await frame.locator('body').evaluate(readScreen), stateNames)) console.log(`見た目の注意: ${slot.label}: ${note}`)
  })
}

// A section of a record has no first day: it is only shown on a record.
for (const slot of slotsOf(onTheFirstDay(loadPlugin(dir, data)))) {
  test(`記録がまだ1件もない会社の ${slot.label}: エラーなく開き、真っ白でない`, async ({ page }) => {
    const server = await startPreviewServer(onTheFirstDay(loadPlugin(dir, data)))
    try {
      const kit = await watch(page, server)
      const body = (await kit.open(slot.id)).locator('body')
      await kit.settle()
      // An error the screen shows with the sample's records too is said once, by the test above: only what is new here fails.
      let also: string[] = []
      if (kit.problems().length) {
        test.setTimeout(test.info().timeout + 30_000)
        also = await sampleProblems(page, slot.id)
        test.skip(kit.problems().every(p => also.includes(p)), '記録のある見本でも同じエラーが出ています（上の試験で言っています）')
      }
      const look = () => body.evaluate(b => {
        const seen = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
        // What is left without the headings and the things to press: does the screen say anything to who opens it?
        const words = document.createTreeWalker(b, NodeFilter.SHOW_TEXT)
        let said = ''
        for (let n = words.nextNode(); n; n = words.nextNode()) {
          const at = n.parentElement!
          if (seen(at) && !at.closest('h1, h2, h3, h4, h5, h6, button, [role=button], [role=tab], a, label, select, th, script, style')) said += n.textContent!.trim()
        }
        return {
          blank: (b as HTMLElement).innerText.trim() === '' && !Array.from(b.querySelectorAll('input, textarea, img, svg, canvas')).some(seen),
          loading: [b, ...Array.from(b.querySelectorAll('[aria-busy=true]'))].some(e => e.getAttribute('aria-busy') === 'true' && seen(e)),
          said,
        }
      })
      // The last answer is in, but the screen may still be drawing it.
      let shown = await look()
      for (const until = Date.now() + 10_000; (shown.blank || shown.loading) && Date.now() < until; shown = await look()) await page.waitForTimeout(200)
      expect(kit.problems().filter(p => !also.includes(p)), '記録がまだない会社で、画面でエラーが出ました').toEqual([])
      expect(strayEmptyValues(await body.innerText())).toEqual([])
      expect(shown.blank, '記録がまだない会社では、画面が真っ白です。まだ何もないことと、最初に何をすればよいかを出してください').toBe(false)
      expect(shown.loading, '記録がまだない会社では、画面が「読み込み中」（aria-busy）のまま終わりません').toBe(false)
      if (/^(?:読み込|よみこ|loading)/i.test(shown.said)) console.log(`確かめてください: 記録がまだない会社の ${slot.label} は「${shown.said.slice(0, 30)}」のままです。読み込みが終わっているか、見てください`)
      if (shown.said === '') console.log(`確かめてください: 記録がまだない会社の ${slot.label} には、見出しとボタンのほかに文がありません。最初に何をすればよいかが分かるか、見てください`)
    } finally { await server.close() }
  })
}

/** The errors a screen shows with the sample's records (opened beside it, in another page). */
async function sampleProblems(page: Page, slotId: string): Promise<string[]> {
  const server = await startPreviewServer(loadPlugin(dir, data))
  const other = await page.context().newPage()
  try {
    const kit = await watch(other, server)
    await kit.open(slotId)
    await kit.settle()
    return kit.problems()
  } finally {
    await other.close()
    await server.close()
  }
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
