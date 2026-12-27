// The Electron side of tests/browser-one-row-electron.test.ts: one row read off a site's page, checked and pressed once by
// the member, entered into another page, read back there, and the same request made again. The read run is the real one
// (electron/features/browser/browse.ts) and so is the list's (./rows-list.ts); the AI is a script. One join is made here and
// not by the app: the values read go into the list's file by hand (./sample-stages.ts '3', '4').
import { wireBrowserBrowse } from '../../electron/features/browser/browse'
import { createCarriedValues } from '../../electron/features/browser/carried-values'
import { createBrowserContext } from '../../electron/features/browser/context'
import { browserPartition } from '../../electron/features/browser/controller'
import type { BrowserLinesAnswer } from '../../electron/features/browser/lines-api'
import type { PreviewOperator } from '../../electron/features/browser/preview'
import { LIST_SUBJECTS, openRowsList, rowStates } from './rows-list'
import { dir, runScenarios, shell } from './scenarios'

const SCOPE = { userId: 'u-1', companyId: 'company-1', conversationId: 'c-1' }
const LABELS = ['品番', '金額']
const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })

/** Says it is done with the page it is shown, and points at the cell under each heading in the table's last row. */
const reader: PreviewOperator = {
  model: 'm',
  async resolve() { return { ok: true, cli: { path: '/bin/true', pathDirs: [] } } },
  async step(job) {
    if (job.prompt !== 'point') return { ok: true, text: JSON.stringify({ do: 'done', result: '読みました', unread: [] }) }
    const lines = (job.material as { page: { outside: string } }).page.outside.split('\n').map(l => l.replace(/^\d+: /, '').split(' | '))
    const head = lines.findIndex(l => LABELS.every(x => l.includes(x)))
    const row = lines.findLastIndex(l => l.length === lines[head]?.length)
    return { ok: true, text: JSON.stringify({ answers: LABELS.map((label, i) => ({ item: i + 1, line: row > head ? row + 1 : null, words: row > head ? lines[row][lines[head].indexOf(label)] : '', altered: false })) }) }
  },
}

let runs = 0
/** One read run on `at`: the values it kept for the consultation. */
async function read(at: string): Promise<{ values: Array<{ label: string; text: string }>; words: string }> {
  const win = shell.open({ partition: browserPartition(`reader-${++runs}`, SCOPE.companyId, 'op.test'), site: { host: 'op.test', level: 'read', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await win.whenLoaded!(new AbortController().signal)
  await win.webContents.loadURL(`https://op.test${at}`)
  const carried = createCarriedValues({ first: 1 })
  const { browse } = wireBrowserBrowse({
    aiSwitch: () => true, userId: () => SCOPE.userId, context: createBrowserContext({ userId: () => SCOPE.userId, aiSwitch: () => true }),
    stopped: () => false, window: () => win.browse, registered: () => true, operator: () => reader, cliPath: () => '/bin/true', parentEnv: () => ({}), carried,
    api: { async runStart() { return ok({ runId: `bo_${String(runs).padStart(32, 'a')}`, leaseMs: 120_000 }) }, async runContinue() { return ok({}) }, async runFinish() { return ok({}) } },
  })
  const { words } = await browse({ ...SCOPE, site: 'op.test', task: '最後の行を読む', items: LABELS, signal: new AbortController().signal })
  const values = LABELS.flatMap((_, i) => { const v = carried.find(SCOPE, i + 1); return v ? [{ label: v.label, text: v.text }] : [] })
  win.close()
  return { values, words }
}

runScenarios({
  row: async (sites) => {
    const from = await read('/rows/orders')
    const text = (label: string) => from.values.find(v => v.label === label)?.text ?? ''
    const list = await openRowsList({ shell, sites, dir, name: 'one-row', subject: LIST_SUBJECTS.goods, csv: `品名,場所,取得額\r\n${text('品番')},会議室,${text('金額')}\r\n` })
    let atPress: number | null = null
    await list.start()
    const end = await list.drive({ first: () => { atPress ??= list.site().length } })
    const written = { atPress, phase: end?.phase ?? null, states: rowStates(end), presses: list.log.filter(l => l === 'press').length, site: list.site().map(s => s.body) }
    const back = await read('/rows/kept')
    await list.start()
    const again = await list.drive()
    return { from, written, back, again: { phase: again?.phase ?? null, states: rowStates(again), presses: list.log.filter(l => l === 'press').length, site: list.site().length } }
  },
})
