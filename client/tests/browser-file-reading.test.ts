/**
 * A reading run that presses a site's export button (features/browser/file-reading.ts, wired by browse.ts): the app counts
 * the file; the operator and the consultation AI never see a word of it; what cannot be said for certain is not said.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { wireBrowserBrowse } from '../electron/features/browser/browse'
import { createBrowserContext } from '../electron/features/browser/context'
import { createCarriedValues } from '../electron/features/browser/carried-values'
import { readBrowserInspectionView } from '../shared/browser-inspection'
import { createFileReading } from '../electron/features/browser/file-reading'
import { createRunAttachments } from '../electron/features/browser/attach-files'
import { ROW_PICTURE_LIMITS } from '../shared/browser-row-picture'
import { createKeptFiles } from '../electron/features/browser/keep-received'
import { createReceiveStore, type EnclosedOnly } from '../electron/features/browser/receive-file'
import { BROWSER_RUN_BUDGETS } from '../../shared/core/browser-run-budget'
import { readBrowserPageSnapshot, type BrowserBrowseSurface } from '../shared/browser-browse'
import type { ArrivingFile, BrowserFileDoor } from '../shared/browser-receive'

const HOST = 'op.test', SITE = `https://${HOST}`, SECRET = '青木ひみつ'
const CSV = `申込日,氏名,金額\n2026/12/1,${SECRET},"1,000"\n2026/12/2,井上,500\n合計,,"1,500"\n`
const enclosed: EnclosedOnly = { mayHold: () => true, beforeUnenclosed: () => {} }
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

class Item extends EventEmitter implements ArrivingFile {
  file = ''
  constructor(readonly url: string) { super() }
  getURLChain() { return [this.url] }
  getInitiatorOrigin() { return SITE }
  getFilename() { return `${SECRET}.csv` }
  getReceivedBytes() { return fs.statSync(this.file).size }
  getTotalBytes() { return 0 }
  setSavePath(file: string) { this.file = file }
  cancel() { this.emit('done', {}, 'cancelled') }
}
type Press = (door: BrowserFileDoor, n: number) => void
/** The site's answer to the press is that file. */
const hands = (body: string | Buffer, afterMs = 0): Press => (door, n) => {
  const bring = () => {
    const item = new Item(`blob:${SITE}/${n}`)
    if (!door.take(item, { window: 1, origin: SITE, onSite: u => u.startsWith(`${SITE}/`) })) return
    fs.writeFileSync(item.file, body)
    item.emit('done', {}, 'completed')
  }
  if (afterMs === 0) { bring(); return }
  door.read({ id: n, window: 1, url: `${SITE}/make`, type: 'xhr' })
  setTimeout(() => { door.answered(n); setTimeout(bring, 200) }, afterMs)
}
const pointing = (more: object = {}) => JSON.stringify({ fits: true, items: ['count', 'sum'], headings: 1, column: 3, asked: [{ line: 4, row: false }], key: null, condition: { kind: 'none' }, ...more })
const click = '{"do":"click","ref":1}', done = '{"do":"done","result":"見ました","unread":[1,2]}'

async function run(more: { press: Press; stopped?: boolean; answers?: string[]; table?: string; again?: string; items?: string[]; rows?: string; receive?: boolean; enclosed?: boolean; keeps?: ReturnType<typeof createKeptFiles>; rowText?: string; onTable?: (signal: AbortSignal) => Promise<void>; part?: boolean; look?: boolean; doors?: unknown[]; /** What the server says of the run's steps and time. */ allowed?: { steps: number; operateMs: number } }) {
  const root = path.join(makeTempDir('acb-file-reading-'), 'received')
  const store = createReceiveStore({ root, enclosed: { ...enclosed, mayHold: () => more.enclosed !== false }, mine: true, free: () => 10 ** 12 })
  const answers = more.answers ?? [click, done]
  let door: BrowserFileDoor | undefined, presses = 0, steps = 0
  const materials: unknown[] = [], tables: unknown[] = [], rows: unknown[] = [], cut = new AbortController()
  const surface = {
    async enter(_s: unknown, _w: unknown, files?: BrowserFileDoor) { more.doors?.push(files); door = files; return true },
    async leave() { door?.end() }, finished() {}, pageClean: () => true, closed: () => false,
    async snapshot() { return readBrowserPageSnapshot(JSON.stringify({ address: `${SITE}/`, title: '申込み', text: '申込みの一覧', truncated: false, elements: [{ ref: 1, role: 'button', name: '書き出す', logLabel: '書き出す' }] }), HOST)! },
    async act(action: { do: string }) { if (action.do === 'click') { presses++; door?.over(); door?.press(1, 'mouse'); if (door) more.press(door, presses) } return { outcome: 'ok', ...(more.stopped && action.do === 'click' ? { appStopped: ['move-to-other-site-stopped'] } : {}) } },
    async rowPicture() { return more.rowText === undefined ? null : { jpeg: new Uint8Array([0xff, 0xd8, 1]), text: more.rowText } },
    async words() { return { lines: [{ row: true, places: ['件数', '99'] }, { row: true, places: ['合計', '99'] }], truncated: false, frames: false } },
  } as unknown as BrowserBrowseSurface
  const finished: unknown[] = [], logged: unknown[] = []
  const log = (...what: unknown[]) => { logged.push(what) }
  const carried = createCarriedValues({ first: 1 })
  const wiring = wireBrowserBrowse({
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => false,
    window: () => surface, registered: () => true, cliPath: () => '/bin/claude', parentEnv: () => ({}), carried, log: { info: log, warn: log },
    ...(more.receive === false ? {} : { receive: () => store }),
    ...(more.keeps ? { kept: () => more.keeps! } : {}),
    ...(more.part ? { part: async () => ({ part: { site: HOST, task: '申込みの一覧', steps: null, gives: [{ label: '件数', own: {} as never, asked: { field: 'f', value: 'v' }, shown: (v: string) => v }], reader: () => ({ item: () => ({}) as never, read: () => null }) } }) } : {}),
    api: {
      runStart: async () => ({ kind: 'ok', value: { runId: `bo_${'a'.repeat(32)}`, leaseMs: 120_000, ...more.allowed } }), runContinue: async () => ({ kind: 'ok', value: {} }),
      runFinish: async (_c: string, _r: string, body: unknown) => { finished.push(body); return { kind: 'ok', value: {} } },
    } as never,
    operator: () => ({
      model: 'm', resolve: async () => ({ ok: true, cli: { path: '/bin/claude', pathDirs: [] } }),
      async step(job) {
        if (job.prompt === 'table') { tables.push(job.material); await more.onTable?.(job.signal); return { ok: true, text: (tables.length > 1 ? more.again : undefined) ?? more.table ?? pointing() } }
        if (job.prompt === 'rows') { rows.push(job.material); return more.rows === undefined ? { ok: false, code: 'failed' } : { ok: true, text: more.rows } }
        if (job.prompt === 'point') return { ok: true, text: '{"answers":[{"item":1,"line":1,"words":"99","altered":false},{"item":2,"line":2,"words":"99","altered":false}]}' }
        materials.push(job.material)
        return { ok: true, text: answers[steps++] ?? done }
      },
    }) as never,
  })
  const got = wiring.browse({ companyId: 'company-1', conversationId: 'talk', site: HOST, task: '申込みの一覧', items: more.items ?? ['件数', '合計'], signal: cut.signal, ...(more.part ? { part: { skill: 's', record: 'r' } } : {}), ...(more.look ? { look: { path: '/', page() {}, async then() {} } } : {}) })
  const readFrom = () => carried.find({ userId: 'u-1', companyId: 'company-1', conversationId: 'talk' }, 1)?.from
  return { got, cut, readFrom, materials, tables, rows, finished, logged, presses: () => presses, left: () => fs.readdirSync(root, { recursive: true }).map(String).filter(f => f !== 'first'), card: (id: string) => wiring.card('u-1', 'company-1', id) }
}
const words = async (r: Awaited<ReturnType<typeof run>>) => (await r.got).words

test('the app counts the file the press brought; nobody but the AI that points sees a word of it, and it is gone', async () => {
  const r = await run({ press: hands(CSV) })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.match(answer.words, /件数[^\n]*2/); assert.match(answer.words, /合計[^\n]*1500/)
  assert.doesNotMatch(answer.words, /読めなかったもの|ファイル全体|99/)
  const card = JSON.stringify(r.card(answer.runId))
  assert.match(card, /3列目、2〜3行目をアプリが合計、除いた行は1行/)
  assert.match(JSON.stringify(r.materials[1]), /"file":"file-read-and-counted-by-the-app"/)
  assert.match(JSON.stringify(r.tables), new RegExp(SECRET))
  for (const [where, said] of [['chat', answer.words], ['card', card], ['operator', r.materials], ['server', r.finished]] as const) assert.doesNotMatch(JSON.stringify(said), new RegExp(SECRET), where)
  assert.deepEqual(r.left(), [])
  assert.equal(r.materials.length, 2, 'told with the press, no step more')
})

test('a whole file asked for a part of is said to be the whole, in the heading too', async () => {
  const said = await words(await run({ press: hands(CSV), table: pointing({ condition: { kind: 'date', column: 1, from: '2026-12-02', to: '2026-12-31' } }) }))
  assert.match(said, /件数（ファイル全体）/); assert.match(said, /頼まれた期間だけには絞れていません/)
  assert.match(await words(await run({ press: hands(CSV), table: pointing({ condition: { kind: 'other' } }) })), /確かめられていません/)
})

const taken = JSON.stringify({ items: ['count', 'sum'], unit: '円', readings: [{ column: 3, skip: [1, 3, 4], countOnly: [], minus: [], times: [], triangles: null, brackets: null, how: 'キャンセルの行は外しました。' }] })

test('what the count could not tell, an AI without tools reads by row and the app adds: how is on the card alone', async () => {
  const r = await run({ press: hands(CSV), table: pointing({ condition: { kind: 'other' } }), rows: taken })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.match(answer.words, /どの行を数え、どの行を引くかを係の AI が決め/); assert.doesNotMatch(answer.words, /ファイル全体|キャンセル/)
  const view = r.card(answer.runId) as { counted?: { how: string[]; values: Array<{ label: string; text: string }> } }
  assert.deepEqual(view.counted?.how, ['キャンセルの行は外しました。', '見出しなども入れた4行のうち、1行を数えました'])
  assert.deepEqual(readBrowserInspectionView(structuredClone(view))?.counted, view.counted, 'the screen is handed it whole')
  assert.equal(readBrowserInspectionView({ ...structuredClone(view), counted: { ...view.counted, how: undefined } })?.counted, undefined, 'never a number without its how')
  assert.deepEqual(view.counted?.values.map(v => v.label), ['件数', '合計'])
  assert.match(JSON.stringify(r.materials[1]), /"file":"file-read-by-an-ai-and-added-up-by-the-app"/)
  assert.doesNotMatch(JSON.stringify([r.materials, r.finished]), /キャンセル/)
  assert.equal(r.rows.length, 1)
})

test('counted for certain, or another table, or rows that do not line up: no AI reads the rows', async () => {
  const torn = await run({ press: hands(CSV.replace('500\n', '500,9\n')), table: pointing({ asked: [{ line: 3, row: true }, { line: 4, row: false }] }), rows: taken })
  assert.doesNotMatch(await words(torn), /1500|1000/); assert.equal(torn.rows.length, 0)
  for (const table of [pointing(), pointing({ fits: false })]) { const r = await run({ press: hands(CSV), table, rows: taken }); await r.got; assert.equal(r.rows.length, 0) }
})

test('a file that gave no number for certain: none, and never the screen\'s in its place', async () => {
  for (const [table, why] of [[pointing({ fits: false }), /頼まれた物の表ではなさそう/], [pointing({ column: 2 }), /読めなかったもの：「件数」、「合計」/], [pointing({ items: ['count', null], column: null }), /読めなかったもの：「合計」/], ['?', /確かに言い切れなかった/]] as const) {
    const said = await words(await run({ press: hands(CSV), table }))
    assert.match(said, why); assert.doesNotMatch(said, /99|1500/)
  }
})

test('one that could not be received says why; the page may still answer', async () => {
  const r = await run({ press: hands(Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('xl/workbook.xml')])), answers: [click, '{"do":"done","result":"見ました","unread":[]}'] })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.match(answer.words, /Excel のファイルでした/); assert.match(answer.words, /99/)
  assert.match(JSON.stringify(r.card(answer.runId)), /サイトのファイルは受け取れませんでした/)
})

test('the run says it is done while the page still makes the file: it is waited for, and the operator is asked again', async () => {
  const r = await run({ press: hands(CSV, 300), answers: [click, done, done] })
  assert.match(await words(r), /1500/)
  assert.equal(r.materials.length, 3)
})

test('the same button again while the file is being made is not pressed: the file would be refused as one of two', async () => {
  const r = await run({ press: hands(CSV, 300), answers: [click, click, done] })
  assert.match(await words(r), /1500/)
  assert.equal(r.presses(), 1)
})

test('of two files one after the other, the later one\'s numbers', async () => {
  const later = CSV.replace('500\n', '700\n').replace('"1,500"', '"1,700"')
  const r = await run({ press: (door, n) => hands(n === 1 ? CSV : later)(door, n), answers: [click, click, done] })
  const said = await words(r)
  assert.match(said, /1700/); assert.doesNotMatch(said, /1500/)
  assert.match(said, /最後に受け取ったファイルだけの数です/)
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.equal((r.card(answer.runId) as { counted: { how: string[] } }).counted.how[0], '最後に受け取ったファイルだけの数です')
  assert.doesNotMatch(await words(await run({ press: hands(CSV) })), /最後に受け取った/)
})

test('a later one that could not be read to its end: not the earlier one\'s numbers', async () => {
  let asked = 0
  const said = await words(await run({ press: hands(CSV), answers: [click, click, done], onTable: async () => { if (++asked === 2) throw new Error('gone') } }))
  assert.match(said, /受け取れませんでした/); assert.doesNotMatch(said, /1500/)
})

test('stopped while the AI reads the file: the run ends and nothing of it stays', async () => {
  const r = await run({ press: hands(CSV), onTable: signal => new Promise(resolve => signal.addEventListener('abort', () => resolve(), { once: true })) })
  for (let i = 0; i < 200 && r.tables.length === 0; i++) await wait(5)
  r.cut.abort()
  assert.equal((await r.got).kind, 'refused')
  assert.deepEqual(r.left(), [])
})

test('a site too slow for the press: said once, then the button may be pressed (a page that always asks something is no such site)', async () => {
  let at = 0
  const root = path.join(makeTempDir('acb-file-reading-'), 'received')
  const reading = createFileReading({
    store: createReceiveStore({ root, enclosed, mine: true, free: () => 10 ** 12 }), companyId: 'company-1', target: '', items: [], today: '2026-12-27', ask: async () => null, renew: async () => true,
    signal: new AbortController().signal, current: () => true, timeLeft: () => 300_000, now: () => at,
  })
  const press = async (name: string) => { const said = await reading.before({ press: name }); if (!said) { reading.door.over(); reading.door.press(1, 'mouse'); reading.door.read({ id: at, window: 1, url: SITE, type: 'xhr' }) } return said }
  assert.equal(await press('A'), null)
  at = 16_000
  assert.match(await press('A') ?? '', /do-not-press-it-again/)
  assert.match(reading.result()?.last ?? '', /do-not-press-it-again/)
  assert.equal(await press('A'), null)
  assert.equal(reading.result(), null)
  at = 40_000
  assert.equal(await press('B'), null)
})

test('nowhere to receive one: the window is given no door', async () => {
  const r = await run({ press: () => assert.fail('a door'), receive: false })
  await r.got
  assert.doesNotMatch(JSON.stringify(r.materials), /CSV/)
})

test('how an amount is written in the file stands on the person\'s card alone: not with the consultation AI, the operator, the server or the log', async () => {
  const csv = CSV.replace(',500\n', ',"取消 (500)"\n').replace(/合計.*\n/, '')
  const plain = pointing({ asked: [] })
  const r = await run({ press: hands(csv), table: plain, again: pointing({ asked: [], forms: [{ form: 1, do: 'subtract' }] }) })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.match(answer.words, /合計[^\n]*500/)
  assert.match(JSON.stringify(r.tables[1]), /取消/)
  const view = r.card(answer.runId) as { counted: { how: string[] } }
  assert.deepEqual(view.counted.how, ['「取消 (N)」と書いた1件は、合計から引きました（N は数。AI の判断です）'])
  for (const [where, said] of [['chat', answer.words], ['operator', r.materials], ['server', r.finished], ['log', r.logged]] as const) assert.doesNotMatch(JSON.stringify(said), new RegExp(`取消|${SECRET}`), where)
})

test('only the file asked for: the app asks how many rows by itself', async () => {
  const r = await run({ press: hands(CSV), items: [], table: pointing({ items: ['count'], column: null }), answers: [click, '{"do":"done","result":"見ました","unread":[]}'] })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.match(answer.words, /件数[^\n]*2/)
  assert.deepEqual((r.card(answer.runId) as { counted: { values: unknown[] } }).counted.values, [{ label: '件数', text: '2' }])
})

test('where a file may not lie on this computer, the reason is told and no number is', async () => {
  const said = await words(await run({ press: hands(CSV), enclosed: false }))
  assert.match(said, /サイトのファイル/); assert.doesNotMatch(said, /1500/)
})

test('a later one that is not received at all: not the earlier one\'s numbers either', async () => {
  const excel = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('xl/workbook.xml')])
  const said = await words(await run({ press: (door, n) => hands(n === 1 ? CSV : excel)(door, n), answers: [click, click, done] }))
  assert.match(said, /Excel のファイルでした/); assert.doesNotMatch(said, /1500/)
})

test('a sum in 千円 never leaves without it: in its heading, or not at all where the scale is in no fixed word', async () => {
  const csv = CSV.replace('金額', '金額（千円）')
  assert.ok(csv !== CSV)
  const said = await words(await run({ press: hands(csv) }))
  assert.match(said, /合計（単位：千円）[^\n]*1500/); assert.match(said, /件数[^\n]*2/); assert.doesNotMatch(said, /件数（単位/)
  const byRow = (unit: string) => run({ press: hands(CSV), table: pointing({ condition: { kind: 'other' } }), rows: taken.replace('"unit":"円"', `"unit":"${unit}"`) }).then(words)
  // The table writes no unit: none is said, whatever the AI called it.
  for (const unit of ['百万円', '円', '千ドル']) {
    const none = await byRow(unit)
    assert.match(none, /「合計」[^\n]*1000/); assert.doesNotMatch(none, /単位|百万|ドル/)
  }
})

test('a file that came while the operator thought of its last step: the button is not pressed again on the answer from before', async () => {
  const steps = BROWSER_RUN_BUDGETS.standard.free.steps, look = '{"do":"scroll","to":"down"}'
  const r = await run({ press: hands(CSV, 300), answers: [...Array<string>(steps - 2).fill(look), click, click] })
  await r.got
  assert.deepEqual([r.materials.length, r.presses()], [steps, 1])
})

const PDF = Buffer.from('%PDF-1.7\n青木ひみつ 領収書\n%%EOF')
const keptStore = () => {
  const root = path.join(makeTempDir('acb-kept-'), 'kept')
  return { root, files: createKeptFiles({ root, enclosed: { ...enclosed, mayHold: () => true }, mine: true, userId: () => 'u-1' }) }
}

test('a PDF is not read: it is kept by the app, the AI gets its name only, and a later send attaches it by that name', async () => {
  const kept = keptStore()
  const r = await run({ press: hands(PDF), answers: [click, '{"do":"done","result":"見ました","unread":[]}'], items: [], keeps: kept.files })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  const ref = /acb-kept:[a-z0-9.-]+/.exec(answer.words)![0]
  assert.match(ref, /^acb-kept:\d{8}-\d{6}-op\.test-[0-9a-f]{8}\.pdf$/)
  assert.ok(!answer.words.includes(kept.root), 'no place of it is told')
  const card = JSON.stringify(r.card(answer.runId))
  assert.match(card, /受け取ったファイル1件/); assert.doesNotMatch(card, /受け取れませんでした/)
  assert.equal(r.tables.length + r.rows.length, 0, 'no AI is shown it')
  assert.doesNotMatch(JSON.stringify([answer.words, card, r.materials, r.finished]), new RegExp(SECRET))
  assert.deepEqual(r.left(), [], 'nothing stays where it was received')
  const attach = createRunAttachments({ companyRoot: null, tempRoot: makeTempDir('acb-kept-stand-in-'), readers: async () => [], kept: (name, max) => kept.files.read('company-1', name, max), viewers: { pagesOfPdf: async () => [{ src: 'data:image/jpeg;base64,AAAA', width: 1, height: 1 }] } })
  const prepared = await attach.prepareSend(ref)
  assert.ok(prepared.ok)
  assert.deepEqual(Buffer.from(prepared.prepared.file.bytes), PDF)
  assert.deepEqual(prepared.prepared.file.kept!.origin, { hosts: ['op.test'], elsewhere: [] })
})

test('with nowhere to keep it a PDF is not received', async () => {
  const said = await words(await run({ press: hands(PDF), answers: [click, done] }))
  assert.doesNotMatch(said, /置きました/); assert.match(said, /受け取れませんでした/)
})

test('a row kept is getting somewhere: a screen that stays the same through them does not cut the run off', async () => {
  const { free, steps } = BROWSER_RUN_BUDGETS.standard
  const wait = '{"do":"wait","seconds":1}', keep = '{"do":"keep_row","words":"みほん商店","date":"2026-12-03","amount":1200}'
  // Rows kept across the end of the free steps, on a page whose words never change.
  const answers = [...Array<string>(free.steps - 4).fill(wait), ...Array<string>(8).fill(keep), '{"do":"done","result":"見ました","unread":[]}']
  const r = await run({ press: () => {}, answers, items: [], keeps: keptStore().files, rowText: '2026/12/3 みほん商店 1,200円', allowed: { steps, operateMs: 720_000 } })
  await r.got
  // The operator's own steps (what was read is looked over after them, in another shape).
  assert.equal(r.materials.filter(m => 'history' in (m as object)).length, answers.length)
})

test('a row\'s picture is kept beside the files when the row says what was read off it, and not otherwise', async () => {
  const keep = '{"do":"keep_row","words":"みほん商店","date":"2026-12-03","amount":1200}'
  const answers = [keep, '{"do":"done","result":"見ました","unread":[]}']
  const kept = keptStore()
  const r = await run({ press: () => {}, answers, items: [], keeps: kept.files, rowText: '2026/12/3 みほん商店 1,200円' })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.match(answer.words, /acb-kept:[a-z0-9.-]+\.jpg.*日付 2026-12-03・金額 1200円 は/)
  assert.match(JSON.stringify(r.materials[1]), /"file":"row-picture-kept"/)
  const card = JSON.stringify(r.card(answer.runId))
  assert.match(card, /一覧の行の画像1件/); assert.doesNotMatch(card, /受け取ったファイル|AI の読み/)

  const beside = await run({ press: () => {}, answers, items: [], keeps: keptStore().files, rowText: '2026/12/3 みほん商店 1,200円 98,000円' })
  const two = await beside.got
  assert.ok(two.kind === 'card')
  assert.match(two.words, /AI の読み/); assert.match(JSON.stringify(beside.card(two.runId)), /AI の読み/)

  const other = keptStore()
  const wrong = await run({ press: () => {}, answers, items: [], keeps: other.files, rowText: '2026/12/3 みほん商店 9,999円' })
  assert.doesNotMatch(await words(wrong), /置きました/)
  assert.match(JSON.stringify(wrong.materials[1]), /"file":"row-does-not-say-that"/)
  assert.equal(fs.existsSync(other.root), false)
})

test('one run keeps so many rows\' pictures and no more', async () => {
  let kept = 0
  const reading = createFileReading({
    store: createReceiveStore({ root: path.join(makeTempDir('acb-file-reading-'), 'received'), enclosed, mine: true, free: () => 10 ** 12 }),
    companyId: 'company-1', target: '', items: [], today: '2026-12-27', renew: async () => true, ask: async () => null,
    keep: async () => ({ ref: `acb-kept:${++kept}`, tooLargeToAttach: false }), shoot: async () => ({ jpeg: new Uint8Array([1]), text: '12/3 1,200' }),
    signal: new AbortController().signal, current: () => true, timeLeft: () => 300_000,
  })
  const said: string[] = []
  for (let i = 0; i <= ROW_PICTURE_LIMITS.perRun; i++) said.push(await reading.row({ do: 'keep_row', words: 'x', date: null, amount: 1200 }))
  assert.deepEqual([kept, said.at(-1)], [ROW_PICTURE_LIMITS.perRun, 'row-could-not-be-pictured'])
})

test('after a file was received, a later one that is not: no number, and never the page\'s in its place', async () => {
  const excel = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('xl/workbook.xml')])
  const r = await run({ press: (door, n) => hands(n === 1 ? CSV : excel)(door, n), answers: [click, click, '{"do":"done","result":"見ました","unread":[]}'] })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.doesNotMatch(answer.words, /99|1500/); assert.match(answer.words, /Excel のファイルでした/)
  const card = JSON.stringify(r.card(answer.runId))
  // Without the times on the card: their digits are anything.
  assert.doesNotMatch(card.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, ''), /99|1500/); assert.match(card, /サイトのファイルは受け取れませんでした/)
})

test('a value that may not be carried: the card shows no table of numbers that leaves it out of step', async () => {
  const r = await run({ press: hands(CSV), items: ['暗証番号の件数', '合計'] })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.match(JSON.stringify(r.card(answer.runId)), /1500/)
  assert.equal((r.card(answer.runId) as { counted?: unknown }).counted, undefined)
})

test('a Skill\'s reading of a page and a look at it are given nothing that receives a file', async () => {
  for (const more of [{ part: true }, { look: true }]) {
    const doors: unknown[] = []
    await (await run({ press: () => {}, answers: ['{"do":"stop","why":"not-found","unread":[]}'], doors, ...more })).got
    assert.deepEqual(doors, [undefined], JSON.stringify(more))
  }
})

test('a run that may not go on while the file is read: the reading is cut', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const root = path.join(makeTempDir('acb-file-reading-'), 'received')
  let asked: AbortSignal | null = null
  const reading = createFileReading({
    store: createReceiveStore({ root, enclosed, mine: true, free: () => 10 ** 12 }), companyId: 'company-1', target: '', items: ['件数'], today: '2026-12-27', renew: async () => false,
    ask: (_p, _m, signal) => new Promise(resolve => { asked = signal; signal.addEventListener('abort', () => resolve(null), { once: true }) }),
    signal: new AbortController().signal, current: () => true, timeLeft: () => 300_000,
  })
  await reading.before({ press: 'A' }); reading.door.over(); reading.door.press(1, 'mouse'); hands(CSV)(reading.door, 1)
  const done = reading.after()
  for (let i = 0; i < 200 && !asked; i++) await wait(5)
  t.mock.timers.tick(45_000)
  await done
  assert.equal((asked as AbortSignal | null)?.aborted, true)
})

test('a PDF after a counted table leaves the table\'s numbers: both are had', async () => {
  const r = await run({ press: (door, n) => hands(n === 1 ? CSV : PDF)(door, n), answers: [click, click, done], keeps: keptStore().files })
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  assert.match(answer.words, /1500/)
  assert.match(answer.words, /acb-kept:/)
})

/** The press was about to leave the site, and the app asked there: `body` handed out as a file, or nothing. */
const goesElsewhere = (body: string | null): Press => door => {
  door.elsewhere(1, async () => (body === null ? null : { host: 'files.example.com', name: 'r.csv', total: 0, pipe(piece, end) { setImmediate(() => { piece(Buffer.from(body)); end(true) }) } }))
}
const cardOf = async (r: Awaited<ReturnType<typeof run>>) => {
  const answer = await r.got
  assert.ok(answer.kind === 'card')
  return JSON.stringify(r.card(answer.runId))
}

test('a file another host handed out is named as that host\'s, to the card, the consultation AI and the operator', async () => {
  const r = await run({ press: goesElsewhere(CSV), stopped: true })
  const said = await words(r)
  assert.match(said, /1500/)
  assert.match(said, /操作したサイト「op\.test」ではなく「files\.example\.com」が出したもの/)
  const card = await cardOf(r)
  assert.match(card, /「files\.example\.com」が出したものがあります（「op\.test」の画面でボタンを押して/)
  assert.match(card, /「files\.example\.com」が出したファイルを数えました/)
  assert.match(card, /「files\.example\.com」が出した CSV の/)
  assert.doesNotMatch(card, /サイトが出した CSV/)
  const told = JSON.stringify(r.materials[1])
  assert.match(told, /"fileFrom":\{"outside":"files\.example\.com"\}/)
  assert.match(told, /file-read-and-counted-by-the-app/)
  assert.doesNotMatch(told, /move-to-other-site-stopped/)
  const own = await run({ press: hands(CSV), stopped: true })
  assert.doesNotMatch(await words(own), /ではなく/)
  assert.doesNotMatch(await cardOf(own), /が出したもの/)
  assert.match(JSON.stringify(own.materials[1]), /move-to-other-site-stopped/, 'a stop beside the site\'s own file is still told')
})

test('a PDF another host handed out is kept under that host, and said to be its', async () => {
  const root = path.join(fs.realpathSync(makeTempDir('acb-kept-')), 'kept')
  const keeps = createKeptFiles({ root, enclosed, mine: true, userId: () => 'u-1' })
  const r = await run({ press: goesElsewhere('%PDF-1.7 x'), keeps, answers: [click, '{"do":"done","result":"見ました","unread":[]}'] })
  const said = await words(r)
  const ref = /acb-kept:\S*?files\.example\.com\S*?\.pdf/.exec(said)?.[0]
  assert.ok(ref, said)
  assert.doesNotMatch(ref, /op\.test/)
  assert.match(said, /「files\.example\.com」が出した物/)
  const read = await keeps.read('company-1', ref, 1_000)
  assert.deepEqual(typeof read === 'object' && read.origin, { hosts: ['files.example.com'], elsewhere: ['files.example.com'] })
  assert.match(await cardOf(r), /「files\.example\.com」が出したものがあります/)
})

test('a move that brings no file is as it was before: told as stopped, nothing about files, the page\'s numbers kept', async () => {
  const r = await run({ press: goesElsewhere(null), stopped: true, answers: [click, '{"do":"done","result":"見ました","unread":[]}'] })
  assert.doesNotMatch(await words(r), /ファイル|が出した|移ろう/)
  const card = await cardOf(r)
  assert.match(card, /99/, 'the page\'s numbers')
  assert.doesNotMatch(card, /ファイルは受け取れません|が出した|移ろう/)
  const told = JSON.stringify(r.materials[1])
  assert.match(told, /move-to-other-site-stopped/)
  assert.doesNotMatch(told, /"file"|fileFrom/)
  const after = await run({ press: (door, n) => (n === 1 ? hands(CSV) : goesElsewhere(null))(door, n), answers: [click, click, done], stopped: true })
  assert.match(await words(after), /1500/, 'what an earlier press brought stands')
})

test('of a long host the kept file keeps the end, which says whose it is', async () => {
  const keeps = createKeptFiles({ root: path.join(makeTempDir('acb-kept-'), 'kept'), enclosed, mine: true, userId: () => 'u-1' })
  const put = await keeps.keep('company-1', { origin: { hosts: [`op.test.${'a'.repeat(90)}.example.net`], elsewhere: [] }, ending: 'pdf', read: () => [Buffer.from('%PDF-')] })
  assert.match(put!.ref, /\.example\.net-[0-9a-f]{8}\.pdf$/)
  assert.doesNotMatch(put!.ref, /op\.test/)
})

test('the host is of the file it came with: a later press whose file fails is not said to be that host\'s', async () => {
  const excel = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('xl/workbook.xml')])
  const r = await run({ press: (door, n) => (n === 1 ? goesElsewhere(CSV) : hands(excel))(door, n), answers: [click, click, done] })
  await r.got
  const told = JSON.stringify(r.materials[2])
  assert.equal(told.match(/fileFrom/g)?.length, 1, told)
  assert.match(told, /excel-not-readable/)
})

test('a number is recorded as read from the host of the file it was counted in, whatever other files the run holds', async () => {
  const pdf = goesElsewhere('%PDF-1.7 x')
  for (const [name, first, host] of [['the site\'s table', hands(CSV), HOST], ['another host\'s table', goesElsewhere(CSV), 'files.example.com']] as const) {
    const keeps = createKeptFiles({ root: path.join(fs.realpathSync(makeTempDir('acb-kept-')), 'kept'), enclosed, mine: true, userId: () => 'u-1' })
    const other: Press = door => door.elsewhere(1, async () => ({ host: 'papers.example.net', name: 'r.pdf', total: 0, pipe(piece, end) { setImmediate(() => { piece(Buffer.from('%PDF-1.7 x')); end(true) }) } }))
    const r = await run({ press: (door, n) => (n === 1 ? first : name === 'the site\'s table' ? pdf : other)(door, n), keeps, answers: [click, click, done] })
    await r.got
    const from = r.readFrom()
    assert.equal(from && 'site' in from ? from.site : null, host, name)
  }
})
