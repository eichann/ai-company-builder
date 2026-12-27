// The Electron side of tests/browser-reading-electron.test.ts: a read run that starts on one page, presses its link and ends
// on another, and what the AI that reads for the person is then given (electron/features/browser/reading.ts): that page's
// words and its picture. The operator is a script and the reading a stand-in: nothing here tells how well an AI reads.
import { nativeImage } from 'electron'
import { wireBrowserBrowse } from '../../electron/features/browser/browse'
import { createCarriedValues } from '../../electron/features/browser/carried-values'
import { createBrowserContext } from '../../electron/features/browser/context'
import { browserPartition } from '../../electron/features/browser/controller'
import type { BrowserLinesAnswer } from '../../electron/features/browser/lines-api'
import type { PreviewOperator } from '../../electron/features/browser/preview'
import { READING_ANSWERS, READING_CASES } from './reading-pages'
import { runScenarios, shell } from './scenarios'

const SCOPE = { userId: 'u-1', companyId: 'company-1', conversationId: 'c-1' }
const RUN = `bo_${'4c'.repeat(16)}`
const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })

/** The colour in the middle of a picture, as `r,g,b` rounded to 0 or 1 of full. */
function middle(jpeg: Uint8Array): string {
  const image = nativeImage.createFromBuffer(Buffer.from(jpeg))
  const { width, height } = image.getSize()
  const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4
  const [b, g, r] = image.toBitmap().subarray(at, at + 3)
  return [r, g, b].map(v => Math.round(v / 255)).join(',')
}

async function reads(id: string, link: string) {
  const win = shell.open({ partition: browserPartition(`reading-${id}`, SCOPE.companyId, 'op.test'), site: { host: 'op.test', level: 'read', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await win.whenLoaded!(new AbortController().signal)
  await win.webContents.loadURL('https://op.test/reading/')
  let given: { material: { page: { outside: string } }; image: Uint8Array | null } | null = null
  let pressed = false
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return { ok: true, cli: { path: '/bin/true', pathDirs: [] } } },
    async step(job) {
      if (job.prompt === 'reading') {
        given = { material: job.material as never, image: job.image?.data ?? null }
        return { ok: true, text: JSON.stringify({ lines: [1], says: '読みました', choice: 1 }) }
      }
      if (pressed) return { ok: true, text: JSON.stringify({ do: 'done', result: '読みました', unread: [] }) }
      pressed = true
      const { elements } = (job.material as { page: { elements: Array<{ ref: number; name: { outside: string } }> } }).page
      return { ok: true, text: JSON.stringify({ do: 'click', ref: elements.find(e => e.name.outside === link)?.ref ?? -1 }) }
    },
  }
  const { browse, card } = wireBrowserBrowse({
    aiSwitch: () => true, userId: () => SCOPE.userId, context: createBrowserContext({ userId: () => SCOPE.userId, aiSwitch: () => true }),
    stopped: () => false, window: () => win.browse, registered: () => true, operator: () => operator, cliPath: () => '/bin/true', parentEnv: () => ({}), carried: createCarriedValues({ first: 1 }),
    api: { async runStart() { return ok({ runId: RUN, leaseMs: 120_000 }) }, async runContinue() { return ok({}) }, async runFinish() { return ok({}) } },
  })
  const { words } = await browse({ ...SCOPE, site: 'op.test', task: link, items: [], answers: READING_ANSWERS, signal: new AbortController().signal })
  const reading = card(SCOPE.userId, SCOPE.companyId, RUN)?.reading
  const at = win.webContents.getURL()
  win.close()
  const seen = given as { material: { page: { outside: string } }; image: Uint8Array | null } | null
  return { id, words, lines: seen?.material.page.outside ?? null, middle: seen?.image ? middle(seen.image) : null, ground: reading?.grounds[0] ?? null, at, pictured: reading?.screen !== undefined }
}

runScenarios({
  readings: async () => {
    const all = []
    for (const c of READING_CASES) all.push(await reads(c.id, c.link))
    return all
  },
})
