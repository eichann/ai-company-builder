// A list carried through (electron/features/browser/list-work.ts; owner decision 2026-12-24, 案2), with the real writer
// (frame-writes.ts) and the real store under it, against a stand-in for the server's applications and for the operator.
// Two fictional subjects that have nothing in common pass by their declaration alone. Guards, each failing when removed:
// - a row leaves only after the disk says it is on its way; not kept, nothing leaves; no keychain, nothing begins;
// - a first row leaves only by its own press, for the very write its card shows; the rest only by the one press, and only
//   holding the row's own values in the places the first rows showed;
// - what nobody can explain, a Skill a person must send, or one not approved ahead is never sent by one press;
// - a value the site only writes another way is learnt before the first press and shown; any other stops as before;
// - a row in doubt stops everything; the server is told of the very write; a stop puts back what was not let go.
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createBrowserListStore, type BrowserListStore } from '../electron/features/browser/list-store'
import { type BrowserListsDeps, LIST_ROWS_MAX, wireBrowserLists, type KeptList } from '../electron/features/browser/list-work'
import { ALREADY_THERE_WORDS, seenPages, type AlreadyThere, type LookedThere } from '../shared/browser-already-there'
import { startListFromFile } from '../electron/features/browser/list-ipc'
import { createRunAttachments } from '../electron/features/browser/attach-files'
import { createBrowserWorkTool } from '../electron/browser-request/inspect-tool'
import { readCsvTable } from '../shared/browser-csv'
import { createListServer } from './browser-list-server'
import { createFrameWriter } from '../electron/features/browser/frame-writes'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { BrowserWorkInput } from '../electron/features/browser/work'
import type { BrowserFrameRunStart } from '../../shared/types/browser-frames'
import { workFrameOf, type HeldPageWrite } from '../shared/browser-frame-writes'
import { workOutcomeOf, type WorkEnd } from '../shared/browser-work-outcome'
import { BROWSER_LIST_TOOL_WORDS as T, type BrowserListView } from '../shared/browser-list-card'
import { LIST_WORDS as W, listCountsWords, listStateWords, listStopWords, listTableView } from '../shared/browser-list'
import { rowsBesideCopy } from '../shared/own-rows'
import type { PageChoices } from '../shared/browser-choices'
import { browserPromiseState } from '../../shared/core/browser-run-promise'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const COMPANY = 'co-1'
const digest = (v: string) => `hmac:${createHash('sha256').update(v).digest('hex')}`
let dir: string
beforeEach(() => { dir = makeTempDir('acb-list-work-') })
/** The lists of the test, let go of at its end (a card waits ten minutes). */
let open: Array<() => void> = []
afterEach(() => { for (const close of open) close(); open = []; fs.rmSync(dir, { recursive: true, force: true }) })

const box = { available: () => true, encrypt: (t: string) => Buffer.from(`sealed:${Buffer.from(t).toString('base64')}`), decrypt: (b: Buffer) => Buffer.from(b.toString().slice(7), 'base64').toString() }

/** What a subject is: its site, its Skill's one write, its table. Nothing else in this file knows them. */
interface Subject {
  site: string; path: string; bind: Record<string, string>; fields?: Record<string, string>
  /** Fields the site's page puts in by itself, from the row. */
  page: (values: Record<string, string>, row: number) => Record<string, string>
  table: { columns: string[]; rows: string[][] }; columns: Array<{ column: string; label: string }>
  /** What the card must say of the fields the page puts in. */
  beside: BrowserListView['beside']
}
const FURNITURE: Subject = {
  site: 'daicho.example.test', path: '/assets', bind: { nm: '備品の名前', plc: '置き場所', amt: '金額' },
  page: () => ({ _token: Math.random().toString(36), kind: 'desk' }),
  table: { columns: ['品名', '置き場所', '取得額', 'メモ'], rows: Array.from({ length: 6 }, (_, i) => [`机 ${i + 1}`, i % 2 ? '会議室' : '事務室', `${20_000 + i * 100}`, `控え${i}`]) },
  columns: [{ column: '品名', label: '備品の名前' }, { column: '置き場所', label: '置き場所' }, { column: '取得額', label: '金額' }],
  beside: [{ name: 'kind', value: 'desk' }],
}
const LECTURES: Subject = {
  site: 'yoyaku.example.test', path: '/rooms/book', fields: { _method: 'PUT' }, bind: { 'date': '日付', from: '開始', who: '講師' },
  page: (v) => ({ title: v['講師'], status: 'open', '_method': 'PUT' }),
  table: { columns: ['開始', '日にち', '担当'], rows: [['10:00', '2027-02-01', '見本 一郎'], ['13:00', '2027-02-02', '見本 花子'], ['15:00', '2027-02-03', '見本 次郎'], ['10:30', '2027-02-04', '見本 三郎']] },
  columns: [{ column: '担当', label: '講師' }, { column: '日にち', label: '日付' }, { column: '開始', label: '開始' }],
  beside: [{ name: 'title', column: '担当' }, { name: 'status', value: 'open' }],
}

interface Over {
  box?: typeof box
  save?: (kept: KeptList) => boolean
  /** The site's answer to the n-th write; null: none came. */
  site?: (n: number) => number | null
  /** What the operator leaves in the page for the n-th run (over the table's values). */
  hand?: (fields: Record<string, string>, n: number) => Record<string, string>
  end?: (n: number) => WorkEnd | null
  /** The n-th run's end, its write made first. */
  after?: (n: number) => WorkEnd | null
  /** The n-th run's page has another write after the row's, one the Skill does not name. */
  outside?: (n: number) => boolean
  /** The n-th run's window lost the page after its write: another may have left with no record. */
  strays?: (n: number) => boolean
  /** How many of its values reading a row back shows (none said: all). */
  shows?: (n: number) => number
  /** The n-th run's page tried once more and was lost while the app held that write: it has no number at the server. */
  heldAsLost?: (n: number) => boolean
  /** The n-th run is lost right after its write, its end told to nobody. */
  lost?: (n: number) => boolean
  /** A refused write read again: found as it was before. */
  unchanged?: true
  run?: Partial<BrowserFrameRunStart>
  /** The page's own names of its fields. */
  /** The account the site has for the n-th run's write (work.ts reads the Skill's marker right before it). */
  account?: (n: number) => string | null
  /** The account is another by the time of the permit, the write let go already (true), or cannot be read by then (null). */
  accountLate?: (n: number) => true | null | undefined
  headings?: () => Awaited<ReturnType<NonNullable<HeldPageWrite['page']>['headings']>>
  /** What the n-th run's page offers in its fields one chooses from. */
  choices?: (n: number) => PageChoices | null
  register?: () => BrowserLinesAnswer | null
  admit?: (n: number) => BrowserLinesAnswer | null
  confirm?: () => BrowserLinesAnswer
  /** The n-th run's page is gone once its write was let in: it does not go. */
  late?: (n: number) => boolean
  recorded?: string
  older?: true
  /** What is seen at the site before the first row (absent: seen to the end, none of the rows). */
  look?: BrowserListsDeps['look']
  now?: () => number
  forRecord?: BrowserListsDeps['forRecord']
  /** What the n-th run wrote was looked for to the end and not seen. */
  inVain?: (n: number) => boolean
}
const looked = (seen: AlreadyThere): LookedThere => ({ seen, copy: { lines: [], opened: new Set(), at: {} } })
const NONE_THERE = looked({ there: {}, pages: 1, all: true, upTo: '' })

/** The server's applications as far as a list needs them (its own rules are tested in the server). */
function world(subject: Subject, over: Over = {}) {
  const at = path.join(dir, 'lists')
  const log: string[] = []
  const site: Array<Record<string, string>> = []
  let runs = 0
  const waited: boolean[] = []
  const real = createBrowserListStore<KeptList>({ box: over.box ?? box, dir: () => at })
  const store: BrowserListStore<KeptList> = { ...real, save: (o, k) => (over.save && !over.save(k) ? false : real.save(o, k)) }
  const onDisk = () => real.all({ server: 's', userId: 'u-1', companyId: COMPANY })[0]?.kept
  const server = createListServer({
    log, register: over.register, admit: over.admit, confirm: over.confirm, recorded: over.recorded, older: over.older,
    // What the disk says at the very moment the row may leave.
    onAdmit: () => ` disk:${Object.values(onDisk()?.run.states ?? {}).filter(s => s.state === 'unknown').length}`,
  })
  const { requests } = server
  let running = 0
  const work = async (input: BrowserWorkInput): Promise<{ words: string }> => {
    const n = ++runs
    waited.push(input.row!.waits)
    assert.equal(++running, 1, 'one row at a time')
    try {
      const run = {
        runId: `bf_${String(n).padStart(32, '0')}`, frames: [{ frame: 1, method: 'POST', path: subject.path, query: null, fields: subject.fields ?? {}, max: 1, left: 1, bind: subject.bind }], needsApproval: false, ...over.run,
      } as unknown as BrowserFrameRunStart
      const unfit = input.row!.unfit(run)
      if (unfit !== null) return { words: unfit }
      const values = Object.fromEntries(input.values.map(v => [v.label, v.value]))
      const typed = Object.fromEntries(Object.entries(subject.bind).map(([field, label]) => [field, values[label]]))
      const body = new URLSearchParams({ ...typed, ...subject.page(values, n), ...over.hand?.(typed, n) }).toString()
      let looks = 0
      const writer = createFrameWriter({
        companyId: COMPANY, runId: run.runId, host: subject.site, frames: run.frames.map(f => workFrameOf(f)), going: () => !input.signal.aborted, stopped: () => input.signal.aborted, stepsSoFar: () => 0,
        application: () => input.row!,
        ...(over.account ? { accountStop: async () => {
          const now = over.account!(n)
          const late = ++looks > 1 ? over.accountLate?.(n) : undefined
          if (now === null || late === null) return 'account-unread' as const
          return late !== true && input.row!.sameAccount(now) ? null : 'other-account' as const
        } } : {}),
        ...(over.unchanged ? { readAgain: async () => 'unchanged' as const } : {}),
        // As work.ts makes it before the first permit: the row's own values, bound where the Skill binds them.
        promise: () => ({
          state: () => browserPromiseState({
            values: input.values.map(v => ({ digest: digest(v.value), source: 'person' as const })), decisions: [],
            binds: run.frames[0].showAll ? [] : Object.entries(subject.bind).map(([field, label]) => ({ frame: 1, field, digest: digest(values[label]) })),
          }, []),
          digest, ask: input.row!.ask,
        }),
        api: server.frames,
      })
      const held: HeldPageWrite = {
        method: 'POST', url: `https://${subject.site}${subject.path}`, contentType: 'application/x-www-form-urlencoded', body: { kind: 'text', text: body },
        ...(over.headings || over.choices ? { page: { headings: async () => over.headings?.() ?? null, ...(over.choices ? { choices: async () => over.choices!(n) } : {}), behind: () => false, gone: () => false, siteWindow: false, snapshot: async () => null } as unknown as HeldPageWrite['page'] } : {}),
        async send(steps) {
          if (!(await steps.ready()) || over.late?.(n) || !steps.beforeSend()) return { sent: false, stage: 'ready' }
          site.push(Object.fromEntries(new URLSearchParams(body)))
          const status = over.site ? over.site(site.length) : 200
          log.push(`site ${status}`)
          return status === null ? { sent: true, answer: null } : { sent: true, answer: { status, body: '{}', headers: [], bytes: new Uint8Array() } }
        },
      }
      const after = over.after?.(n) ?? null
      const chosen = after ?? over.end?.(n) ?? null
      if (chosen === null || after || chosen.kind === 'done') await writer.hold(held)
      if (over.outside?.(n)) await input.row!.ask({} as never, input.signal)
      if (over.heldAsLost?.(n)) { void writer.hold(held); writer.abandon('detached') }
      if (over.lost?.(n)) throw new Error('lost')
      writer.close()
      const records = writer.records()
      // As the page's loop ends once the writer sends nothing more (page-operation.ts).
      const halted = writer.halted()
      const ran = chosen ? { kind: 'end', end: chosen } as const : halted ? { kind: 'end', end: halted === 'in-doubt' ? { kind: 'unknown' } : { kind: 'stopped', why: halted } } as const : { kind: 'answer', answer: { do: 'done' } } as const
      // Read back as it was sent, whole.
      const reads = chosen?.kind === 'done' && chosen.business === 'matched' ? records.filter(r => r.outcome === 'done').map((r, from) => ({ pattern: r.path!, before: null, after: Object.entries(r.sent ?? {}).slice(0, over.shows?.(n)), sent: r.sent, from })) : []
      input.row!.ended(workOutcomeOf({ writes: records, ran, inDoubt: writer.halted() === 'in-doubt', leftUnrecorded: over.strays?.(n) ?? false, landed: false, reads, personButtons: [] }), over.inVain?.(n))
      return { words: 'x' }
    } finally { running-- }
  }
  const wire = () => wireBrowserLists({ match: async () => null, server: () => 's', userId: () => 'u-1', work, look: over.look ?? (async () => NONE_THERE), api: server.requestsApi as never, store, log: { warn: () => {} }, forRecord: over.forRecord, ...(over.now ? { now: over.now } : {}) })
  let lists = wire()
  open.push(() => lists.clear())
  let card = ''
  const start = (more: Partial<Parameters<typeof lists.start>[0]> = {}) => lists.start({ companyId: COMPANY, conversationId: 'c-1', companyRoot: null, site: subject.site, skill: 'sample', task: '見本を登録する', said: [], table: subject.table, columns: subject.columns, still: () => true, onCard: (id) => { card = id }, ...more })
  const view = (): BrowserListView => { const r = lists.view(COMPANY, card); assert.ok(r.ok, JSON.stringify(r)); return r.view }
  const until = async (is: (v: BrowserListView) => boolean) => {
    for (let i = 0; i < 400; i++) { const v = view(); if (is(v) && !v.busy) return v; await new Promise(r => setTimeout(r, 2)) }
    throw new Error(`never: ${JSON.stringify({ ...view(), table: undefined })}`)
  }
  const act = (a: Parameters<typeof lists.act>[2]) => lists.act(COMPANY, card, a)
  /** The member presses for the first row on its card, once it is up. */
  const first = async () => { const v = await until(x => !!x.first?.places || x.phase === 'stopped'); assert.ok(v.first?.places, JSON.stringify(v.stop)); await act({ do: 'first', row: v.first.row, pressed: true }); await until(x => x.first?.row !== v.first?.row || x.phase !== 'first'); return v.first }
  const toRest = async () => { start(); await first(); await first(); return until(v => v.phase !== 'first') }
  const pressRest = () => act({ do: 'press', edits: view().edits })
  return { start, view, until, act, first, toRest, pressRest, log, site, waited, runs: () => runs, requests, onDisk, reopen: () => { lists = wire() }, lists: () => lists, card: () => card, onCard: (id: string) => { card = id } }
}

const states = (v: BrowserListView) => v.table.rows.map((_, i) => v.states[i]?.state ?? 'todo')

for (const [name, subject] of [['a register of furniture', FURNITURE], ['bookings of a room', LECTURES]] as const) {
  it(`${name}: two rows each on their own card, one press for the rest, each row in once with its own values`, async () => {
    const w = world(subject)
    // Begun, and nobody can say yet that it surely finished: no mark for the turn to go by.
    assert.deepEqual(w.start(), { words: T.started(subject.table.rows.length) })
    const one = await w.first()
    // The card says, for every place of the write, which column it came from.
    for (const c of subject.columns) assert.ok(one.places!.some(p => p.column === c.column && p.name === c.label && p.value === subject.table.rows[one.row][subject.table.columns.indexOf(c.column)]), c.column)
    assert.ok(!one.places!.some(p => p.name === '_token'))
    await w.first()
    const rest = await w.until(v => v.phase === 'rest')
    assert.equal(w.site.length, 2)
    // Before the one press, everything a row will carry is on the card: the table's cells, and what stands beside them.
    const shown = [...subject.columns.map(c => c.label), ...(rest.beside ?? []).map(b => b.name)].sort()
    // (`_token` and `_method` are the frameworks' own.)
    const sent = Object.keys(w.site[0]).filter(f => !['_token', '_method'].includes(f)).map(f => subject.bind[f] ?? f).sort()
    assert.deepEqual(shown, sent)
    assert.deepEqual(rest.beside, subject.beside)
    assert.deepEqual(rest.leftOut, subject.table.columns.filter(c => !subject.columns.some(x => x.column === c)))
    await w.pressRest()
    const end = await w.until(v => v.phase === 'finished')
    assert.ok(states(end).every(s => s === 'done'), JSON.stringify(states(end)))
    assert.equal(w.site.length, subject.table.rows.length)
    // Every row once, whatever the order.
    const field = Object.keys(subject.bind)[0]
    const column = subject.columns.find(c => c.label === subject.bind[field])!.column
    assert.deepEqual(w.site.map(s => s[field]).sort(), subject.table.rows.map(r => r[subject.table.columns.indexOf(column)]).sort())
    assert.equal(w.log.filter(l => l === 'press').length, 3)
  })
}

it('a list for a record: each row begins for it, the kept list and the card know it, and its end is told once it stands still', async () => {
  for (const subject of [FURNITURE, LECTURES]) {
    const rows: unknown[] = []
    const ends: string[] = []
    const w = world(subject, { forRecord: {
      row: (_o, record, row) => { rows.push([record, row]); return undefined },
      lineOfList: (_id, record) => (record ? { line: `for ${record}` } : undefined),
      listEnded: async (_o, kept) => { ends.push(`${kept.task.record} ${kept.run.phase}`) },
    } })
    w.start({ record: 'entry-a1b2c3d4' })
    await w.first()
    assert.equal(w.view().about?.line, 'for entry-a1b2c3d4')
    assert.equal(w.onDisk()?.task.record, 'entry-a1b2c3d4')
    await w.first()
    await w.until(v => v.phase === 'rest')
    await w.pressRest()
    await w.until(v => v.phase === 'finished')
    assert.deepEqual(rows, subject.table.rows.map((_, i) => ['entry-a1b2c3d4', i]))
    assert.equal(ends.at(-1), 'entry-a1b2c3d4 finished')
  }
})

/** The table as a program that keeps tables saves it: its mark, CRLF, a cell with a comma in quotes. */
const csvOf = (t: Subject['table']) => Buffer.from(`\uFEFF${[t.columns, ...t.rows].map(r => r.map(c => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n')}\r\n`)
for (const [name, subject] of [['a register of furniture', FURNITURE], ['bookings of a room', LECTURES]] as const) {
  it(`${name}: from the CSV in the company folder the AI only names, through the card, to the last row`, async () => {
    const root = path.join(dir, 'company')
    fs.mkdirSync(path.join(root, '表'), { recursive: true })
    fs.writeFileSync(path.join(root, '表', '一覧.csv'), csvOf(subject.table))
    const w = world(subject)
    const list = startListFromFile({
      lists: w.lists(), readTable: readCsvTable, makerOf: () => null,
      files: (_c, companyRoot) => createRunAttachments({ companyRoot, tempRoot: dir, readers: async () => [] }),
    })
    const tool = createBrowserWorkTool(async () => { throw new Error('not a run of its own') }, [subject.site], i => list({ ...i, signal: new AbortController().signal, companyId: COMPANY, conversationId: 'c-1', companyRoot: root, onCard: w.onCard }))
    const words = await tool.execute({ site: subject.site, task: '見本を登録する', skill: 'sample', list: { file: '表/一覧.csv', columns: subject.columns } })
    assert.equal(words, T.started(subject.table.rows.length))
    await w.first()
    await w.first()
    await w.until(v => v.phase === 'rest')
    await w.pressRest()
    const end = await w.until(v => v.phase === 'finished')
    assert.ok(states(end).every(s => s === 'done'))
    const sent = (r: Record<string, string>) => Object.keys(subject.bind).map(f => r[f]).join('|')
    const rows = subject.table.rows.map(r => Object.values(subject.bind).map(label => r[subject.table.columns.indexOf(subject.columns.find(c => c.label === label)!.column)]).join('|'))
    assert.deepEqual(w.site.map(sent).sort(), rows.sort(), 'every row of the file, once, each value as written')
  })
}

describe('a site that writes the same number or day another way', () => {
  const drop = (field: string, way: (v: string) => string) => (f: Record<string, string>) => ({ [field]: way(f[field]) })
  const asked = (w: ReturnType<typeof world>) => w.log.filter(l => l.startsWith('draft')).length
  for (const [name, subject, field, way, column] of [
    ['thousands', { ...FURNITURE, table: { ...FURNITURE.table, rows: FURNITURE.table.rows.map((r, i) => [r[0], r[1], `${20 + i},000`, r[3]]) } }, 'amt', (v: string) => v.replace(/,/g, ''), '取得額'],
    ['days', { ...LECTURES, table: { ...LECTURES.table, rows: LECTURES.table.rows.map((r, i) => [r[0], `2027/2/${i + 1}`, r[2]]) } }, 'date', (v: string) => v.replace(/^(\d{4})\/(\d)\/(\d)$/, '$1-0$2-0$3'), '日にち'],
  ] as const) {
    it(`${name}: learnt before the first press, shown on its card and in the table, and every row goes in the site's way`, async () => {
      const w = world(subject, { hand: drop(field, way) })
      w.start()
      const v = await w.until(x => !!x.first?.places)
      const from = subject.table.rows[v.first!.row][subject.table.columns.indexOf(column)]
      assert.deepEqual(v.respelled, [{ column, from, to: way(from) }])
      assert.equal(v.first!.places!.find(p => p.column === column)?.value, way(from))
      assert.equal(w.site.length, 0, 'nothing left before the press')
      assert.equal(w.runs(), 2, 'the row was entered once more, and no more')
      await w.first()
      await w.first()
      await w.until(x => x.phase === 'rest')
      assert.equal(w.runs(), 3)
      await w.pressRest()
      const end = await w.until(x => x.phase === 'finished')
      assert.ok(states(end).every(s => s === 'done'))
      assert.deepEqual(w.site.map(s => s[field]).sort(), subject.table.rows.map(r => way(r[subject.table.columns.indexOf(column)])).sort())
    })
  }
  it('another value beside it, another number, or a column that is not all numbers: stopped as before, nothing asked or sent', async () => {
    const commas = { ...FURNITURE, table: { ...FURNITURE.table, rows: FURNITURE.table.rows.map((r, i) => [r[0], r[1], `${20 + i},000`, r[3]]) } }
    const mixed = { ...commas, table: { ...commas.table, rows: commas.table.rows.map((r, i) => (i === 5 ? [r[0], r[1], '未定', r[3]] : r)) } }
    const plain = (v: string) => v.replace(/,/g, '')
    for (const [subject, hand] of [
      [commas, (f: Record<string, string>) => ({ amt: plain(f.amt), plc: '倉庫' })],
      [commas, (f: Record<string, string>) => ({ amt: `${plain(f.amt)}0` })],
      [mixed, drop('amt', plain)],
    ] as const) {
      const w = world(subject, { hand })
      w.start()
      const v = await w.until(x => x.phase === 'stopped')
      assert.deepEqual([v.stop?.kind, v.respelled, w.site.length, asked(w)], ['could-not', undefined, 0, 0])
    }
  })
  it('once the rest is pressed for, a row held another way is not sent and the table stays as pressed', async () => {
    const commas = { ...FURNITURE, table: { ...FURNITURE.table, rows: FURNITURE.table.rows.map((r, i) => [r[0], r[1], `${20 + i},000`, r[3]]) } }
    const w = world(commas, { hand: (f, n): Record<string, string> => (n > 2 ? { amt: f.amt.replace(/,/g, '') } : {}) })
    await w.toRest()
    const { edits } = w.view()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.deepEqual([v.stop?.kind, w.site.length, v.edits, v.respelled], ['could-not', 2, edits, undefined])
  })
  it('learnt at the second row: the row that is in keeps the values it went with', async () => {
    const commas = { ...FURNITURE, table: { ...FURNITURE.table, rows: FURNITURE.table.rows.map((r, i) => [r[0], r[1], `${20 + i},000`, r[3]]) } }
    const w = world(commas, { hand: (f, n): Record<string, string> => (n > 1 ? { amt: f.amt.replace(/,/g, '') } : {}) })
    w.start()
    const { row } = await w.first()
    const v = await w.until(x => !!x.first?.places)
    assert.equal(v.respelled?.length, 1)
    assert.deepEqual([v.edits.cells[row], Object.keys(v.edits.cells).length], [undefined, 5])
  })
  it('a site that changes its way again is not followed: the row is not sent', async () => {
    const commas = { ...FURNITURE, table: { ...FURNITURE.table, rows: FURNITURE.table.rows.map((r, i) => [r[0], r[1], `${20 + i},000`, r[3]]) } }
    const w = world(commas, { hand: f => ({ amt: f.amt.includes(',') ? f.amt.replace(/,/g, '') : f.amt.replace(/000$/, ',000') }) })
    w.start()
    const v = await w.until(x => x.phase === 'stopped')
    assert.deepEqual([v.stop?.kind, w.site.length, w.runs() <= 3], ['could-not', 0, true])
  })
})

describe('what must be on the disk before a row leaves', () => {
  it('the row is on its way there before the server lets it in, first rows and the rest alike', async () => {
    const w = world(FURNITURE)
    await w.toRest()
    await w.pressRest()
    await w.until(v => v.phase === 'finished')
    const admits = w.log.filter(l => l.startsWith('admit'))
    assert.equal(admits.length, 6)
    assert.ok(admits.every(l => l.endsWith('disk:1')), admits.join('\n'))
  })
  it('not kept: nothing is let in or sent, the row waits as it was, and the card says why', async () => {
    let full = false
    const w = world(FURNITURE, { save: k => !(full && Object.values(k.run.states).some(s => s.state === 'sending')) })
    await w.toRest()
    full = true
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.deepEqual([v.stop?.kind, w.site.length, states(v).filter(s => s === 'todo').length], ['could-not', 2, 4])
    assert.equal(w.log.filter(l => l.startsWith('admit')).length, 2)
    full = false
    await w.act({ do: 'go-on' })
    await w.until(x => x.phase === 'rest')
    await w.pressRest()
    await w.until(x => x.phase === 'finished')
    assert.equal(w.site.length, 6)
  })
  it('a list that cannot be kept is never pressed as one', async () => {
    let full = false
    const w = world(FURNITURE, { save: () => !full })
    await w.toRest()
    full = true
    await w.pressRest()
    assert.equal(w.view().stop?.kind, 'could-not')
    assert.equal(w.log.filter(l => l === 'press').length, 2)
  })
  it('no keychain: no card and no run; the AI is told to go row by row', () => {
    const w = world(FURNITURE, { box: { ...box, available: () => false } })
    assert.equal(w.start().words, T.oneByOne)
    assert.deepEqual([w.card(), w.log], ['', []])
  })
  it('the app closing while the card waits leaves no doubt', async () => {
    const kept: string[] = []
    const w = world(FURNITURE, { save: (k) => { kept.push(...Object.values(k.run.states).map(s => s.state)); return true } })
    w.start()
    await w.until(v => !!v.first?.places)
    await w.act({ do: 'pause' })
    await w.until(v => v.phase === 'stopped')
    assert.deepEqual([kept.length, Object.keys(w.onDisk()!.run.states)], [0, []], 'never kept as on its way')
  })
})

describe('what may leave', () => {
  it('a first row: nothing before the press on its card; ［やめる］ sends nothing and it goes on from the same row', async () => {
    const w = world(FURNITURE)
    w.start()
    const v = await w.until(x => !!x.first?.places)
    assert.deepEqual([w.site.length, w.log.filter(l => l === 'press' || l.startsWith('admit')).length], [0, 0])
    await w.act({ do: 'first', row: v.first!.row + 1, pressed: true })
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual([w.site.length, w.log.includes('press')], [0, false], 'another row than the card showed')
    await w.act({ do: 'pause' })
    const s = await w.until(x => x.phase === 'stopped')
    assert.deepEqual([s.stop?.kind, w.site.length], ['person', 0])
    await w.act({ do: 'go-on' })
    assert.equal((await w.first()).row, v.first!.row)
  })
  it('one of the rest holding another value than its row is not sent, by name; two in a row stop the list', async () => {
    const w = world(FURNITURE, { hand: (_f, n): Record<string, string> => (n > 2 ? { kind: 'chair' } : {}) })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.equal(w.site.length, 2)
    assert.equal(v.stop?.kind, 'could-not')
    assert.match(listStopWords(v.stop!, String, '').note, /「kind」に、表と違う値/)
  })
  it('a password the page puts in by itself is said to be there, and not shown, on every card', async () => {
    const w = world({ ...FURNITURE, page: () => ({ passwd: 'himitsu-1', meta: '{"token":"himitsu-2","v":1}' }) })
    w.start()
    const v = await w.until(x => !!x.first?.places)
    assert.ok(v.first!.places!.some(p => p.name === 'passwd'))
    await w.first()
    await w.first()
    const rest = await w.until(x => x.phase === 'rest')
    assert.deepEqual(rest.beside?.map(b => b.name), ['passwd', 'meta'])
    for (const card of [v, rest]) assert.ok(!JSON.stringify(card).includes('himitsu'), JSON.stringify(card))
  })
  it('a bound field holding another value than the table is not even asked about', async () => {
    const w = world(FURNITURE, { hand: () => ({ plc: '倉庫' }) })
    w.start()
    const v = await w.until(x => x.phase === 'stopped')
    assert.deepEqual([v.stop?.kind, w.site.length, w.log.filter(l => l.startsWith('draft')).length], ['could-not', 0, 0])
  })
  it('a place the first rows do not explain is never pressed for as one', async () => {
    let n = 0
    const w = world({ ...FURNITURE, page: () => ({ seq: `no-${++n}` }) })
    const v = await w.toRest()
    assert.equal(v.stop?.kind, 'each')
    assert.match(listStopWords(v.stop!, String, '').note, /「seq」/)
    await w.act({ do: 'go-on' })
    assert.equal(w.view().phase, 'stopped')
  })
  for (const [why, run, words] of [
    ['a write the person sends', { frames: [{ frame: 1, method: 'POST', path: '/assets', query: null, fields: {}, left: 1, max: 1, bind: FURNITURE.bind, confirm: 'person' }] }, T.personSends],
    ['not approved ahead', { needsApproval: true }, T.notAhead],
    ['several writes a row', { frames: [{ frame: 1, method: 'POST', path: '/assets', max: 2, bind: FURNITURE.bind }] }, T.manyWrites],
    ['a write that takes away', { frames: [{ frame: 1, method: 'DELETE', path: '/assets', query: null, fields: {}, left: 1, max: 1, bind: FURNITURE.bind }] }, T.deletes],
    ['a form that takes away', { frames: [{ frame: 1, method: 'POST', path: '/assets', query: null, fields: { _method: 'delete' }, left: 1, max: 1, bind: FURNITURE.bind }] }, T.deletes],
    ['a column the site never gets', { frames: [{ frame: 1, method: 'POST', path: '/assets', query: null, fields: {}, left: 1, max: 1, bind: { nm: '備品の名前', plc: '置き場所' } }] }, T.notBound('取得額')],
    ['a value no column gives', { frames: [{ frame: 1, method: 'POST', path: '/assets', query: null, fields: {}, left: 1, max: 1, bind: { ...FURNITURE.bind, x: '部署' } }] }, T.noPlace('部署')],
  ] as const) {
    it(`a Skill unfit for a list (${why}) stops before anything is entered`, async () => {
      const w = world(FURNITURE, { run: run as never })
      w.start()
      const v = await w.until(x => x.phase === 'stopped')
      assert.deepEqual([v.stop, w.site.length], [{ kind: 'each', why: words }, 0])
    })
  }
  it('the values put right on the card are what goes; a press for other edits than main holds is refused', async () => {
    const w = world(FURNITURE)
    const v = await w.toRest()
    const row = states(v).indexOf('todo')
    const edits = { cells: { [row]: { 0: '机（窓側）' } }, go: {} }
    await w.act({ do: 'press', edits })
    assert.deepEqual([w.view().message, w.site.length], [T.changed, 2])
    await w.act({ do: 'edit', edits })
    await w.act({ do: 'press', edits })
    await w.until(x => x.phase === 'finished')
    assert.ok(w.site.some(s => s.nm === '机（窓側）'))
  })
})

describe('what stops it', () => {
  for (const [recorded, was, unseen] of [['done', false, true], ['done', true, undefined], ['verified', false, undefined]] as const) {
    it(`a row in doubt, recorded as ${recorded}, the member saw it ${was ? 'in' : 'not in'}: 「入りました」 only when it was read there or they saw it`, async () => {
      const w = world(FURNITURE, { site: n => (n === 3 ? null : 200), recorded })
      await w.toRest()
      await w.pressRest()
      const v = await w.until(x => x.phase === 'stopped')
      const row = (v.stop as { row: number }).row
      await w.act({ do: 'answer', row, was })
      const end = await w.until(x => x.phase === 'finished')
      assert.deepEqual([end.states[row].state, end.states[row].unseen], ['done', unseen])
    })
  }
  for (const how of [{ strays: (n: number) => n === 3 }, { heldAsLost: (n: number) => n === 3 }]) for (const reopened of [false, true]) {
    for (const was of [true, false]) {
      it(`refused by the site and found unchanged, but another try may have left${'heldAsLost' in how ? ' (held as the page was lost)' : ''}${reopened ? ', the app opened again' : ''}: the member saw it ${was ? 'in, so it is in and never sent again' : 'not in, so it goes again only by a new press'}`, async () => {
        const w = world(FURNITURE, { site: n => (n === 3 ? 422 : 200), unchanged: true, ...how })
        await w.toRest()
        await w.pressRest()
        const v = await w.until(x => x.phase === 'stopped')
        assert.equal(v.stop?.kind, 'unknown')
        const { row } = v.stop as { row: number }
        const name = w.site[2].nm
        if (reopened) { w.lists().clear(); w.reopen() }
        await w.act({ do: 'answer', row, was })
        assert.deepEqual([states(w.view())[row], w.view().message ?? null], [was ? 'done' : 'not-sent', null])
        // On to the end: the press still good, or a new one.
        for (let i = 0; i < 6 && w.view().phase !== 'finished'; i++) {
          const at = await w.until(x => x.phase !== 'running')
          if (at.phase === 'rest') await w.pressRest()
          else if (at.phase === 'stopped') await w.act({ do: 'go-on' })
        }
        if (!was) { await w.act({ do: 'go-on' }); await w.until(x => x.phase === 'rest'); await w.pressRest() }
        const end = await w.until(x => x.phase === 'finished')
        assert.ok(states(end).every(s => s === 'done'), JSON.stringify(states(end)))
        assert.equal(w.site.filter(s => s.nm === name).length, was ? 1 : 2)
      })
    }
  }
  for (const reopened of [false, true]) {
    for (const was of [true, false]) {
      it(`a row the site took, whose page was lost with another write perhaps out${reopened ? ', the app opened again' : ''}: asked about before the next row goes, never passed as in; the member saw it ${was ? 'in' : 'not in'}`, async () => {
        const w = world(FURNITURE, { strays: n => n === 3 })
        await w.toRest()
        await w.pressRest()
        const v = await w.until(x => x.phase !== 'running')
        assert.deepEqual([v.phase, v.stop?.kind, w.site.length], ['stopped', 'unknown', 3])
        const { row } = v.stop as { row: number }
        assert.equal(states(v)[row], 'unknown')
        assert.equal(w.onDisk()?.doubt?.row, row, 'kept for the app opened again')
        if (reopened) { w.lists().clear(); w.reopen() }
        await w.act({ do: 'answer', row, was })
        // The record says one is there: the row never goes again, whatever was seen.
        assert.deepEqual([states(w.view())[row], w.view().message ?? null], ['done', was ? null : W.wasTaken(W.rowName(row))])
        for (let i = 0; i < 6 && w.view().phase !== 'finished'; i++) {
          const at = await w.until(x => x.phase !== 'running')
          if (at.phase === 'rest') await w.pressRest()
          else if (at.phase === 'stopped') await w.act({ do: 'go-on' })
        }
        const end = await w.until(x => x.phase === 'finished')
        assert.ok(states(end).every(s => s === 'done'), JSON.stringify(states(end)))
        assert.equal(w.site.length, FURNITURE.table.rows.length)
      })
    }
  }
  for (const older of [undefined, true] as const) {
    it(`refused by the site and never read again${older ? ', on a server that does not say so' : ''}: what the member saw stands, and a row they saw in never goes again`, async () => {
      const w = world(FURNITURE, { site: n => (n === 3 ? 422 : 200), older })
      await w.toRest()
      await w.pressRest()
      const { row } = (await w.until(x => x.phase === 'stopped')).stop as { row: number }
      await w.act({ do: 'answer', row, was: true })
      const end = await w.until(x => x.phase === 'finished')
      assert.deepEqual([states(end)[row], w.view().message ?? null, w.log.filter(l => l === 'confirm done').length], ['done', null, 1])
      assert.equal(w.site.length, FURNITURE.table.rows.length)
    })
  }
  it('every write is on the record, and the late answer says it was not sent: the record goes before what the member saw', async () => {
    const w = world(FURNITURE, { site: n => (n === 3 ? null : 200), recorded: 'not_sent' })
    await w.toRest()
    await w.pressRest()
    const { row } = (await w.until(x => x.phase === 'stopped')).stop as { row: number }
    await w.act({ do: 'answer', row, was: true })
    await w.until(x => x.phase === 'finished')
    assert.equal(states(w.view())[row], 'not-sent')
  })
  for (const first of [false, true]) {
    it(`the answer 「${first ? W.was : W.wasNot}」 kept with its reply lost, then the other one after another look: the row is in and never goes again, said by what is so`, async () => {
      const w = world(FURNITURE, { site: n => (n === 3 ? null : 200), confirm: () => ({ kind: 'no-answer' }) })
      await w.toRest()
      await w.pressRest()
      const { row } = (await w.until(x => x.phase === 'stopped')).stop as { row: number }
      await w.act({ do: 'answer', row, was: first })
      assert.deepEqual([w.view().message, states(w.view())[row]], [T.offline, 'unknown'])
      await w.act({ do: 'answer', row, was: !first })
      const end = await w.until(x => x.phase === 'finished')
      assert.deepEqual([states(end)[row], w.view().message], ['done', (first ? W.saidIn : W.saidNotIn)(W.rowName(row))])
      assert.equal(w.site.length, FURNITURE.table.rows.length)
    })
  }
  it('a row in doubt: nothing more is sent, the server hears of that very write, and it goes on with the press still good', async () => {
    let early = true
    const w = world(FURNITURE, { site: n => (n === 3 ? null : 200), confirm: () => (early ? { kind: 'refused', code: 'BROWSER_TOO_EARLY', reason: null, retryAfterSec: 60 } : { kind: 'ok', value: {} }) })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.equal(v.stop?.kind, 'unknown')
    const row = (v.stop as { row: number }).row
    await w.act({ do: 'answer', row, was: false })
    assert.deepEqual([w.view().message, w.view().phase], [T.tooEarly, 'stopped'])
    early = false
    await w.act({ do: 'answer', row, was: false })
    assert.ok(w.log.includes('confirm not_done'))
    const end = await w.until(x => x.phase === 'finished')
    assert.deepEqual([states(end).filter(s => s === 'done').length, states(end)[row]], [5, 'not-sent'])
    // Once more only by a new press, under another name.
    await w.act({ do: 'go-on' })
    await w.until(x => x.phase === 'rest')
    assert.equal(w.site.length, 6)
    await w.pressRest()
    await w.until(x => x.phase === 'finished')
    assert.equal(w.site.length, 7)
    assert.equal(new Set([...w.requests.values()].map(r => r.item)).size, 7)
  })
  it('the window lost its hold on the page before the list was asked: the row is in doubt, never "not sent", and nothing more goes until the member says', async () => {
    const w = world(FURNITURE, { end: n => (n === 3 ? { kind: 'unknown' } : null) })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase !== 'running')
    assert.equal(v.stop?.kind, 'unknown')
    const { row } = v.stop as { row: number }
    assert.deepEqual([states(v)[row], w.site.length], ['unknown', 2])
    await w.act({ do: 'answer', row, was: true })
    const end = await w.until(x => x.phase === 'finished')
    assert.deepEqual([states(end).every(s => s === 'done'), w.site.length], [true, 5])
  })
  it('refused by the site and found unchanged, but another try of the page may have left with no record: in doubt, not refused', async () => {
    const w = world(FURNITURE, { site: n => (n === 3 ? 422 : 200), unchanged: true, strays: n => n === 3 })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase !== 'running')
    assert.equal(v.stop?.kind, 'unknown')
    assert.equal(states(v)[(v.stop as { row: number }).row], 'unknown')
  })
  it('the run lost right after its row was let go: in doubt, though nobody says how it ended', async () => {
    const w = world(FURNITURE, { lost: n => n === 3 })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase !== 'running')
    assert.equal(v.stop?.kind, 'unknown')
    assert.deepEqual([states(v)[(v.stop as { row: number }).row], w.site.length], ['unknown', 3])
  })
  it('refused by the site and read again as it was: the row is refused, not in doubt; two in a row stop it', async () => {
    const w = world(FURNITURE, { site: n => (n > 2 ? 422 : 200), unchanged: true })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.notEqual(v.stop?.kind, 'unknown')
    assert.deepEqual([states(v).filter(s => s === 'refused').length, states(v).includes('unknown'), w.site.length], [2, false, 4])
  })
  it('a refusal nobody read again is a doubt: the first one stands still', async () => {
    const w = world(FURNITURE, { site: n => (n > 2 ? 422 : 200) })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.equal(v.stop?.kind, 'unknown')
    assert.equal(w.site.length, 3)
  })
  it('signed out before any row was in: nothing went to an account yet, so it goes on by itself after the login', async () => {
    const w = world(FURNITURE, { end: n => (n === 1 ? { kind: 'stopped', why: 'need-login' } : null) })
    w.start()
    assert.equal((await w.until(x => x.phase === 'stopped')).accountUnchecked, undefined)
    await w.act({ do: 'go-on' })
    await w.first()
    assert.equal(w.site.length, 1)
  })
  for (const reopened of [false, true]) {
    it(`signed out with rows in, and nothing tells the account${reopened ? ', the app opened again' : ''}: not one row more goes by coming back alone; the member's own press goes on`, async () => {
      const w = world(FURNITURE, { end: n => (n === 4 ? { kind: 'stopped', why: 'need-login' } : null) })
      await w.toRest()
      await w.pressRest()
      const v = await w.until(x => x.phase === 'stopped')
      assert.deepEqual([v.stop?.kind, v.accountUnchecked, w.site.length], ['login', true, 3])
      if (reopened) { w.lists().clear(); w.reopen() }
      await w.act({ do: 'go-on' })
      const still = w.view()
      assert.deepEqual([still.phase, w.site.length], [reopened ? 'rest' : 'stopped', 3])
      if (reopened) await w.pressRest()
      else await w.act({ do: 'go-on', sameAccount: true })
      await w.until(x => x.phase === 'finished')
      // Nothing is pressed for twice while the app stays open: the press for the rest still stands.
      assert.deepEqual([w.site.length, w.log.filter(l => l === 'press').length], [6, reopened ? 4 : 3])
    })
  }
  it('signed out with rows in, and the site\'s account is seen: the same one goes on by itself', async () => {
    const w = world(FURNITURE, { account: () => 'mark-a', end: n => (n === 4 ? { kind: 'stopped', why: 'need-login' } : null) })
    await w.toRest()
    await w.pressRest()
    assert.equal((await w.until(x => x.phase === 'stopped')).accountUnchecked, undefined)
    await w.act({ do: 'go-on' })
    await w.until(x => x.phase === 'finished')
    assert.equal(w.site.length, 6)
  })
  for (const [name, subject] of [['a register of furniture', FURNITURE], ['bookings of a room', LECTURES]] as const) {
    for (const reopened of [false, true]) {
      it(`${name}: signed in as another account on the way${reopened ? ', the app opened again' : ''}: not one row more goes until the account is the list's again`, async () => {
        const out = 4
        let who = 'mark-a'
        const w = world(subject, { account: () => who, end: n => (n === out ? { kind: 'stopped', why: 'need-login' } : null) })
        await w.toRest()
        await w.pressRest()
        const v = await w.until(x => x.phase === 'stopped')
        assert.deepEqual([v.stop?.kind, v.accountUnchecked], ['login', undefined], 'the app looks by itself: nothing to tell the member')
        assert.equal(w.site.length, 3)
        who = 'mark-b'
        if (reopened) { w.lists().clear(); w.reopen() }
        await w.act({ do: 'go-on' })
        if (reopened) await w.pressRest()
        const other = await w.until(x => x.phase === 'stopped')
        assert.deepEqual(other.stop, { kind: 'could-not', why: T.otherAccount, account: true })
        assert.equal(w.site.length, 3)
        // No try of the member's gets past it.
        await w.act({ do: 'go-on' })
        await w.pressRest()
        await w.until(x => x.phase === 'stopped')
        assert.equal(w.site.length, 3)
        who = 'mark-a'
        await w.act({ do: 'go-on' })
        await w.pressRest()
        await w.until(x => x.phase === 'finished')
        assert.equal(new Set(w.site.map(s => JSON.stringify(s))).size, subject.table.rows.length)
        assert.equal(w.site.length, subject.table.rows.length)
      })
    }
  }
  for (const [name, subject] of [['a register of furniture', FURNITURE], ['bookings of a room', LECTURES]] as const) {
    for (const [how, over, why] of [
      ['not readable before it is let go', { account: (n: number) => (n === 4 ? null : 'mark-a') }, T.accountUnread],
      ['not readable once let go', { account: () => 'mark-a', accountLate: (n: number) => (n === 4 ? null : undefined) }, T.accountUnread],
      ['another once let go', { account: () => 'mark-a', accountLate: (n: number) => (n === 4 ? true : undefined) }, T.accountChanged],
    ] as const) {
      it(`${name}: the account ${how}: the row is not in, not in doubt, and nothing goes on by itself; pressed again, every row is in once`, async () => {
        const w = world(subject, over)
        await w.toRest()
        await w.pressRest()
        const v = await w.until(x => x.phase === 'stopped' || x.phase === 'finished')
        // The last row, once let go, leaves nothing to stand still for: the row says why itself.
        if (v.phase === 'finished') { assert.match(v.states[3].why ?? '', /サイトに(入っている人が|だれが入っているか)/); assert.equal(v.states[3].wait, why === T.accountChanged ? 'sign_in' : undefined) }
        else {
          assert.deepEqual(v.stop, { kind: 'could-not', why, openSite: true, ...(why === T.accountChanged ? { wait: 'sign_in' } : {}) })
          // The site is one press away, and that is all: asked for again, it is still this list that goes on.
          assert.equal(w.lists().start({ companyId: COMPANY, conversationId: 'c-1', companyRoot: null, site: subject.site, skill: 'sample', task: '見本を登録する', said: [], table: subject.table, columns: subject.columns, still: () => true, onCard: () => {} }).words, T.unfinished)
        }
        assert.deepEqual([w.site.length, states(v).filter(s => s === 'unknown' || s === 'sending')], [3, []])
        await new Promise(r => setTimeout(r, 20))
        assert.equal(w.site.length, 3, 'nothing goes on by itself')
        await w.act({ do: 'go-on' })
        await w.pressRest()
        await w.until(x => x.phase === 'finished')
        assert.deepEqual([w.site.length, new Set(w.site.map(s => JSON.stringify(s))).size], [subject.table.rows.length, subject.table.rows.length])
      })
    }
  }
  it('what is kept of the account is no more than what tells it from another: not its mark, and unlike in two lists', async () => {
    const kept: string[] = []
    for (let i = 0; i < 2; i++) {
      const w = world(FURNITURE, { account: () => 'mark-a' })
      await w.toRest()
      const k = w.onDisk()!
      assert.ok(k.account)
      assert.equal(JSON.stringify([k, w.view()]).includes('mark-a'), false)
      kept.push(k.account)
      w.lists().clear()
      fs.rmSync(path.join(dir, 'lists'), { recursive: true, force: true })
    }
    assert.notEqual(kept[0], kept[1])
  })
  it('before any row left, the member may still change the account; that of the first row that leaves is the list\'s', async () => {
    let who = 'mark-a'
    const w = world(FURNITURE, { account: () => who })
    w.start()
    await w.until(v => !!v.first?.places)
    await w.act({ do: 'pause' })
    await w.until(v => v.phase === 'stopped')
    who = 'mark-b'
    await w.act({ do: 'go-on' })
    await w.first()
    await w.first()
    await w.pressRest()
    await w.until(v => v.phase === 'finished')
    assert.equal(w.site.length, FURNITURE.table.rows.length)
  })
  for (const [how, over] of [
    ['the server did not let it in', { admit: (n: number) => (n === 1 ? { kind: 'refused', code: 'BROWSER_AI_STOPPED', reason: null, retryAfterSec: null } as const : null) }],
    ['it was let in, and did not go', { late: (n: number) => n === 1 }],
  ] as const) {
    it(`the first row did not leave (${how}): its account is not the list's, and the member may still change it`, async () => {
      const w = world(FURNITURE, { account: n => (n === 2 ? 'mark-b' : 'mark-a'), ...over })
      const kept: Array<string | undefined> = []
      w.start()
      await w.first()
      const v = await w.until(x => (x.phase === 'stopped' && x.stop?.kind !== 'login') || !!x.first?.places)
      kept.push(w.onDisk()?.account)
      if (v.phase === 'stopped') await w.act({ do: 'go-on' })
      // The next one goes, as the other account; that is the list's from here on.
      await w.first()
      const next = await w.until(x => !!x.first?.places || x.phase === 'stopped')
      kept.push(w.onDisk()?.account)
      if (next.first?.places) await w.act({ do: 'first', row: next.first.row, pressed: true })
      const other = await w.until(x => x.phase === 'stopped')
      assert.deepEqual([other.stop, w.site.length], [{ kind: 'could-not', why: T.otherAccount, account: true }, 1])
      assert.deepEqual([kept[0], typeof kept[1]], [undefined, 'string'])
    })
  }
  it('stopped for another account and asked again: a new list with its own first presses, and no row twice', async () => {
    let who = 'mark-a'
    const w = world(FURNITURE, { account: () => who })
    await w.toRest()
    who = 'mark-b'
    await w.pressRest()
    await w.until(v => v.phase === 'stopped')
    w.start()
    await w.first()
    await w.first()
    await w.pressRest()
    await w.until(v => v.phase === 'finished')
    assert.equal(new Set(w.site.map(s => s.nm)).size, FURNITURE.table.rows.length)
    assert.equal(w.site.length, FURNITURE.table.rows.length)
  })
  it('a Skill without a marker: the member is told which account and which press only when a login ran out with rows sent', async () => {
    const stoppedAt = async (n: number) => {
      const w = world(FURNITURE, { end: x => (x === n ? { kind: 'stopped', why: 'need-login' } : null) })
      if (n === 1) w.start()
      else { await w.toRest(); await w.pressRest() }
      const v = await w.until(x => x.phase === 'stopped')
      w.lists().clear()
      fs.rmSync(path.join(dir, 'lists'), { recursive: true, force: true })
      return v
    }
    const [none, some] = [await stoppedAt(1), await stoppedAt(4)]
    assert.deepEqual([none.accountUnchecked, some.accountUnchecked], [undefined, true])
    const note = (v: BrowserListView) => listStopWords(v.stop!, String, '', v.accountUnchecked).note
    assert.deepEqual([note(none).includes(W.sameLogin), note(some).includes(W.sameLogin)], [false, true])
  })
  it('the AI stopped by someone with the say: it stands still at once, and the row waits as it was', async () => {
    const w = world(FURNITURE, { end: n => (n === 3 ? { kind: 'stopped', why: 'ai-stopped' } : null) })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.deepEqual([w.runs(), states(v).filter(s => s === 'todo').length], [3, 4])
  })
  it('the Skill approved anew sends another value of its own: the first rows are looked at again, and the rest follows them', async () => {
    const w = world(FURNITURE, {
      admit: n => (n === 3 ? { kind: 'refused', code: 'BROWSER_REQUEST_LIST_OTHER_SKILL', reason: null, retryAfterSec: null } : null),
      hand: (_f, n): Record<string, string> => (n > 3 ? { kind: 'desk2' } : {}),
    })
    await w.toRest()
    await w.pressRest()
    await w.until(x => x.phase === 'stopped')
    await w.act({ do: 'go-on' })
    await w.first()
    await w.first()
    await w.until(x => x.phase === 'rest')
    await w.pressRest()
    await w.until(x => x.phase === 'finished')
    assert.deepEqual(w.site.map(s => s.kind), ['desk', 'desk', 'desk2', 'desk2', 'desk2', 'desk2'])
  })
  for (const [business, why] of [['differs', T.differs(2)], ['still-before', T.stillBefore(2)]] as const) {
    it(`read back as ${business}: the site took that row, and the rest waits`, async () => {
      const w = world(FURNITURE, { end: n => (n === 3 ? { kind: 'done', business } : null) })
      await w.toRest()
      await w.pressRest()
      const v = await w.until(x => x.phase === 'stopped')
      assert.deepEqual([v.stop, states(v).filter(s => s === 'done').length, w.site.length], [{ kind: 'could-not', why }, 3, 3])
      // Kept with the row: once the list goes on, nothing else says that its value is another. Still as before, it may be slow to show.
      const rows = listTableView(v.table, v.edits, v.states).rows
      assert.deepEqual(rows.filter(r => r.is === 'person').length, business === 'differs' ? 1 : 0)
    })
  }
  for (const [name, inVain, waits] of [
    ['every row looked for in vain: after two of them the rest are looked for once each', () => true, [true, true, false, false, false, false]],
    ['two in vain, but not one after the other: each is waited for', (n: number) => n % 2 === 1, [true, true, true, true, true, true]],
    ['one seen after them: the next is waited for again', (n: number) => n !== 3, [true, true, false, true, true, false]],
  ] as const) {
    it(name, async () => {
      const w = world(FURNITURE, { inVain })
      await w.toRest()
      await w.pressRest()
      await w.until(x => x.phase === 'finished')
      assert.deepEqual(w.waited, waits)
    })
  }
  for (const [how, answer] of [['in', 200], ['refused by the site', 422]] as const) {
    it(`the row is ${how}, and the login was out after it: it is never told as not sent, and the login goes on with the others`, async () => {
      const w = world(FURNITURE, { account: () => 'mark-a', unchanged: true, site: n => (n === 3 ? answer : 200), after: n => (n === 3 ? { kind: 'stopped', why: 'need-login' } : null) })
      await w.toRest()
      await w.pressRest()
      const v = await w.until(x => x.phase === 'stopped' || x.phase === 'finished')
      assert.deepEqual([v.stop, w.site.length, states(v)[2]], [{ kind: 'login' }, 3, answer === 200 ? 'done' : 'refused'])
      assert.deepEqual(listStopWords(v.stop!, W.rowName, '3件', v.accountUnchecked), { headline: '3件。ログインが要ります', note: '残りの行は、まだ送っていません。ログインすると、残りから続けます。' })
      assert.equal(listStopWords(v.stop!, W.rowName, '', true).note, `残りの行は、まだ送っていません。${W.sameLogin}`)
      await w.act({ do: 'go-on' })
      await w.until(x => x.phase === 'finished')
      assert.equal(w.site.length, 6)
    })
    it(`the last row is ${how}, and the login was out after it: the list is through, with no word of a row left`, async () => {
      const w = world(FURNITURE, { unchanged: true, site: n => (n === 6 ? answer : 200), after: n => (n === 6 ? { kind: 'stopped', why: 'need-login' } : null) })
      await w.toRest()
      await w.pressRest()
      const v = await w.until(x => x.phase === 'stopped' || x.phase === 'finished')
      assert.deepEqual([v.phase, v.stop, w.site.length], ['finished', undefined, 6])
    })
    it(`the row is ${how} and its run ended for a reason that is not the row's: the row keeps its answer, the list stands still, and no other row goes before a press`, async () => {
      const w = world(FURNITURE, { unchanged: true, site: n => (n === 3 ? answer : 200), after: n => (n === 3 ? { kind: 'stopped', why: 'window-closed' } : null) })
      await w.toRest()
      await w.pressRest()
      const v = await w.until(x => x.phase === 'stopped' || x.phase === 'finished')
      assert.deepEqual([v.phase, v.stop, w.site.length], ['stopped', { kind: 'could-not', why: 'サイトの窓が閉じられました' }, 3])
      assert.deepEqual(states(v), ['done', 'done', answer === 200 ? 'done' : 'refused', 'todo', 'todo', 'todo'])
      await w.act({ do: 'go-on' })
      assert.equal(w.site.length, 3)
      await w.until(x => x.phase === 'rest')
      await w.pressRest()
      const end = await w.until(x => x.phase === 'finished')
      // The row that was in is not sent again; one the site refused waits for the member to choose it.
      assert.deepEqual([w.site.length, states(end).filter(x => x === 'done').length], [6, answer === 200 ? 6 : 5])
    })
  }
  it('the row is in, and its page asks for a write the Skill does not name: the row stays in, and the rest is not for one press', async () => {
    const w = world(FURNITURE, { outside: n => n === 3 })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped' || x.phase === 'finished')
    assert.deepEqual([v.stop, states(v)[2], w.site.length], [{ kind: 'each', why: T.outside }, 'done', 3])
  })
  for (const [code, why] of [['BROWSER_REQUEST_LIST_STOPPED', T.siteRefuses], ['BROWSER_REQUEST_PRESS_LATE', T.late], ['BROWSER_REQUEST_LIST_OTHER_SKILL', T.skillChanged], ['BROWSER_AI_STOPPED', 'AI の動きが止められました（緊急停止）'], ['BROWSER_REQUEST_RESTARTED', T.restarted]] as const) {
    it(`the server lets no more in (${code}): it says so, nothing sent`, async () => {
      const w = world(FURNITURE, { admit: n => (n > 2 ? { kind: 'refused', code, reason: null, retryAfterSec: null } : null) })
      await w.toRest()
      await w.pressRest()
      const v = await w.until(x => x.phase === 'stopped')
      assert.deepEqual([v.stop?.kind === 'could-not' && v.stop.why, w.site.length, states(v).filter(s => s === 'todo').length], [why, 2, 4])
    })
  }
  it('no answer to the admission: the row may have been let in, so it never goes under that name again', async () => {
    const w = world(FURNITURE, { admit: n => (n === 3 ? { kind: 'no-answer' } : null) })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.deepEqual([v.stop?.kind, w.site.length, states(v).filter(s => s === 'not-sent').length], ['could-not', 2, 1])
    await w.act({ do: 'go-on' })
    await w.until(x => x.phase === 'rest')
    await w.pressRest()
    await w.until(x => x.phase === 'finished')
    assert.equal(w.site.length, 6)
  })
  it('the app closed and opened: the list stands there, nothing goes by itself, a new press sends the rest', async () => {
    const w = world(FURNITURE)
    await w.toRest()
    w.lists().clear()
    w.reopen()
    assert.equal(w.view().phase, 'rest')
    await w.pressRest()
    await w.until(x => x.phase === 'finished')
    assert.equal(w.site.length, 6)
  })
  it('signed out: what waits is let go of, and nothing is sent', async () => {
    const w = world(FURNITURE)
    w.start()
    await w.until(v => !!v.first?.places)
    w.lists().clear()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(w.site.length, 0)
    assert.equal(w.onDisk()!.run.phase, 'stopped')
  })
})

describe('a table still being read is begun only for the member who asked, while they want it', () => {
  for (const [how, member, at, stopped, begun] of [
    ['nothing changed', 'u-1', 's', false, true], ['another member signed in', 'u-2', 's', false, false], ['nobody is signed in', null, 's', false, false],
    ['another server', 'u-1', 's-2', false, false], ['the consultation was stopped', 'u-1', 's', true, false],
  ] as const) {
    it(`${how}: ${begun ? 'begun' : 'no card, no run, nothing kept'}`, async () => {
      let [user, server]: [string | null, string] = ['u-1', 's']
      const [cards, ran, kept]: [string[], number[], unknown[]] = [[], [], []]
      const wired = wireBrowserLists({ match: async () => null,
        server: () => server, userId: () => user, api: {} as never, log: { warn: () => {} }, look: async () => NONE_THERE, work: async () => { ran.push(1); return { words: 'x' } },
        store: { save: (o: unknown) => { kept.push(o); return true }, all: () => [], tidy: () => {}, shown: () => {} } as never,
      })
      open.push(() => wired.clear())
      const cut = new AbortController()
      const list = startListFromFile({
        lists: wired, makerOf: () => null, readTable: () => ({ ok: true, table: FURNITURE.table }),
        files: () => ({ dispose: async () => {}, prepare: async () => {
          ;[user, server] = [member, at]
          if (stopped) cut.abort()
          return { ok: true, prepared: { file: { folder: '表', name: '机.csv', bytes: new Uint8Array() } } } as never
        } }),
      })
      const said = await list({ companyId: COMPANY, conversationId: 'c-1', companyRoot: null, site: FURNITURE.site, skill: 'sample', task: '見本を登録する', said: [], file: '表/机.csv', columns: FURNITURE.columns, signal: cut.signal, onCard: id => cards.push(id) })
      // The site is looked at first: the row's run comes right after.
      await new Promise(resolve => setTimeout(resolve, 5))
      assert.deepEqual([said.notStarted !== true, cards.length > 0, kept.length > 0, ran.length > 0], [begun, begun, begun, begun])
    })
  }
  it('signed out and in again as the same member: not begun either, as everything else of before the sign-out', () => {
    const w = world(FURNITURE)
    const still = w.lists().asker(new AbortController().signal)
    assert.equal(still(), true)
    w.lists().clear()
    assert.equal(still(), false)
  })
})

describe('the same rows asked for again', () => {
  for (const [name, subject] of [['a register of furniture', FURNITURE], ['bookings of a room', LECTURES]] as const) {
    /** Rows like the subject's own, and none of them. */
    const others = (n: number) => subject.table.rows.slice(0, n).map(r => r.map(c => c.replace(/\d(?=\D*$)|郎$|子$/, d => (/\d/.test(d) ? String((Number(d) + 5) % 10) : '美'))))
    /** The page puts nothing of its own beside the table. */
    const plain: Subject = { ...subject, page: () => ({ ...subject.fields }) }
    const notChosen = (v: BrowserListView) => listTableView(v.table, v.edits, v.states).rows.filter(r => r.before).map(r => [r.goes, r.why])
    it(`${name}: a list that still goes on is never begun a second time, also after the app was opened again`, async () => {
      const w = world(subject)
      w.start()
      await w.first()
      await w.until(v => !!v.first?.places)
      const card = w.card()
      w.lists().clear()
      w.reopen()
      // Another order, another spelling of the same Skill: the rows are what counts.
      const table = { ...subject.table, rows: [...subject.table.rows].reverse() }
      assert.equal(w.start({ table, skill: '.claude/skills/sample' }).words, T.unfinished)
      assert.deepEqual([w.card(), w.site.length], [card, 1])
      // Other rows are not it.
      assert.equal(w.start({ table: { ...subject.table, rows: others(4) } }).words, T.started(4))
    })
    it(`${name}: a row read back with one of its values is not said to be in; with two together it is`, async () => {
      const w = world(plain, { end: () => ({ kind: 'done', business: 'matched' }), shows: n => (n % 2 ? 1 : 2) })
      await w.toRest()
      await w.pressRest()
      const v = await w.until(x => x.phase === 'finished')
      assert.deepEqual(listTableView(v.table, v.edits, v.states).rows.map(r => r.is), subject.table.rows.map((_, i) => (i % 2 ? 'done' : 'unknown')))
    })
    it(`${name}: of the rows sent before, those read back as in are there; the others may be, and are never said to be`, async () => {
      const w = world(plain, { end: n => (n % 2 ? { kind: 'done', business: 'matched' } : { kind: 'done', business: 'unconfirmed' }) })
      await w.toRest()
      await w.pressRest()
      const was = (await w.until(v => v.phase === 'finished')).states
      w.start()
      const v = await w.until(x => x.phase === 'finished')
      const now = listTableView(v.table, v.edits, v.states).rows.map(r => r.is)
      assert.deepEqual(now, subject.table.rows.map((_, i) => (was[i].unseen ? 'unknown' : 'already')))
      assert.equal(new Set(now).size, 2)
    })
    it(`${name}: a column more, or one less, than went before: the rows stay out, and none is said to be in`, async () => {
      const w = world(plain, { end: () => ({ kind: 'done', business: 'matched' }) })
      await w.toRest()
      await w.pressRest()
      await w.until(v => v.phase === 'finished')
      // The very same columns: there.
      await new Promise(r => setTimeout(r, 20))
      assert.equal(w.start().words, T.started(subject.table.rows.length))
      const same = await w.until(x => x.phase === 'finished')
      assert.ok(listTableView(same.table, same.edits, same.states).rows.every(r => r.is === 'already'))
      const more = { table: { columns: [...subject.table.columns, '備考欄'], rows: subject.table.rows.map(r => [...r, 'x']) }, columns: [...subject.columns, { column: '備考欄', label: '備考欄' }] }
      for (const other of [more, { columns: subject.columns.slice(1) }]) {
        // The list before it gives the site back first.
        await new Promise(r => setTimeout(r, 20))
        assert.equal(w.start(other).words, T.started(subject.table.rows.length))
        const v = await w.until(x => x.phase === 'finished')
        const now = listTableView(v.table, v.edits, v.states).rows
        assert.ok(now.every(r => r.is === 'unknown' && !r.goes), JSON.stringify(now.map(r => r.is)))
      }
    })
    it(`${name}: the page put a value of its own beside the table: whatever was read back, none of the rows is said to be in`, async () => {
      const w = world(subject, { end: () => ({ kind: 'done', business: 'matched' }) })
      await w.toRest()
      await w.pressRest()
      await w.until(v => v.phase === 'finished')
      await new Promise(r => setTimeout(r, 20))
      w.start()
      const v = await w.until(x => x.phase === 'finished')
      assert.ok(listTableView(v.table, v.edits, v.states).rows.every(r => r.is === 'unknown'))
    })
    it(`${name}: a table with the same row twice, of which one was sent: one of the two is said to be in`, async () => {
      const w = world(plain, { end: () => ({ kind: 'done', business: 'matched' }) })
      const two = { ...subject.table, rows: subject.table.rows.slice(0, 2) }
      w.start({ table: two })
      await w.first()
      await w.first()
      await w.until(v => v.phase === 'finished')
      await new Promise(r => setTimeout(r, 20))
      w.start({ table: { ...two, rows: [...two.rows, two.rows[0]] } })
      const v = await w.until(x => x.phase === 'finished')
      assert.deepEqual(listTableView(v.table, v.edits, v.states).rows.map(r => r.is), ['already', 'already', 'unknown'])
    })
    for (const added of [1, 2]) {
      it(`${name}: ${added} row(s) added to a table that is through: only those go, and it is through again, day after day`, async () => {
        const w = world(subject)
        await w.toRest()
        await w.pressRest()
        await w.until(v => v.phase === 'finished')
        const sent = w.site.length
        const table = { ...subject.table, rows: [...subject.table.rows, ...others(added)] }
        assert.equal(w.start({ table }).words, T.started(table.rows.length))
        for (let i = 0; i < added; i++) assert.ok((await w.first()).row >= subject.table.rows.length)
        const v = await w.until(x => x.phase === 'finished')
        assert.equal(w.site.length, sent + added)
        assert.deepEqual(notChosen(v), subject.table.rows.map(() => [false, W.sentBefore]))
        // The next day, with nothing new: not refused, and through at once with nothing sent.
        assert.equal(w.start({ table }).words, T.started(table.rows.length))
        assert.equal((await w.until(x => x.phase !== 'first')).phase, 'finished')
        assert.equal(w.site.length, sent + added)
        // Wanted once more after all: one press, and they are rows like any other.
        await w.act({ do: 'take-before' })
        await w.first()
        await w.first()
        await w.until(x => x.phase === 'rest')
        assert.deepEqual(notChosen(w.view()), [])
      })
    }
    it(`${name}: stopped by the member and asked again with the table put right: the row sent stays out, and the first list can send nothing more`, async () => {
      const w = world(subject)
      w.start()
      const { row } = await w.first()
      await w.until(v => !!v.first?.places)
      await w.act({ do: 'pause' })
      await w.until(v => v.phase === 'stopped')
      await new Promise(r => setTimeout(r, 20))
      const old = w.card()
      const fixed = others(subject.table.rows.length)
      const table = { ...subject.table, rows: subject.table.rows.map((r, i) => (i === row || i === subject.table.rows.length - 1 ? r : fixed[i])) }
      assert.equal(w.start({ table }).words, T.started(table.rows.length))
      const [a, b] = [await w.first(), await w.first()]
      assert.ok(a.row !== row && b.row !== row)
      const v = await w.until(x => x.phase === 'rest')
      assert.deepEqual(notChosen(v), [[false, W.sentBefore]])
      // The first list: over, whatever is pressed on it, also after the app was opened again.
      for (const again of [false, true]) {
        if (again) { w.lists().clear(); w.reopen() }
        for (const act of [{ do: 'go-on' }, { do: 'take-before' }, { do: 'edit', edits: { cells: {}, go: {} } }] as const) await w.lists().act(COMPANY, old, act)
        const was = w.lists().view(COMPANY, old)
        assert.ok(was.ok && was.view.phase === 'finished' && was.view.ended)
      }
      assert.equal(w.site.length, 3)
    })
  }
  it('a heading more or less in the Skill since: the rows are known by the headings both have', async () => {
    const w = world(FURNITURE)
    await w.toRest()
    await w.pressRest()
    await w.until(v => v.phase === 'finished')
    w.start({ columns: FURNITURE.columns.slice(0, 2) })
    assert.equal(notSent(w.view()), 0)
  })
})

/** Rows that wait to go. */
const notSent = (v: BrowserListView) => listTableView(v.table, v.edits, v.states).rows.filter(r => r.goes).length

/** The member pasted the whole table into their request. */
const pasted = (t: Subject['table']) => ({ texts: [`この表を入れて\n${t.rows.map(r => r.join('\t')).join('\n')}`] })
const frameOf = (subject: Subject, more: Record<string, unknown>) => ({ frames: [{ frame: 1, method: 'POST', path: subject.path, query: null, fields: subject.fields ?? {}, left: 1, max: 1, bind: subject.bind, confirm: 'person', button: '送る', ...more }] }) as never

describe('a write that is the person\'s own to send', () => {
  const show = { [FURNITURE.site]: { kind: '種類' }, [LECTURES.site]: { title: '題名', status: '様子' } }
  for (const [name, subject, money] of [['a register of furniture, with an amount', FURNITURE, ['amt']], ['bookings of a room', LECTURES, undefined]] as const) {
    const listed = (more: Record<string, unknown> = {}) => frameOf(subject, { listed: true, show: show[subject.site], ...(money ? { money } : {}), ...more })
    it(`${name}: marked by the company, two on their own cards and the rest with one press`, async () => {
      const w = world(subject, { run: listed() })
      w.start({ given: pasted(subject.table) })
      await w.first()
      await w.first()
      const v = await w.until(x => x.phase === 'rest')
      const t = listTableView(v.table, v.edits, v.states, v.person)
      assert.deepEqual([t.going, t.each, t.sums.map(s => s.label), t.noSum], [subject.table.rows.length - 2, 0, money ? ['取得額'] : [], false])
      await w.pressRest()
      await w.until(x => x.phase === 'finished')
      assert.equal(w.site.length, subject.table.rows.length)
      assert.equal(w.log.filter(l => l === 'press').length, 3)
    })
    it(`${name}: not marked, or with a file, nothing of it goes as a list`, async () => {
      for (const [more, why] of [[{ listed: undefined }, T.personSends], [{ files: { doc: '書類' } }, T.sendsFile]] as const) {
        const w = world(subject, { run: listed(more) })
        w.start({ given: pasted(subject.table) })
        const v = await w.until(x => x.phase === 'stopped')
        assert.deepEqual([v.stop, w.site.length], [{ kind: 'each', why }, 0])
      }
    })
    it(`${name}: a row the member did not give whole leaves the press and goes on its own card, or not at all`, async () => {
      const w = world(subject, { run: listed() })
      const last = subject.table.rows.length - 1
      // The values of the last two rows stand in the request, but never together in one line.
      const mixed = subject.table.rows.map((r, i) => (i < last - 1 ? r : [r[0], ...subject.table.rows[i === last ? last - 1 : last].slice(1)]))
      w.start({ given: pasted({ ...subject.table, rows: mixed }) })
      const seen = [(await w.first()).row, (await w.first()).row]
      const v = await w.until(x => x.phase === 'rest')
      const t = listTableView(v.table, v.edits, v.states, v.person)
      const alone = [last - 1, last].filter(r => !seen.includes(r))
      assert.deepEqual(t.rows.filter(r => r.goes && r.alone).map(r => [r.row, r.alone]), alone.map(r => [r, [W.foreign]]))
      const presses = () => w.log.filter(l => l === 'press').length
      const before = presses()
      await w.pressRest()
      const card = await w.until(x => x.phase === 'each' && !!x.first?.places)
      // Its own card, with a press of its own; left out there, it stays out.
      assert.ok(alone.includes(card.first!.row))
      const onTheWay = w.site.length
      assert.equal(presses() - before, t.going > 0 ? 1 : 0)
      await w.act({ do: 'skip', row: card.first!.row })
      for (let i = 1; i < alone.length; i++) await w.first()
      await w.until(x => x.phase === 'finished')
      assert.equal(w.site.length, onTheWay + alone.length - 1)
    })
    it(`${name}: nothing of the member's own words: every row on its own card`, async () => {
      const w = world(subject, { run: listed() })
      w.start()
      await w.first()
      await w.first()
      const v = await w.until(x => x.phase === 'rest')
      assert.equal(listTableView(v.table, v.edits, v.states, v.person).going, 0)
      await w.pressRest()
      for (let i = 2; i < subject.table.rows.length; i++) await w.first()
      await w.until(x => x.phase === 'finished')
      assert.deepEqual([w.site.length, w.log.filter(l => l === 'press').length], [subject.table.rows.length, subject.table.rows.length])
    })
  }
  it('a file the member gave, one amount changed since by the AI: the others go with one press, that row on its own card with what it was', async () => {
    const w = world(FURNITURE, { run: frameOf(FURNITURE, { listed: true, show: { kind: '種類' }, money: ['amt'] }) })
    const rows = FURNITURE.table.rows.map((r, i) => (i === 4 ? [r[0], r[1], '29900', r[3]] : r))
    w.start({ table: { ...FURNITURE.table, rows }, given: { texts: ['はい'], ...rowsBesideCopy(FURNITURE.table, { ...FURNITURE.table, rows }) } })
    await w.first()
    await w.first()
    const v = await w.until(x => x.phase === 'rest')
    const t = listTableView(v.table, v.edits, v.states, v.person)
    assert.deepEqual([t.going, t.rows.filter(r => r.alone && r.goes).map(r => r.alone)], [3, [[W.changed({ column: '取得額', from: '20400', to: '29900' })]]])
    assert.equal(v.person?.copied, true)
  })
  it('a table saved again by another program: no row goes twice', async () => {
    const w = world(FURNITURE, { run: frameOf(FURNITURE, { listed: true, show: { kind: '種類' }, money: ['amt'] }) })
    w.start({ given: pasted(FURNITURE.table) })
    await w.first()
    await w.first()
    await w.until(x => x.phase === 'rest')
    await w.pressRest()
    await w.until(x => x.phase === 'finished')
    const sent = w.site.length
    const table = { ...FURNITURE.table, rows: FURNITURE.table.rows.map(r => [r[0], r[1], `${Number(r[2]).toLocaleString('en-US')}円`, r[3]]) }
    w.start({ table, given: pasted(table) })
    const v = await w.until(x => x.phase !== 'first')
    assert.deepEqual([v.phase, w.site.length], ['finished', sent])
  })
  it('the mark taken off after the press: the rest stand still, and nothing goes by the press', async () => {
    const over = { run: frameOf(FURNITURE, { listed: true, show: { kind: '種類' } }) as { frames: Array<{ listed?: true }> } }
    const w = world(FURNITURE, over as never)
    w.start({ given: pasted(FURNITURE.table) })
    await w.first()
    await w.first()
    await w.until(x => x.phase === 'rest')
    delete over.run.frames[0].listed
    await w.pressRest()
    const v = await w.until(x => x.phase === 'stopped')
    assert.deepEqual([v.stop?.kind, w.site.length], ['each', 2])
  })
  for (const [name, subject] of [['a register of furniture', FURNITURE], ['bookings of a room', LECTURES]] as const) {
    const all = () => { const { frames: [f] } = frameOf(subject, { listed: true, showAll: true }) as unknown as { frames: [Record<string, unknown>] }; delete f.bind; return { frames: [f] } as never }
    it(`${name}: steps learned from the site's own page, whose fields nobody declared`, async () => {
      const w = world(subject, { run: all(), headings: () => new Map(Object.entries(subject.bind).map(([f, heading]) => [f, { heading, secret: false }])) as never })
      w.start({ given: pasted(subject.table) })
      const one = await w.first()
      for (const heading of Object.values(subject.bind)) assert.ok(one.places!.some(p => p.name === heading), heading)
      await w.first()
      await w.until(x => x.phase === 'rest')
      await w.pressRest()
      await w.until(x => x.phase === 'finished')
      assert.equal(w.site.length, subject.table.rows.length)
    })
    it(`${name}: a page that cannot be asked which fields hide a password sends nothing`, async () => {
      const w = world(subject, { run: all(), headings: () => null })
      w.start({ given: pasted(subject.table) })
      await w.until(x => x.phase === 'stopped')
      assert.equal(w.site.length, 0)
    })
  }
  it('a column that reached no place of the first writes is never pressed for', async () => {
    const { frames: [f] } = frameOf(FURNITURE, { listed: true, showAll: true }) as unknown as { frames: [Record<string, unknown>] }
    delete f.bind
    const w = world(FURNITURE, { run: { frames: [f] } as never, headings: () => new Map() as never, hand: () => ({ amt: '' }) })
    w.start({ given: pasted(FURNITURE.table) })
    await w.first()
    await w.first()
    const v = await w.until(x => x.phase === 'stopped')
    assert.deepEqual(v.stop, { kind: 'each', why: T.notBound('取得額') })
    assert.deepEqual(listTableView(v.table, v.edits, v.states).rows.map(r => r.is).filter(is => is !== 'not_yet'), ['unknown', 'unknown'])
  })
  it('…nor is a row of it said to be in, in a table that ends before any press for the rest', async () => {
    const { frames: [f] } = frameOf(FURNITURE, { listed: true, showAll: true }) as unknown as { frames: [Record<string, unknown>] }
    delete f.bind
    const table = { ...FURNITURE.table, rows: FURNITURE.table.rows.slice(0, 2) }
    for (const missed of [true, false]) {
      const w = world(FURNITURE, { run: { frames: [f] } as never, headings: () => new Map() as never, end: () => ({ kind: 'done', business: 'matched' }), ...(missed ? { hand: () => ({ amt: '' }) } : {}) })
      w.start({ table, given: pasted(table) })
      await w.first()
      await w.first()
      const v = await w.until(x => x.phase === 'finished')
      assert.deepEqual(listTableView(v.table, v.edits, v.states).rows.map(r => r.is), missed ? ['unknown', 'unknown'] : ['done', 'done'])
      w.lists().clear()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('what became of a row', () => {
  it('a list an older app kept, stopped at an earlier write in doubt: that is still said', async () => {
    const w = world(FURNITURE)
    w.start()
    await w.first()
    await w.until(x => !!x.first?.places)
    await w.act({ do: 'pause' })
    const card = w.card()
    const kept = w.onDisk()!
    w.lists().clear()
    const store = createBrowserListStore<KeptList>({ box, dir: () => path.join(dir, 'lists') })
    store.save({ server: 's', userId: 'u-1', companyId: COMPANY, cardId: card }, { ...kept, run: { ...kept.run, stop: { kind: 'could-not', why: T.inDoubt } } })
    w.reopen()
    const { stop } = w.view()
    assert.deepEqual(stop, { kind: 'could-not', why: T.inDoubt, wait: 'unknown_write' })
  })
  it('only a row read on the site afterwards is in; one the site took is sent, and said to be no more than that', async () => {
    const w = world(FURNITURE, { end: n => (n % 2 ? { kind: 'done', business: 'matched' } : { kind: 'done', business: 'unconfirmed' }) })
    await w.toRest()
    await w.pressRest()
    const v = await w.until(x => x.phase === 'finished')
    const rows = listTableView(v.table, v.edits, v.states).rows
    assert.deepEqual(rows.map(r => listStateWords(r)).sort(), [...Array(3).fill('入りました'), ...Array(3).fill('送りました（入ったかは未確認）')])
    assert.equal(listCountsWords(rows), '入りました 3 件・送りました（入ったかは未確認） 3 件')
  })
})

describe('what the AI may ask', () => {
  it('a column the file has not, two for one place, or more rows than one press covers: no card', () => {
    const w = world(FURNITURE)
    const rows = (n: number) => ({ columns: FURNITURE.table.columns, rows: Array.from({ length: n }, (_, i) => [`机${i}`, 'x', '1', '']) })
    assert.equal(w.start({ columns: [{ column: '型番', label: 'a' }] }).words, T.noColumn('型番'))
    assert.equal(w.start({ columns: [{ column: '品名', label: 'a' }, { column: '取得額', label: 'a' }] }).words, T.badColumns)
    // More columns than the card's table shows side by side, though one task alone takes more values than that.
    const wide = Array.from({ length: 17 }, (_, i) => `列${i}`)
    const asked = wide.map(c => ({ column: c, label: c }))
    assert.equal(w.start({ table: { columns: wide, rows: [wide.map(() => 'x')] }, columns: asked }).words, T.badColumns)
    assert.equal(w.start({ table: rows(LIST_ROWS_MAX + 1) }).words, T.tooManyRows(LIST_ROWS_MAX + 1, LIST_ROWS_MAX))
    assert.equal(w.card(), '')
  })
  it('one list of a site at a time', async () => {
    const w = world(FURNITURE)
    w.start()
    await w.until(v => !!v.first?.places)
    assert.equal(w.start().words, T.otherList)
  })
  it('no value of the table is in what the AI hears', () => {
    const w = world(FURNITURE)
    const { words } = w.start()
    for (const v of FURNITURE.table.rows.flat()) assert.ok(!words.includes(v) || /^\d$/.test(v), v)
  })
  it('it waits for the member on the list of waiting cards, and not while it goes', async () => {
    const w = world(FURNITURE)
    w.start()
    await w.until(v => !!v.first?.places)
    assert.deepEqual(w.lists().waiting(COMPANY).map(c => [c.kind, c.cardId]), [['list', w.card()]])
    await w.first()
    await w.first()
    await w.until(v => v.phase === 'rest')
    assert.equal(w.lists().waiting(COMPANY).length, 1)
    await w.pressRest()
    await w.until(v => v.phase === 'finished')
    assert.deepEqual(w.lists().waiting(COMPANY), [])
  })
})

describe('a word from a card that had not heard', () => {
  it('［続ける］ pressed again while the list goes: the row that waits is still pressed for', async () => {
    const w = world(FURNITURE)
    w.start()
    await w.until(v => !!v.first?.places)
    await w.act({ do: 'pause' })
    await w.until(v => v.phase === 'stopped')
    await new Promise(r => setTimeout(r, 20))
    await w.act({ do: 'go-on' })
    await w.until(v => !!v.first?.places)
    void w.act({ do: 'go-on' })
    await new Promise(r => setTimeout(r, 20))
    await w.first()
    assert.equal(w.site.length, 1)
  })
  it('a row that went with a value put right keeps it: edits that leave it out are not taken', async () => {
    const w = world(FURNITURE)
    await w.toRest()
    const row = w.view().table.rows.findIndex((_, i) => w.view().states[i]?.state !== 'done')
    const edits = { cells: { [row]: { 0: '机 直し' } }, go: {} }
    await w.act({ do: 'edit', edits })
    await w.act({ do: 'press', edits })
    await w.until(v => v.phase === 'finished')
    await w.act({ do: 'edit', edits: { cells: {}, go: {} } })
    assert.equal(w.view().edits.cells[row][0], '机 直し')
  })
  it('the table named, then put in while the first card waits, and asked again: the new list has its one press, and nothing went twice', async () => {
    const w = world(FURNITURE, { run: frameOf(FURNITURE, { listed: true, show: { kind: '種類' }, money: ['amt'] }) })
    w.start({ given: { texts: ['机.csv を入れて'], why: 'not-put-in' } })
    await w.until(v => !!v.first?.places)
    assert.equal(w.view().person?.noCopy, 'not-put-in')
    // Not put in yet: the card that waits stays.
    assert.equal(w.start({ given: { texts: ['まだ？'], why: 'not-put-in' } }).words, T.otherList)
    const got = w.start({ given: { texts: ['これです'], ...rowsBesideCopy(FURNITURE.table, FURNITURE.table) } })
    assert.equal(got.notStarted, undefined, got.words)
    await w.until(v => !!v.first?.places && v.person?.copied === true)
    assert.equal(w.site.length, 0)
    await w.first()
    await w.until(v => Object.values(v.states).filter(s => s.state === 'done').length === 1 && !!v.first?.places)
    await w.first()
    await w.until(v => v.phase === 'rest')
    assert.deepEqual([w.site.length, w.view().person?.foreign], [2, []])
    // The one press takes the rest, each once.
    await w.act({ do: 'press', edits: { cells: {}, go: {} } })
    await w.until(v => v.phase === 'finished' || v.phase === 'each')
    assert.equal(new Set(w.site.map(x => JSON.stringify(x))).size, w.site.length)
  })
})

describe('rows that are at the site already', () => {
  const LINE = 'no line of the table'
  const seen = (there: Record<number, string>, more: Partial<AlreadyThere> = {}): LookedThere => looked({ there, pages: 2, all: true, upTo: '40件中40件まで', ...more })
  /** A look that answers when told to. */
  const held = () => {
    const asked: Array<Parameters<BrowserListsDeps['look']>[0] & { answer(a: LookedThere | null): void }> = []
    return { asked, look: (i: Parameters<BrowserListsDeps['look']>[0]) => new Promise<LookedThere | null>((answer) => { asked.push({ ...i, answer }); i.signal.addEventListener('abort', () => answer(null)) }) }
  }

  for (const [name, subject] of [['a register of furniture', FURNITURE], ['bookings of a room', LECTURES]] as const) {
    it(`${name}: they stay out of the first rows and of the press, on the card with the site's own line, and only a row the member chose goes, on a card of its own`, async () => {
      const w = world(subject, { look: async () => seen({ 0: LINE, 3: LINE }) })
      w.start()
      const row = async () => (await w.until(v => !!v.first?.places)).first!.row
      const own = [await row()]
      await w.first()
      own.push(await row())
      await w.first()
      assert.ok(!own.includes(0) && !own.includes(3), `${own}`)
      const rest = await w.until(v => v.phase === 'rest' || v.phase === 'finished')
      const last = subject.table.rows.length
      if (rest.phase === 'rest') await w.pressRest()
      let v = await w.until(x => x.phase === 'finished')
      assert.equal(w.site.length, last - 2)
      assert.deepEqual([states(v)[0], states(v)[3], v.states[0].there, v.look?.state], ['todo', 'todo', { line: LINE }, 'seen'])
      // Gone on with, and pressed for in general, they still stay.
      await w.act({ do: 'go-on' })
      v = await w.until(x => x.phase === 'rest')
      await w.pressRest()
      assert.deepEqual([w.view().phase, w.site.length], ['rest', last - 2])
      await w.act({ do: 'edit', edits: { cells: { ...v.edits.cells, 0: { 1: 'x' } }, go: { ...v.edits.go, 0: false, 3: true } } })
      const { look } = w.view()
      assert.deepEqual(look?.state === 'seen' && Object.keys(look.changed), ['0'])
      await w.pressRest()
      v = await w.until(x => !!x.first?.places)
      assert.deepEqual([v.first?.row, w.site.length], [3, last - 2])
      await w.first()
      v = await w.until(x => x.phase === 'finished')
      assert.deepEqual([w.site.length, states(v)[0], states(v)[3]], [last - 1, 'todo', 'done'])
    })
  }

  it('all of them there: nothing is filled in or sent, and the list is through', async () => {
    const w = world(FURNITURE, { look: async i => seen(Object.fromEntries(i.table.rows.map((_, r) => [r, LINE]))) })
    w.start()
    const v = await w.until(x => x.phase === 'finished')
    assert.deepEqual([w.runs(), w.site.length, Object.keys(v.states).length], [0, 0, FURNITURE.table.rows.length])
  })

  it('the card is there at once and no row is filled in before the look is over; values may be put right meanwhile, no row chosen', async () => {
    const h = held()
    const w = world(FURNITURE, { look: h.look })
    w.start()
    let v = w.view()
    assert.deepEqual([v.look, v.phase, v.busy, w.runs()], [{ state: 'looking' }, 'first', false, 0])
    const was = FURNITURE.table.rows[1][1]
    await w.act({ do: 'edit', edits: { cells: {}, go: { 0: true } } })
    assert.deepEqual([w.view().edits.go, w.view().message !== undefined], [{}, true])
    await w.act({ do: 'edit', edits: { cells: { 1: { 1: `${was} 2` }, 2: { 1: `${was} 3` } }, go: {} } })
    assert.equal(w.view().edits.cells[1][1], `${was} 2`)
    h.asked[0].answer(seen({ 0: LINE, 1: LINE }))
    v = await w.until(x => !!x.first?.places)
    // What was looked for is the value from before: the row is the member's to look at on its own card.
    assert.deepEqual([v.states[0].there, v.states[1].there], [{ line: LINE }, { line: LINE, fixed: true }])
    // A row not found by its values from before may well be there by the new ones: which rows those are is kept for the card.
    assert.deepEqual(v.look?.state === 'seen' && Object.keys(v.look.changed), ['1', '2'])
    await w.act({ do: 'pause' })
  })

  it('could not see: said, and the list goes on as ever; stopped before anything went in, it is looked at again', async () => {
    const h = held()
    const w = world(FURNITURE, { look: h.look })
    w.start()
    h.asked[0].answer(null)
    let v = await w.until(x => !!x.first?.places)
    assert.deepEqual(v.look, { state: 'not-seen' })
    await w.act({ do: 'pause' })
    await w.until(x => x.phase === 'stopped')
    void w.act({ do: 'go-on' })
    await w.until(() => h.asked.length === 2)
    h.asked[1].answer(seen({}))
    v = await w.until(x => !!x.first?.places)
    assert.equal(v.look?.state, 'seen')
    await w.act({ do: 'pause' })
  })

  it('stopped while it looks: the look ends, nothing goes; going on looks from the start', async () => {
    const h = held()
    const w = world(FURNITURE, { look: h.look })
    w.start()
    await w.act({ do: 'pause' })
    assert.deepEqual([h.asked[0].signal.aborted, w.view().phase, w.view().look, w.runs()], [true, 'stopped', { state: 'looking' }, 0])
    void w.act({ do: 'go-on' })
    await w.until(() => h.asked.length === 2)
    h.asked[1].answer(seen({ 0: LINE }))
    const v = await w.until(x => !!x.first?.places)
    assert.notEqual(v.first!.row, 0)
    await w.act({ do: 'pause' })
  })

  describe('pressed on another day', () => {
    const DAY = 24 * 60 * 60 * 1000
    /** At the table before the one press, a day after the site was looked at; what the next look says is told with `answer`. */
    const nextDay = async () => {
      let day = 0
      const h = held()
      const w = world(FURNITURE, { look: h.look, now: () => Date.now() + day * DAY })
      w.start()
      h.asked[0].answer(seen({}))
      await w.first()
      await w.first()
      await w.until(v => v.phase === 'rest')
      day = 1
      return { w, h, sent: w.site.length, left: FURNITURE.table.rows.length - w.site.length }
    }
    it('the site is looked at first: nothing new there, and the same press sends', async () => {
      const { w, h, sent, left } = await nextDay()
      const pressed = w.pressRest()
      await new Promise(r => setTimeout(r, 5))
      assert.deepEqual([w.view().look, w.site.length], [{ state: 'looking' }, sent])
      // Those this list sent itself are there because of it.
      const mine = states(w.view()).flatMap((s, row) => (s === 'done' ? [[row, LINE]] : []))
      assert.equal(mine.length, sent)
      h.asked[1].answer(seen(Object.fromEntries(mine)))
      await pressed
      const v = await w.until(x => x.phase === 'finished')
      assert.deepEqual([w.site.length, states(v).filter(s => s === 'done').length], [sent + left, sent + left])
    })
    for (const answer of ['there', null] as const) {
      it(`${answer ? 'a row there now' : 'no look at all'}: nothing goes, it is said, and the next press goes on`, async () => {
        const { w, h, sent, left } = await nextDay()
        const row = states(w.view()).lastIndexOf('todo')
        const pressed = w.pressRest()
        await new Promise(r => setTimeout(r, 5))
        h.asked[1].answer(answer && seen({ [row]: LINE }))
        await pressed
        assert.deepEqual([w.view().phase, w.site.length, w.view().message, w.view().look?.state], ['rest', sent, ALREADY_THERE_WORDS.lookedAnew, answer ? 'seen' : 'not-seen'])
        await w.pressRest()
        await w.until(x => x.phase === 'finished')
        assert.deepEqual([w.site.length, h.asked.filter(a => !a.after).length], [sent + left - (answer ? 1 : 0), 2])
        // What was seen the day before says nothing of what was there before today's rows: with no look today, none after them.
        assert.equal(h.asked.some(a => a.after), answer !== null)
      })
    }
    it('［ここで止める］ ends that look too, and nothing goes', async () => {
      const { w, h, sent } = await nextDay()
      const pressed = w.pressRest()
      await new Promise(r => setTimeout(r, 5))
      await w.act({ do: 'pause' })
      await pressed
      assert.deepEqual([h.asked[1].signal.aborted, w.view().phase, w.site.length], [true, 'stopped', sent])
    })
  })

  it('no line of the site, nor how far it was seen, is in what the AI hears: not when it asks, nor asking again once it was seen', async () => {
    const w = world(FURNITURE, { look: async () => seen({ 0: LINE }) })
    const said = [w.start()]
    const v = await w.until(x => !!x.first?.places)
    assert.equal(v.states[0].there?.line, LINE)
    // One row in and the app opened again: the same list is said to go on already.
    await w.first()
    await w.until(x => !!x.first?.places)
    w.lists().clear()
    w.reopen()
    said.push(w.lists().start({ companyId: COMPANY, conversationId: 'c-1', companyRoot: null, site: FURNITURE.site, skill: 'sample', task: '見本を登録する', said: [], table: FURNITURE.table, columns: FURNITURE.columns, still: () => true, onCard: () => {} }))
    assert.deepEqual(said.map(s => [s.words.length > 0, /no line of the table|40件/.test(JSON.stringify(s))]), [[true, false], [true, false]])
    assert.equal(said[1].words, T.unfinished)
  })
})

describe('looked for on the site once the rows went', () => {
  /** The site's list, as a look copies it: what it has now, each row's line pointed at. */
  const list = (cells: ReadonlyArray<readonly string[]>, table: { rows: ReadonlyArray<readonly string[]> }, more: Partial<AlreadyThere> = {}): LookedThere => {
    const s = seenPages()
    s.add(['一覧', ...cells.map(c => c.join('\t'))].join('\n'), false, true)
    const all = s.all()
    const at = Object.fromEntries(table.rows.flatMap((r, i) => { const n = all.lines.findIndex(l => l.startsWith(`${r[0]} | `)); return n < 0 ? [] : [[i, n]] }))
    return { seen: { there: Object.fromEntries(Object.entries(at).map(([i, n]) => [i, all.lines[n]])), pages: 1, all: true, upTo: '', ...more }, copy: { ...all, at } }
  }
  const UNSEEN = { kind: 'done', business: 'unconfirmed' } as const
  type Ask = Parameters<BrowserListsDeps['look']>[0]
  /** A site that shows its data on pages only: a look before, one after, and what the second is asked. */
  function shown(subject: Subject, after: (ask: Ask, w: ReturnType<typeof world>) => LookedThere | null | Promise<LookedThere | null>, over: Over = {}) {
    const asks: Ask[] = []
    const w: ReturnType<typeof world> = world(subject, { end: () => UNSEEN, ...over, look: async (ask) => { if (!ask.after) return list([], ask.table); asks.push(ask); return after(ask, w) } })
    return { w, asks }
  }
  /** What the site has: the values that reached it, by the subject's columns. */
  const held = (w: ReturnType<typeof world>, subject: Subject) => w.site.map(s => subject.columns.map(c => s[Object.entries(subject.bind).find(([, l]) => l === c.label)![0]]))
  /** Its table as the list has it, in the order of its columns. */
  const is = (v: BrowserListView) => listTableView(v.table, v.edits, v.states).rows.map(r => r.is)
  /** Another world in the same test: nothing of this one is left. */
  const gone = async (w: ReturnType<typeof world>) => { w.lists().clear(); await new Promise(r => setTimeout(r, 20)); fs.rmSync(dir, { recursive: true, force: true }) }
  const through = async (w: ReturnType<typeof world>) => { await w.toRest(); await w.pressRest(); return w.until(v => (v.phase === 'finished' || v.phase === 'stopped') && !v.checking) }

  for (const [name, subject] of [['a register of furniture', FURNITURE], ['bookings of a room', LECTURES]] as const) {
    /** The site's columns in the order the list keeps them (the file's). */
    const ordered: Subject = { ...subject, columns: [...subject.columns].sort((a, b) => subject.table.columns.indexOf(a.column) - subject.table.columns.indexOf(b.column)) }
    it(`${name}: looked at once after the last row, every row seen there is in, and the card names what was seen`, async () => {
      const { w, asks } = shown(subject, (ask, at) => list(held(at, ordered), ask.table))
      const v = await through(w)
      assert.deepEqual([asks.length, is(v)], [1, subject.table.rows.map(() => 'done')])
      assert.deepEqual(Object.values(v.states).map(s => s.page?.saw), subject.table.rows.map(() => ordered.columns.map(c => c.column)))
      assert.equal(w.site.length, subject.table.rows.length)
      // Kept so, and nothing of the site's page with it.
      assert.deepEqual(Object.values(w.onDisk()!.run.states).map(s => s.page?.saw.length), subject.table.rows.map(() => 3))
      assert.equal(JSON.stringify(w.onDisk()).includes('一覧'), false)
    })
    it(`${name}: under the site's own heading for a column one row shows another value: that one is not said to be in`, async () => {
      const own = ordered.columns.map(c => c.label)
      const { w } = shown(subject, (ask, at) => list([own, ...held(at, ordered).map((c, i) => (i === 1 ? [c[0], c[1], 'ほかの値'] : c))], ask.table))
      const v = await through(w)
      assert.deepEqual([is(v).filter(x => x === 'unknown').length, is(v).filter(x => x === 'done').length], [1, subject.table.rows.length - 1])
      // One row alone, where no other row shows what the list has: only the heading says that it is another.
      await gone(w)
      const one = shown(subject, (ask, at) => list([own, ...held(at, ordered).map(c => [c[0], c[1], 'ほかの値'])], ask.table))
      assert.ok(is(await through(one.w)).every(x => x === 'unknown'))
    })
    it(`${name}: a row that is not on it, or shows another value, stays "sent, not known to be in"`, async () => {
      const { w } = shown(subject, (ask, at) => list(held(at, ordered).flatMap((c, i) => (i === 0 ? [] : i === 1 ? [[c[0], c[1], '別の値']] : [c])), ask.table))
      const v = await through(w)
      assert.equal(is(v).filter(x => x === 'unknown').length, 2)
      assert.equal(is(v).filter(x => x === 'done').length, subject.table.rows.length - 2)
    })
  }

  it('a field one chooses from is looked for by the words the person read, never by the value sent for them', async () => {
    const words: Record<string, string> = { 1: '事務室', 2: '会議室' }
    const chosen: Subject = { ...FURNITURE, table: { ...FURNITURE.table, rows: FURNITURE.table.rows.map((r, i) => [r[0], String((i % 2) + 1), r[2], r[3]]) } }
    const own = chosen.columns.map(c => c.label)
    const over: Over = { choices: () => new Map([['plc', [['事務室', '1'], ['会議室', '2']]]]) }
    const asWords = (rows: string[][]) => rows.map(r => [r[0], words[r[1]], r[2]])

    const machine = shown(chosen, (ask, at) => list([own, ...held(at, chosen)], ask.table), over)
    assert.ok(is(await through(machine.w)).every(x => x === 'unknown'))
    await gone(machine.w)

    const written = shown(chosen, (ask, at) => list([own, ...asWords(held(at, chosen))], ask.table), over)
    assert.ok(is(await through(written.w)).every(x => x === 'done'))
  })

  it('the like of one row was there before: that row alone is kept as such, for its words on the card', async () => {
    let was: readonly string[] = []
    const { w } = shown(FURNITURE, (ask, at) => { was = held(at, FURNITURE)[1]; return list(held(at, FURNITURE), ask.table) })
    const alike = await through(w)
    assert.ok(Object.values(alike.states).every(x => !x.alike))
    await gone(w)
    const again: ReturnType<typeof world> = world(FURNITURE, { end: () => UNSEEN, look: async ask => (ask.after ? list(held(again, FURNITURE), ask.table) : list([was], { rows: [] })) })
    const v = await through(again)
    assert.deepEqual(listTableView(v.table, v.edits, v.states).rows.map(r => [r.is, r.alike]), FURNITURE.table.rows.map((_, i) => (i === 1 ? ['unknown', true] : ['done', false])))
  })

  it('what was read back as another value stays so, whatever the page shows; the row in doubt too', async () => {
    const { w, asks } = shown(FURNITURE, (ask, at) => list(held(at, FURNITURE), ask.table), { end: n => (n === 3 ? { kind: 'done', business: 'differs' } : UNSEEN) })
    const v = await through(w)
    assert.deepEqual([v.phase, asks.length, is(v).filter(x => x === 'done').length, is(v).filter(x => x === 'person').length], ['stopped', 1, 2, 1])
    assert.equal(Object.values(v.states).filter(s => s.page).length, 2)
    await gone(w)
    const lost = shown(FURNITURE, (ask, at) => list(held(at, FURNITURE), ask.table), { site: n => (n === 3 ? null : 200) })
    const x = await through(lost.w)
    assert.deepEqual([x.stop?.kind, is(x).filter(i => i === 'done').length, is(x).filter(i => i === 'unknown').length], ['unknown', 2, 1])
  })

  it('not looked at where the site was not seen to its end before, nor after the member\'s own stop', async () => {
    const asks: Ask[] = []
    const w = world(FURNITURE, { end: () => UNSEEN, look: async (ask) => { if (ask.after) asks.push(ask); return list([], ask.table, { all: false }) } })
    await through(w)
    await gone(w)
    const { w: mine, asks: more } = shown(FURNITURE, ask => list([], ask.table))
    mine.start()
    await mine.first()
    await mine.until(v => !!v.first?.places)
    await mine.act({ do: 'pause' })
    await mine.until(v => v.phase === 'stopped')
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual([asks.length, more.length], [0, 0])
  })

  it('a row that went before the look it is compared with is not said to be in by it', async () => {
    let day = 0
    const { w, asks } = shown(FURNITURE, (ask, at) => list(held(at, FURNITURE), ask.table), { now: () => Date.now() + day * 24 * 60 * 60 * 1000 })
    await w.toRest()
    const early = w.site.length
    day = 1
    await w.pressRest()
    const v = await w.until(x => (x.phase === 'finished' || x.phase === 'stopped') && !x.checking)
    // The site was slow to show the first ones: missing in today's look, they may have been there all along.
    assert.deepEqual([asks.length, is(v).filter(i => i === 'unknown').length, is(v).filter(i => i === 'done').length], [1, early, FURNITURE.table.rows.length - early])
  })

  it('looked for once: not seen, nothing is looked for again until more rows went', async () => {
    const { w, asks } = shown(FURNITURE, () => null, { site: n => (n === 3 ? 422 : 200), unchanged: true })
    await through(w)
    assert.equal(asks.length, 1)
    await w.act({ do: 'go-on' })
    await w.until(v => !v.checking)
    await new Promise(r => setTimeout(r, 20))
    assert.equal(asks.length, 1)
  })

  it('under the account the list began with, where the Skill has a marker: another one, and nothing is said', async () => {
    for (const mark of ['mark-a', 'mark-b']) {
      const { w, asks } = shown(FURNITURE, (ask, at) => (ask.account!.same(mark) ? list(held(at, FURNITURE), ask.table) : null), { account: () => 'mark-a', run: { accountMarker: 'acct-id' } })
      const v = await through(w)
      assert.deepEqual([asks[0].account?.marker, is(v).every(i => i === (mark === 'mark-a' ? 'done' : 'unknown'))], ['acct-id', true])
      await gone(w)
    }
  })

  it('it never holds the member up: anything they ask for ends it, and their rows go', async () => {
    let ended = 0
    const never = (ask: Ask) => new Promise<null>((answer) => { ask.signal.addEventListener('abort', () => { ended++; answer(null) }) })
    // One that comes with an answer all the same is not listened to: it is of a list that has moved on.
    const { w } = shown(FURNITURE, (ask, at) => new Promise((answer) => { ask.signal.addEventListener('abort', () => { ended++; answer(list(held(at, FURNITURE), ask.table)) }) }), { site: n => (n === 3 ? 422 : 200), unchanged: true })
    await w.toRest()
    await w.pressRest()
    await w.until(v => v.checking === true)
    assert.equal(w.view().phase, 'finished')
    await w.act({ do: 'go-on' })
    assert.equal(ended, 1)
    assert.notEqual(w.view().phase, 'finished')
    await new Promise(r => setTimeout(r, 20))
    assert.equal(Object.values(w.view().states).some(s => s.page), false)
    // Another list at the same site is begun too.
    const other = shown(LECTURES, never)
    await other.w.toRest()
    await other.w.pressRest()
    await other.w.until(v => v.checking === true)
    assert.equal(other.w.start({ table: { ...LECTURES.table, rows: [['11:00', '2027-03-01', '見本 四郎']] } }).words, T.started(1))
    await other.w.until(v => !!v.first?.places)
    assert.equal(ended, 2)
  })

  it('the app opened again: what the site showed before is gone, so nothing is said from the page', async () => {
    const { w, asks } = shown(FURNITURE, ask => list([], ask.table))
    w.start()
    await w.first()
    await w.until(v => !!v.first?.places)
    w.lists().clear()
    await new Promise(r => setTimeout(r, 20))
    w.reopen()
    await w.act({ do: 'go-on' })
    await w.first()
    await w.until(v => v.phase === 'rest')
    await w.pressRest()
    await w.until(v => v.phase === 'finished' && !v.checking)
    assert.equal(asks.length, 0)
  })
})
