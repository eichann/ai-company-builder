// A list's rows carried through the app's real window, one subject at a time: the tool's request, the file, one run of the
// real write task a row (work.ts) with a scripted operator, and the card's presses. Two pages that have nothing in common
// (./sites.ts `/rows/…`): a form the browser submits, and a page that saves by itself and writes a day its own way. The
// server's applications and the OS keychain are stood in for. Used by ./list.ts and ./sample-through.ts.
import fs from 'node:fs'
import path from 'node:path'
import type { createBrowserWindowShell } from '../../electron/browser-window'
import { createBrowserWorkTool } from '../../electron/browser-request/inspect-tool'
import { createRunAttachments } from '../../electron/features/browser/attach-files'
import { wireAlreadyThere } from '../../electron/features/browser/already-there'
import { wireBrowserBrowse } from '../../electron/features/browser/browse'
import { createBrowserContext } from '../../electron/features/browser/context'
import { browserPartition } from '../../electron/features/browser/controller'
import { startListFromFile } from '../../electron/features/browser/list-ipc'
import { createBrowserListStore } from '../../electron/features/browser/list-store'
import { wireBrowserLists, type KeptList } from '../../electron/features/browser/list-work'
import type { BrowserLinesAnswer } from '../../electron/features/browser/lines-api'
import type { PreviewOperator } from '../../electron/features/browser/preview'
import { wireBrowserWork } from '../../electron/features/browser/work'
import { readCsvTable } from '../../shared/browser-csv'
import type { BrowserListAction, BrowserListView } from '../../shared/browser-list-card'
import { createListServer } from '../browser-list-server'
import type { Sites } from './sites'

/** Nothing about the list moved for this long: it is stuck. Not a limit for the whole list, which ends when it says so. */
const STUCK_MS = 90_000
const COMPANY = 'company-1'

export interface ListSubject { page: string; bind: Record<string, string>; csv: string; columns: Array<{ column: string; label: string }>; submit: string; done: string; more: string; /** The Skill names no field: every one of them is on the card. */ showAll?: true }
export const LIST_SUBJECTS: Record<'goods' | 'seats', ListSubject> = {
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

/** The rows of the list as they are now, in the table's order. */
export const rowStates = (v: BrowserListView | null): string[] => (v ? v.table.rows.map((_, i) => v.states[i]?.state ?? 'todo') : [])

export async function openRowsList(o: {
  shell: ReturnType<typeof createBrowserWindowShell>; sites: Sites; dir: string; subject: ListSubject
  /** The app's own waits around a press, where the page stands in for one (absent: a real page's). */
  waits?: { writeStartMs: number; pressGapMs: number }
  /** Tells this list's window and files from another's. */
  name: string
  /** Another table than the subject's. */
  csv?: string
  /** The name of the page's `<meta>` that says whose account it is, where the Skill has one. */
  marker?: string
  /** The AI that says which of a site's choices a table's words mean. */
  match?: Parameters<typeof wireBrowserLists>[0]['match']
  /** The words the operator chooses for a value, where the table says it another way. */
  choose?: (value: string) => string
  /** Why the operator stops instead of putting a value in (null: it goes on). */
  stops?: (value: string) => string | null
  /** Where the site shows what it has: looked at before the first row. Absent: nothing is looked at, and the card says so. */
  kept?: string
  /** Where a row is read again once it was sent, where the Skill says one (`after_read`); it is then read as the app does. */
  readBack?: string
}) {
  const { shell, sites, subject, choose = v => v } = o
  // A window of its own: what goes wrong with one page never reaches the other.
  const win = shell.open({ partition: browserPartition(`user-${o.name}`, COMPANY, 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await win.whenLoaded!(new AbortController().signal)
  await win.webContents.loadURL(`https://op.test${subject.page}`)
  const before = sites.rows.length
  const root = path.join(o.dir, `lists-${o.name}`)
  fs.mkdirSync(path.join(root, 'company', '表'), { recursive: true })
  fs.mkdirSync(path.join(root, 'temp'), { recursive: true })
  fs.writeFileSync(path.join(root, 'company', '表', '一覧.csv'), o.csv ?? subject.csv)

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
        frames: [{ frame: 1, method: 'POST', path: subject.page, query: null, fields: {}, max: 1, used: 0, left: 1, ...(subject.showAll ? { confirm: 'person', listed: true, showAll: true } : { bind: subject.bind }) }], writes: [],
        approvalToken: null, afterRead: o.readBack ? [o.readBack] : [], neverRead: [], ...(o.marker ? { accountMarker: o.marker } : {}),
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
      // The look before the first row: it opens the site's own list, and a stand-in for the reader finds a row whose every value is on one line.
      if (job.prompt === 'browse') {
        const at = (job.material as { history: unknown[] }).history.length
        return { ok: true, text: JSON.stringify(at === 0 ? { do: 'go', path: o.kept } : { do: 'done', result: '見ました', unread: [] }) }
      }
      if (job.prompt === 'already-there') {
        const { table, site } = job.material as { table: { outside: string }; site: { outside: string } }
        const plain = (s: string) => s.replace(/^\d+: /, '').replaceAll(',', '')
        const lines = site.outside.split('\n').map(plain)
        const there = table.outside.split('\n').slice(1).flatMap((r, i) => { const line = lines.indexOf(plain(r)); return line < 0 ? [] : [{ row: i + 1, line: line + 1 }] })
        return { ok: true, text: JSON.stringify({ there, all: true, upTo: '' }) }
      }
      const m = job.material as { history: unknown[]; person: { values: Array<{ label: string; value: string }> }; page: { text: { outside: string }; elements: Array<{ ref: number; role: string; name: { outside: string } }> } }
      if (m.history.length === 0) { filled = new Set(); sent = false }
      const say = (o: Record<string, unknown>) => { answers.push(String(o.do)); return { ok: true as const, text: JSON.stringify(o) } }
      const el = (name: string) => m.page.elements.find(e => e.name.outside === name)
      const through = m.page.text.outside.includes(subject.done)
      // The look left the window at the site's list. A page already known to stop the work is not navigated away from first.
      if (m.history.length === 0 && !through && !el(subject.submit)) {
        const first = m.person.values.find(v => !filled.has(v.label))
        const why = first ? o.stops?.(first.value) : null
        if (why) return say({ do: 'stop', why, unread: [] })
        return say({ do: 'go', path: subject.page })
      }
      if (sent) return through ? say({ do: 'done', result: subject.done, unread: [] }) : say({ do: 'stop', why: 'blocked', unread: [] })
      if (through && el(subject.more)) return say({ do: 'click', ref: el(subject.more)!.ref })
      const next = m.person.values.find(v => !filled.has(v.label))
      if (next) {
        const why = o.stops?.(next.value)
        if (why) return say({ do: 'stop', why, unread: [] })
        // A choice made with buttons is there by its own words.
        const field = el(next.label) ?? m.page.elements.find(e => e.role === 'radio' && e.name.outside === choose(next.value))
        if (!field) return say({ do: 'stop', why: 'blocked', unread: [] })
        filled.add(next.label)
        if (field.role === 'radio') return say({ do: 'click', ref: field.ref })
        return say(field.role === 'select' ? { do: 'select', ref: field.ref, option: choose(next.value) } : { do: 'type', ref: field.ref, text: next.value })
      }
      sent = true
      return say({ do: 'click', ref: el(subject.submit)?.ref })
    },
  }
  const words: string[] = []
  let moved = () => {}
  /** The app's parts that a start of the app makes anew; what is on the disk (`kept`) is what they go on from. */
  const wire = (kept: string) => {
    const works = wireBrowserWork({
      aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }),
      stopped: () => false, window: () => win.browse, reader: () => (o.readBack ? win.preview : { async read() { return { status: 404, body: '' } }, closed: () => false }),
      registered: () => true, api: api as never, operator: () => operator, cliPath: () => '/bin/true', parentEnv: () => ({}),
      ...(o.waits ?? { writeStartMs: 300 }),
    })
    let working: Promise<unknown> = Promise.resolve()
    const browses = wireBrowserBrowse({
      aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }),
      stopped: () => false, window: () => win.browse, registered: () => true, api: api as never, operator: () => operator, cliPath: () => '/bin/true', parentEnv: () => ({}),
    })
    const lists = wireBrowserLists({
      match: o.match ?? (async () => null),
      look: o.kept === undefined ? async () => null : wireAlreadyThere(browses.browse),
      changed: () => moved(),
      server: () => 's', userId: () => 'u-1', api: api as never,
      work: async (input) => { const run = works.work(input); working = run.catch(() => {}); const r = await run; words.push(r.words); return r },
      store: createBrowserListStore<KeptList>({ box: { available: () => true, encrypt: t => Buffer.from(t), decrypt: b => b.toString() }, dir: () => path.join(root, kept) }),
    })
    return { lists, over: () => working }
  }
  let wired = wire('kept')
  let card = ''
  const view = (): BrowserListView | null => { const r = wired.lists.view(COMPANY, card); return r.ok ? r.view : null }
  const act = (a: Exclude<BrowserListAction, { do: 'open-site' }>) => wired.lists.act(COMPANY, card, a)
  return {
    log, words, answers, view, act,
    runs: () => runs,
    /** The rows as the site received them. */
    site: () => sites.rows.slice(before),
    /** The consultation AI's request for the list, with the file. */
    async start() {
      const list = startListFromFile({ lists: wired.lists, readTable: readCsvTable, makerOf: () => null, files: (_c, companyRoot) => createRunAttachments({ companyRoot, tempRoot: path.join(root, 'temp'), readers: async () => [] }) })
      const tool = createBrowserWorkTool(async () => ({ words: 'not a list' }), ['op.test'], i => list({ ...i, signal: new AbortController().signal, companyId: COMPANY, conversationId: null, companyRoot: path.join(root, 'company'), onCard: (id) => { card = id } }))
      return tool.execute({ site: 'op.test', task: '一覧を入れる', skill: 'rows', list: { file: '表/一覧.csv', columns: subject.columns } })
    },
    /** The file with another table, for the next `start`. */
    write: (csv: string) => fs.writeFileSync(path.join(root, 'company', '表', '一覧.csv'), csv),
    /** The app closed and opened again, as far as its parts go; `kept`: on another PC, which has nothing of it. */
    async reopen(kept = 'kept') {
      wired.lists.clear()
      await wired.over()
      wired = wire(kept)
    },
    /**
     * The member at the card: each first row's own press, then the one press for the rest, until the list is through or
     * stands still, or `until` says so.
     */
    async drive(on: { until?: (v: BrowserListView) => boolean; first?: (v: BrowserListView) => void } = {}): Promise<BrowserListView | null> {
      for (;;) {
        // The list says each time it moved, and that it is through once the last row's run gave the window back.
        let timer: ReturnType<typeof setTimeout> | undefined
        const v = view()
        const next = new Promise<void>((resolve, reject) => {
          moved = resolve
          timer = setTimeout(() => reject(new Error(`the list is stuck: ${JSON.stringify([v?.phase, rowStates(v), v?.stop, answers.slice(-5)])}`)), STUCK_MS)
        })
        try {
          if (!v || on.until?.(v)) return v
          const through = (x: BrowserListView) => !x.busy && !x.checking && (x.phase === 'finished' || x.phase === 'stopped')
          if (through(v)) {
            // The last row's end is told before the driver's next small step starts the after-send look. Let that step begin first.
            await new Promise<void>(resolve => setImmediate(resolve))
            const now = view()
            if (now && through(now)) return now
            continue
          }
          if (!v.busy && v.first?.places) {
            on.first?.(v)
            await act({ do: 'first', row: v.first.row, pressed: true })
          } else if (!v.busy && v.phase === 'rest') {
            // The press comes from the card: after the list has said it waits for it.
            await new Promise<void>(resolve => setImmediate(resolve))
            await act({ do: 'press', edits: v.edits })
          }
          await next
        } finally {
          clearTimeout(timer)
        }
      }
    },
  }
}
export type RowsList = Awaited<ReturnType<typeof openRowsList>>
