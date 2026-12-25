/**
 * Screen tests of a plugin, on the fake bridge. A plugin repository's own specs import from here:
 *
 *   import { test, expect } from '<core>/plugin-kit/ui-test/fixtures'
 *   test('the tab lists open deals', async ({ kit }) => {
 *     const frame = await kit.open('タブ')
 *     await expect(frame.getByText('みほん商事 新規導入')).toBeVisible()
 *   })
 *
 * `kit.open(label)` shows the first slot whose label contains `label` and returns the frame; `kit.calls()` is
 * every bridge call so far (op, ok, code); `kit.problems()` what the smoke test fails on;
 * `strayEmptyValues(await frame.locator('body').innerText())` each 「null」/「undefined」 the screen shows (the smoke
 * test checks each screen as it first opens; call it after a click that changes what is shown).
 */
import { test as base, expect, type FrameLocator, type Page } from '@playwright/test'
import { loadPlugin } from '../src/load'
import { startPreviewServer, type PreviewServer, type Slot } from '../src/preview-server'
import { demoRunsFor } from '../src/demo/runs-for'
import { sampleNow } from '../src/sample-clock'
import type { BridgeLogEntry } from '../src/fake-bridge'
import { MARKS_SHAPE, readMarkInput, type ScreenMark } from '../src/contract'
export { strayEmptyValues } from '../src/screen-text'

/** Codes that mean the screen called the bridge wrongly, `BUSY` for far too many calls at once (never a business answer like NOT_ALLOWED). */
export const CONTRACT_CODES = new Set(['PLUGIN_BRIDGE_REFUSED', 'UNKNOWN_OP', 'BAD_REQUEST', 'BUSY'])

export interface Kit {
  server: PreviewServer
  slots: Slot[]
  open(label: string): Promise<FrameLocator>
  calls(): BridgeLogEntry[]
  /** Console errors (CSP refusals included), page errors, requests that left 127.0.0.1, contract refusals. */
  problems(): string[]
  /** Wait until the screen stops calling the bridge (quiet for 600 ms, at most 10 s). */
  settle(): Promise<void>
  /**
   * The consultation's AI marks fields of a record on the open screen, exactly as ACB's app hands it to a screen
   * (`consult.events`: a `consult_show` of shape `acb_marks` with `{ recordId, fields, mark }`, client/shared/screen-events.ts).
   */
  mark(mark: ScreenMark): void
  /**
   * What a step's AI wrote through the plugin's operation (`update_deal` …), as `as` (default: the viewer), before the
   * screen reads it: it is then in `records.history` as the AI's write (`by: 'ai'`), the way the app tells it.
   */
  aiWrote(recordId: string, operation: string, fields: Record<string, string | number | boolean | null>, as?: string): Promise<void>
  /**
   * A file a step's run made for a record on the person's PC (a `.personal/` md・txt・html path; default: the viewer's):
   * `records.made_files` lists it and `documents.read` answers its paragraphs, as the app does. Again: the file changed.
   */
  madeFile(recordId: string, path: string, text: string, as?: string): void
}

export function pluginUnderTest(): { dir: string; data: string } {
  const dir = process.env.ACB_KIT_PLUGIN
  const data = process.env.ACB_KIT_DATA
  if (!dir || !data) throw new Error('ACB_KIT_PLUGIN と ACB_KIT_DATA が要ります（acb-kit test-ui から動かしてください）')
  return { dir, data }
}

export async function watch(page: Page, server: PreviewServer): Promise<Kit> {
  const problems: string[] = []
  page.on('console', m => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('pageerror', e => problems.push(`error: ${e.message}`))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith(server.url)) return route.continue()
    problems.push(`外への通信: ${url}`)
    return route.abort()
  })
  const kit: Kit = {
    server,
    slots: server.slots,
    calls: () => [...server.bridge.log],
    problems: () => [
      ...problems,
      ...server.bridge.log.filter(e => !e.ok && e.code && CONTRACT_CODES.has(e.code)).map(e => `橋が断った呼び出し: ${e.op}（${e.code}）`),
    ],
    async settle() {
      let last = -1
      let quietSince = Date.now()
      const start = Date.now()
      while (Date.now() - start < 10_000) {
        const n = server.bridge.log.length
        if (n !== last) { last = n; quietSince = Date.now() }
        if (n > 0 && Date.now() - quietSince > 600) return
        await page.waitForTimeout(100)
      }
    },
    mark(mark: ScreenMark) {
      const data = readMarkInput(mark)
      if (!data) throw new Error('印は { recordId, fields: [欄], mark: look / check / changed } です')
      server.consult.emit({ kind: 'consult_show', consultId: 'consult-kit-marks', shape: MARKS_SHAPE, data }, server.bridge.viewer)
    },
    madeFile(recordId, path, text, as) { server.bridge.madeFile(recordId, path, text, as) },
    async aiWrote(recordId, operation, fields, as = server.bridge.viewer) {
      const { world } = server
      const member = world.memberOf(as)
      const got = member && world.get(member, recordId)
      if (!member || !got || !got.ok) throw new Error(`記録「${recordId}」がありません`)
      const r = await world.runUpdate(member, { kind: 'ai' }, world.manifest.id, recordId, operation, { expectedVersion: got.value.record.version, fields })
      if (!r.ok) throw new Error(`AI の書き込みが断られました: ${String(r.body.error)}`)
    },
    async open(label: string) {
      const slot = server.slots.find(s => s.label.includes(label) || s.id === label)
      if (!slot) throw new Error(`画面「${label}」がありません（${server.slots.map(s => s.label).join(' / ')}）`)
      await page.goto(`${server.url}/?slot=${slot.id}`)
      const frame = page.frameLocator('#frame')
      await frame.locator('body').waitFor()
      return frame
    },
  }
  return kit
}

// A fresh sample company per test: a test that acts on a record never changes what the next one sees.
export const test = base.extend<{ kit: Kit; server: PreviewServer }>({
  server: async ({}, use, info) => {
    const { dir, data } = pluginUnderTest()
    // Pictures: the sample's day, else today, and the clock stands still. The same screen is then the same picture (src/look).
    const stillAt = info.project.name === 'shots' ? loadPlugin(dir, data).data.today ?? new Date().toLocaleDateString('sv-SE') : undefined
    const loaded = loadPlugin(dir, data, stillAt ? () => sampleNow(stillAt) : undefined)
    const server = await startPreviewServer(loaded, { runs: demoRunsFor(dir, loaded, process.env.ACB_KIT_DEMO ?? undefined), stillAt })
    await use(server)
    await server.close()
  },
  kit: async ({ page, server }, use, info) => {
    server.bridge.log.length = 0
    const kit = await watch(page, server)
    await use(kit)
    // A test that failed on something else says the screen's errors too: they are often why.
    const problems = kit.problems()
    if (info.status !== info.expectedStatus && problems.length) throw new Error(`この画面で出ていたエラー:\n${problems.map(p => `- ${p}`).join('\n')}`)
  },
})

export { expect }
