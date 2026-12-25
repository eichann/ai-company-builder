// The Electron side of tests/browser-list-electron.test.ts. The same input for each row of a CSV
// (electron/features/browser/list-work.ts), carried through the app's real window: the tool's
// request, the file, one run of the real write task a row (work.ts) with a scripted operator, the card's presses, to the last
// row. Two pages that have nothing in common (./sites.ts `/rows/…`): a form the browser submits, and a page that saves by
// itself and writes a day its own way. The server's applications and the OS keychain are stood in for.
// Writes `<BROWSER_TEST_DIR>/result.json`: for each page what happened, or why it did not go through.
import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { createBrowserWorkTool } from '../../electron/browser-request/inspect-tool'
import { createRunAttachments } from '../../electron/features/browser/attach-files'
import { createBrowserContext } from '../../electron/features/browser/context'
import { browserPartition } from '../../electron/features/browser/controller'
import { startListFromFile } from '../../electron/features/browser/list-ipc'
import { createBrowserListStore } from '../../electron/features/browser/list-store'
import { wireBrowserLists, type KeptList } from '../../electron/features/browser/list-work'
import type { BrowserLinesAnswer } from '../../electron/features/browser/lines-api'
import type { PreviewOperator } from '../../electron/features/browser/preview'
import { wireBrowserWork } from '../../electron/features/browser/work'
import { readCsvTable } from '../../shared/browser-csv'
import { createListServer } from '../browser-list-server'
import { startSites, type Sites } from './sites'

const dir = process.env.BROWSER_TEST_DIR!
const [port, evilPort, udpPort] = (process.env.BROWSER_TEST_PORTS ?? '').split(',').map(Number)
// Never the app in front on the Mac it runs on.
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))

/** Nothing about the list moved for this long: it is stuck. Not a limit for the whole list, which ends when it says so. */
const STUCK_MS = 90_000
const COMPANY = 'company-1'

interface ListSubject { page: string; bind: Record<string, string>; csv: string; columns: Array<{ column: string; label: string }>; submit: string; done: string; more: string }
const LIST_SUBJECTS: Record<'goods' | 'seats', ListSubject> = {
  goods: {
    page: '/rows/goods', bind: { nm: '品物の名前', plc: '置き場所', amt: '金額' }, submit: '登録', done: '登録しました', more: 'もう1件',
    csv: '品名,場所,取得額,メモ\r\n机 A,会議室,"12,000",窓側\r\n机 B,事務室,"13,500",\r\n棚,会議室,"9,800",\r\n台車,事務室,"21,000",\r\n',
    columns: [{ column: '品名', label: '品物の名前' }, { column: '場所', label: '置き場所' }, { column: '取得額', label: '金額' }],
  },
  seats: {
    page: '/rows/seats', bind: { day: '日付', who: '講師' }, submit: '予約', done: '予約しました', more: '続けて予約',
    csv: '担当,日にち\r\n見本 一郎,2027/2/1\r\n見本 花子,2027/2/2\r\n見本 次郎,2027/2/3\r\n見本 三郎,2027/2/4\r\n',
    columns: [{ column: '日にち', label: '日付' }, { column: '担当', label: '講師' }],
  },
}

const shell = createBrowserWindowShell({ show: false, log: { warn: line => { console.log(String(line)) } } })

async function listScenario(sites: Sites, name: keyof typeof LIST_SUBJECTS) {
  const subject = LIST_SUBJECTS[name]
  // A window of its own: what goes wrong with one page never reaches the other.
  const win = shell.open({ partition: browserPartition(`user-${name}`, 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await win.whenLoaded!(new AbortController().signal)
  await win.webContents.loadURL(`https://op.test${subject.page}`)
  const before = sites.rows.length
  const root = path.join(dir, `lists${subject.page.replace(/\//g, '-')}`)
  fs.mkdirSync(path.join(root, 'company', '表'), { recursive: true })
  fs.mkdirSync(path.join(root, 'temp'), { recursive: true })
  fs.writeFileSync(path.join(root, 'company', '表', '一覧.csv'), subject.csv)

  const log: string[] = []
  const server = createListServer({ log })
  const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })
  let runs = 0
  const api = {
    async runStart() { return ok({ runId: `bo_${String(runs).padStart(32, '0')}`, leaseMs: 120_000 }) },
    async runContinue() { return ok({}) },
    async runFinish() { return ok({}) },
    async frameStart() {
      runs++
      return ok({
        runId: `bf_${String(runs).padStart(32, subject.submit === '登録' ? '0' : '1')}`, state: 'open', endReason: null, host: 'op.test', source: 'skill', skill: 'rows', planHash: `sha256:${'e'.repeat(64)}`,
        needsApproval: false, approval: 'pre_approved', createdAt: '', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), endedAt: null,
        frames: [{ frame: 1, method: 'POST', path: subject.page, query: null, fields: {}, max: 1, used: 0, left: 1, bind: subject.bind }], writes: [],
        approvalToken: null, afterRead: [], neverRead: [],
      })
    },
    async framePromise() { return ok({ made: true }) },
    async framePromiseAdd() { return ok({ added: 1 }) },
    async frameEnd() { return ok({}) },
    ...server.frames, ...server.requestsApi,
  }
  // It goes about the page as a person: each value under its heading, then the button; after a row, the way to the next.
  const answers: string[] = []
  let filled = new Set<string>()
  let sent = false
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return { ok: true, cli: { path: '/bin/true', pathDirs: [] } } },
    async step(job) {
      const m = job.material as { history: unknown[]; person: { values: Array<{ label: string; value: string }> }; page: { text: { outside: string }; elements: Array<{ ref: number; role: string; name: { outside: string } }> } }
      if (m.history.length === 0) { filled = new Set(); sent = false }
      const say = (o: Record<string, unknown>) => { answers.push(String(o.do)); return { ok: true as const, text: JSON.stringify(o) } }
      const el = (name: string) => m.page.elements.find(e => e.name.outside === name)
      const through = m.page.text.outside.includes(subject.done)
      if (sent) return through ? say({ do: 'done', result: subject.done, unread: [] }) : say({ do: 'stop', why: 'blocked', unread: [] })
      if (through && el(subject.more)) return say({ do: 'click', ref: el(subject.more)!.ref })
      const next = m.person.values.find(v => !filled.has(v.label))
      if (next) {
        const field = el(next.label)
        if (!field) return say({ do: 'stop', why: 'blocked', unread: [] })
        filled.add(next.label)
        return say(field.role === 'select' ? { do: 'select', ref: field.ref, option: next.value } : { do: 'type', ref: field.ref, text: next.value })
      }
      sent = true
      return say({ do: 'click', ref: el(subject.submit)?.ref })
    },
  }
  const works = wireBrowserWork({
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }),
    stopped: () => false, window: () => win.browse, reader: () => ({ async read() { return { status: 404, body: '' } }, closed: () => false }),
    registered: () => true, api: api as never, operator: () => operator, cliPath: () => '/bin/true', parentEnv: () => ({}),
    writeStartMs: 300,
  })
  const words: string[] = []
  let moved = () => {}
  const lists = wireBrowserLists({
    changed: () => moved(),
    server: () => 's', userId: () => 'u-1', api: api as never,
    work: async (input) => { const r = await works.work(input); words.push(r.words); return r },
    store: createBrowserListStore<KeptList>({ box: { available: () => true, encrypt: t => Buffer.from(t), decrypt: b => b.toString() }, dir: () => path.join(root, 'kept') }),
  })
  let card = ''
  const list = startListFromFile({ lists, readTable: readCsvTable, madeHere: () => false, files: (_c, companyRoot) => createRunAttachments({ companyRoot, tempRoot: path.join(root, 'temp'), readers: async () => [] }) })
  const tool = createBrowserWorkTool(async () => ({ words: 'not a list' }), ['op.test'], i => list({ ...i, companyId: COMPANY, conversationId: null, companyRoot: path.join(root, 'company'), onCard: (id) => { card = id } }))
  const told = await tool.execute({ site: 'op.test', task: '一覧を入れる', skill: 'rows', list: { file: '表/一覧.csv', columns: subject.columns } })

  const view = () => { const r = lists.view(COMPANY, card); return r.ok ? r.view : null }
  const firsts: unknown[] = []
  let respelled: unknown = null
  let sitesAtFirstCard: number | null = null
  const states = (v: ReturnType<typeof view>) => (v ? v.table.rows.map((_, i) => v.states[i]?.state ?? 'todo') : [])
  // The list says each time it moved, and that it is through once the last row's run gave the window back.
  let end = view()
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = new Promise<void>((resolve, reject) => {
      moved = resolve
      timer = setTimeout(() => reject(new Error(`the list is stuck: ${JSON.stringify([end?.phase, states(end), end?.stop, answers.slice(-5)])}`)), STUCK_MS)
    })
    try {
      const v = end = view()
      if (!v || v.phase === 'finished' || v.phase === 'stopped') break
      if (!v.busy && v.first?.places) {
        sitesAtFirstCard ??= sites.rows.length - before
        respelled ??= v.respelled ?? null
        firsts.push(v.first.places)
        await lists.act(COMPANY, card, { do: 'first', row: v.first.row, pressed: true })
      } else if (!v.busy && v.phase === 'rest') await lists.act(COMPANY, card, { do: 'press', edits: v.edits })
      await next
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    told, firsts, respelled, sitesAtFirstCard, runs, words, answers, log, phase: end?.phase ?? null, stop: end?.stop ?? null, states: states(end),
    site: sites.rows.slice(before),
  }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const sites = await startSites(dir, { site: port, evil: evilPort, udp: udpPort })
  const result: Record<string, unknown> = {}
  for (const name of ['goods', 'seats'] as const) {
    const from = Date.now()
    result[name] = await listScenario(sites, name).catch((error: unknown) => ({ error: error instanceof Error ? error.stack : String(error) }))
    // Shown by the test when the harness does not finish.
    console.log(name, Date.now() - from, 'ms')
  }
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(result))
  fs.renameSync(`${file}.tmp`, file)
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
