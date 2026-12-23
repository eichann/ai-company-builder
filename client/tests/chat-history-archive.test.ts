// The archive of consultations (「しまう」, chat-ui-and-history.md "Archive"; memo 2026-12-04 stage A): a consultation
// is always whole in the live file or the archive (I1), the live one counts when both have it (I2), a change brings
// it back (I8), a deletion leaves nothing anywhere (I6), the derived index and text are rebuilt (I7), and the
// startup path never reads the archive (I4).
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ChatHistoryStore, type ChatHistoryStoreOptions } from '../electron/chat-history-store'
import { ArchiveDisk, scanText, textLine } from '../electron/chat-history-archive'
import { HandoffStore } from '../electron/handoff/store'
import type { ChatSession, ChatSaveResult } from '../shared/chat-history'
import { consultationAbout, withArchived } from '../shared/task-consult'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const company = 'company-1'
const T = '2026-01-01T00:00:00.000Z'

function session(id: string, words = `${id} の相談内容`, extra: Partial<ChatSession> = {}): ChatSession {
  return { id, companyId: company, title: `相談 ${id}`, createdAt: T, updatedAt: T,
    messages: [{ id: `${id}-m1`, role: 'user', content: words, timestamp: T }, { id: `${id}-m2`, role: 'assistant', content: `答え ${id}`, timestamp: T }], ...extra }
}
function saved(result: ChatSaveResult): ChatSession {
  if (result.status !== 'saved') throw new Error(result.status)
  return result.session
}
function fixture(t: TestContext, options: ChatHistoryStoreOptions = {}) {
  const dir = makeTempDir('acb-archive-test-')
  const stores: ChatHistoryStore[] = []
  /** Another store on the same folder (the app started again): its writes are waited for before the folder goes too. */
  const reopen = (opened: ChatHistoryStoreOptions = {}) => {
    const reopened = new ChatHistoryStore(dir, opened)
    stores.push(reopened)
    return reopened
  }
  const store = reopen({ writeDelayMs: 0, ...options })
  // A store writes in the background (a save 250 ms later, a load's repair at once): every one is flushed before the
  // folder is removed, or a write landing meanwhile leaves the folder not empty (ENOTEMPTY, Linux CI 2026-12-19).
  t.after(async () => {
    for (const s of stores) await s.flush().catch(() => {})
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const archive = path.join(dir, company, 'archive')
  return { dir, store, reopen, file: path.join(dir, `${company}.json`), archive, body: (id: string) => path.join(archive, 'sessions', `${id}.json`) }
}
/** Every file under `dir` as text, joined (to look for words that must not be anywhere). */
function everything(dir: string): string {
  if (!fs.existsSync(dir)) return ''
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(d => d.isFile()).map(d => fs.readFileSync(path.join(d.parentPath, d.name), 'utf8')).join('\n')
}
const liveIds = (file: string) => (JSON.parse(fs.readFileSync(file, 'utf8')).sessions as ChatSession[]).map(s => s.id)

test('putting away moves the whole consultation to the archive; the live file keeps its exact shape', async t => {
  const { store, file, body } = fixture(t)
  store.save(company, session('a')); store.save(company, session('b'))
  await store.flush()
  assert.deepEqual(await store.archive(company, ['a']), ['a'])
  await store.flush()
  assert.deepEqual(liveIds(file), ['b'])
  // Older apps read exactly what they read before: no new key in the live file.
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).sort(), ['deletedSessionIds', 'sessions'])
  const stored = JSON.parse(fs.readFileSync(body('a'), 'utf8'))
  assert.equal(stored.v, 1)
  assert.equal(stored.session.messages[0].content, 'a の相談内容')
  // Out of the list, still readable by id (read only: it stays put away).
  assert.deepEqual(store.summaries(company).map(s => s.id), ['b'])
  assert.equal(store.get(company, 'a')?.messages.length, 2)
  assert.ok(fs.existsSync(body('a')), 'still put away after reading it')
  assert.equal(store.titleOf(company, 'a'), '相談 a')
})

test('an older app (downgrade) sees only the live ones, loses none, and the archive is there again after', async t => {
  const { reopen, store, file } = fixture(t)
  store.save(company, session('a')); store.save(company, session('b'))
  await store.archive(company, ['a'])
  await store.flush()
  // The older app: reads and rewrites the live file as it always did (no archive code at all).
  const old = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(old.sessions.map((s: ChatSession) => s.id), ['b'])
  old.sessions.push(session('made-by-old'))
  fs.writeFileSync(file, JSON.stringify(old))
  // Back on this version: everything is there.
  const again = reopen({ writeDelayMs: 0 })
  assert.deepEqual(again.summaries(company).map(s => s.id).sort(), ['b', 'made-by-old'])
  assert.equal(again.get(company, 'a')?.title, '相談 a')
  await again.archiveReady(company)
  assert.deepEqual(again.summariesWithArchived(company).map(s => [s.id, !!s.archived]).sort(), [['a', true], ['b', false], ['made-by-old', false]])
})

test('pinned, drafted or running consultations are not put away (checked right before the move)', async t => {
  let running = 'c'
  const { store } = fixture(t, { mayArchive: (_c, s) => s.id !== running })
  store.save(company, session('a', undefined, { draftInput: '書きかけ' }))
  store.save(company, session('b'))
  store.patch(company, 'b', { pinned: true })
  store.save(company, session('c'))
  assert.deepEqual(await store.archive(company, ['a', 'b', 'c']), [])
  running = ''
  assert.deepEqual(await store.archive(company, ['c']), ['c'])
})

test('a change while it is being put away (the very object is checked) cancels the move; the change is kept', async t => {
  const { store, body, archive } = fixture(t)
  store.save(company, session('a'))
  const original = ArchiveDisk.prototype.writeTemporary
  t.mock.method(ArchiveDisk.prototype, 'writeTemporary', async function (this: ArchiveDisk, ...args: Parameters<typeof original>) {
    const temporary = await original.apply(this, args)
    // A patch (no revision change) lands between the body's write and the move.
    store.patch(company, 'a', { title: '途中で変えた名前', titleAutoGenerated: false })
    return temporary
  })
  assert.deepEqual(await store.archive(company, ['a']), [])
  assert.equal(store.summaries(company)[0].title, '途中で変えた名前')
  assert.equal(fs.existsSync(body('a')), false)
  // Its own temporary file is gone too.
  assert.deepEqual(fs.readdirSync(path.join(archive, 'sessions')).filter(n => n.endsWith('.tmp')), [])
})

test('putting the same consultation away twice at once moves it once (the second finds it changed)', async t => {
  const { store, file } = fixture(t)
  store.save(company, session('a'))
  const [first, second] = await Promise.all([store.archive(company, ['a']), store.archive(company, ['a'])])
  assert.deepEqual([first, second], [['a'], []])
  await store.flush()
  assert.deepEqual(liveIds(file), [])
  assert.equal(store.get(company, 'a')?.title, '相談 a')
})

test('the check after startup keeps the archived copy until the live file holds the one opened meanwhile', async t => {
  const { dir, store, body } = fixture(t, { retryDelayMs: 60_000 })
  store.save(company, session('a'))
  await store.archive(company, ['a'])
  await store.flush()
  // Opened, but the live file cannot be written now: only the archive holds it on disk.
  const original = fs.promises.open
  t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof original>) => {
    if (String(args[0]).startsWith(path.join(dir, `${company}.json`))) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    return original(...args)
  })
  assert.equal(store.open(company, 'a')?.restored, true)
  await store.reconcileArchive(company)
  assert.ok(fs.existsSync(body('a')), 'the archived copy stays while the live one is not on disk')
  t.mock.restoreAll()
  store.flushSync()
  await store.reconcileArchive(company)
  assert.equal(fs.existsSync(body('a')), false)
})

test('one company\'s archive work runs one at a time: the check after startup never takes a move\'s body from under it', async t => {
  const { store, body } = fixture(t)
  store.save(company, session('a'))
  const original = ArchiveDisk.prototype.writeTemporary
  let check: Promise<void> | undefined
  t.mock.method(ArchiveDisk.prototype, 'writeTemporary', async function (this: ArchiveDisk, ...args: Parameters<typeof original>) {
    const temporary = await original.apply(this, args)
    // The check after startup (it removes temporary files) is asked for while this move is halfway.
    check = store.reconcileArchive(company)
    await new Promise(resolve => setTimeout(resolve, 30))
    return temporary
  })
  assert.deepEqual(await store.archive(company, ['a']), ['a'])
  await check
  assert.ok(fs.existsSync(body('a')), 'the move finished whole')
})

test('relay targets (the live list) leave a consultation put away out; reading it by id still works (decision 3)', async t => {
  const { store } = fixture(t)
  store.save(company, session('a')); store.save(company, session('b'))
  await store.archive(company, ['a'])
  // `list()` is what 「伝える」 offers as targets (main.ts relayTargets); `get()` is its 「届いたか」 check.
  assert.deepEqual(store.list(company).map(s => s.id), ['b'])
  assert.ok(store.get(company, 'a')?.messages.some(m => m.id === 'a-m2'))
  // Reading never brings it back.
  await store.flush()
  assert.deepEqual(store.list(company).map(s => s.id), ['b'])
})

test('a crash at each step of a move loses nothing, and the check after startup tidies up (I1, I2)', async t => {
  const { reopen, dir, store, file, body, archive } = fixture(t)
  for (const id of ['tmp', 'placed', 'differs', 'noindex']) store.save(company, session(id))
  await store.flush()
  const disk = new ArchiveDisk(dir, company, () => {})
  // 1. Killed after writing the temporary body: only the temporary file is left.
  await disk.writeTemporary({ v: 1, gen: 'g1', archivedAt: T, session: store.get(company, 'tmp')! }, 'op-1')
  // 2. Killed after placing the body, before the live file was written: both have it (the same).
  disk.placeSync(await disk.writeTemporary({ v: 1, gen: 'g2', archivedAt: T, session: store.get(company, 'placed')! }, 'op-2'), store.get(company, 'placed')!)
  // 3. Both have it but they differ (the live one changed): the archived copy is kept aside, never deleted.
  disk.placeSync(await disk.writeTemporary({ v: 1, gen: 'g3', archivedAt: T, session: { ...store.get(company, 'differs')!, title: '古い名前' } }, 'op-3'), { ...store.get(company, 'differs')!, title: '古い名前' })
  // 4. Killed after the move, before the index and text lines: the live file no longer has it.
  await store.archive(company, ['noindex'])
  await store.flush()
  fs.rmSync(path.join(archive, 'index.jsonl'), { force: true })
  fs.rmSync(path.join(archive, 'text'), { recursive: true, force: true })

  const restarted = reopen({ writeDelayMs: 0 })
  // Every consultation is readable whole before the check.
  for (const id of ['tmp', 'placed', 'differs', 'noindex']) assert.equal(restarted.get(company, id)?.messages.length, 2, id)
  await restarted.reconcileArchive(company)
  assert.deepEqual(fs.readdirSync(path.join(archive, 'sessions')).filter(n => n.endsWith('.tmp')), [])
  assert.equal(fs.existsSync(body('placed')), false, 'the same copy in both: the archived one goes')
  assert.equal(fs.existsSync(body('differs')), false)
  assert.equal(fs.readdirSync(path.join(archive, 'displaced')).length, 1, 'a different copy is kept aside')
  assert.deepEqual(liveIds(file).sort(), ['differs', 'placed', 'tmp'])
  // The live ones win; the one put away is found again (index and text rebuilt from its body).
  assert.equal(restarted.get(company, 'differs')?.title, '相談 differs')
  assert.deepEqual(restarted.summariesWithArchived(company).filter(s => s.archived).map(s => s.id), ['noindex'])
  assert.deepEqual((await restarted.searchArchived(company, 'noindex の相談')).hits.map(s => s.id), ['noindex'])
})

test('putting away over an older archived copy that differs keeps that copy aside (never overwritten)', async t => {
  const { dir, store, body, archive } = fixture(t)
  store.save(company, session('a', '新しいことば'))
  // An archived copy of an earlier state is still there (a bring-back cut short before its copy was removed).
  const disk = new ArchiveDisk(dir, company, () => {})
  disk.placeSync(await disk.writeTemporary({ v: 1, gen: 'old', archivedAt: T, session: session('a', '古いことば') }, 'op-old'), session('a', '古いことば'))
  assert.deepEqual(await store.archive(company, ['a']), ['a'])
  assert.match(fs.readFileSync(body('a'), 'utf8'), /新しいことば/)
  const aside = fs.readdirSync(path.join(archive, 'displaced'))
  assert.equal(aside.length, 1)
  assert.match(fs.readFileSync(path.join(archive, 'displaced', aside[0]), 'utf8'), /古いことば/)
})

test('index and text lost: the first archive question rebuilds both from the bodies (no check needed first)', async t => {
  const { reopen, store, archive } = fixture(t)
  store.save(company, session('a', '本文だけのことば'))
  await store.archive(company, ['a'])
  await store.flush()
  fs.rmSync(path.join(archive, 'index.jsonl'))
  fs.rmSync(path.join(archive, 'text'), { recursive: true })
  const fresh = reopen()
  assert.deepEqual((await fresh.searchArchived(company, '本文だけ')).hits.map(s => s.id), ['a'])
})

test('opening brings it back; a change brings it back; a save that changes nothing leaves it put away (I8)', async t => {
  const { store, file, body } = fixture(t)
  for (const id of ['open', 'save', 'same', 'patch']) store.save(company, session(id))
  await store.archive(company, ['open', 'save', 'same', 'patch'])
  await store.flush()
  const same = store.get(company, 'same')!
  assert.equal(store.save(company, { ...same }).status, 'saved')
  assert.equal(store.open(company, 'open')?.restored, true)
  const changed = store.get(company, 'save')!
  saved(store.save(company, { ...changed, messages: [...changed.messages, { id: 'more', role: 'user', content: '続き', timestamp: T }] }))
  assert.ok(store.patch(company, 'patch', { pinned: true }))
  await store.flush()
  await store.archiveReady(company) // the queue has finished bringing them back
  assert.deepEqual(liveIds(file).sort(), ['open', 'patch', 'save'])
  for (const id of ['open', 'save', 'patch']) assert.equal(fs.existsSync(body(id)), false, id)
  assert.ok(fs.existsSync(body('same')), 'an unchanged save leaves it put away')
  assert.equal(store.get(company, 'save')?.messages.length, 3)
  assert.equal(store.get(company, 'patch')?.pinned, true)
  // The explicit restore waits until the live file has it, then the archived copy is gone.
  assert.equal(await store.restore(company, 'same'), 'restored')
  assert.ok(liveIds(file).includes('same'), 'restored into the live file')
  assert.equal(fs.existsSync(body('same')), false)
})

test('put away, brought back, changed and put away again: the old words no longer find it (generations, I7)', async t => {
  const { store } = fixture(t)
  store.save(company, session('a', '古いことば'))
  await store.archive(company, ['a'])
  assert.deepEqual((await store.searchArchived(company, '古いことば')).hits.map(s => s.id), ['a'])
  const back = store.open(company, 'a')!.session
  saved(store.save(company, { ...back, messages: [{ ...back.messages[0], content: '新しいことば' }, back.messages[1]] }))
  await store.flush()
  await store.archive(company, ['a'])
  assert.deepEqual((await store.searchArchived(company, '古いことば')).hits, [])
  assert.deepEqual((await store.searchArchived(company, '新しいことば')).hits.map(s => s.id), ['a'])
})

test('a deletion: the tombstone first, then nothing of it anywhere — body, copies kept aside, index, text, .bak (I6)', async t => {
  const { reopen, store, file, archive } = fixture(t)
  store.save(company, session('gone', 'ひみつのことば'))
  store.save(company, session('kept'))
  await store.archive(company, ['gone'])
  // A copy kept aside earlier, and text lines of an earlier generation (put away, brought back, put away).
  store.open(company, 'gone')
  await store.flush()
  await store.archive(company, ['gone'])
  fs.mkdirSync(path.join(archive, 'displaced'), { recursive: true })
  fs.writeFileSync(path.join(archive, 'displaced', 'gone-1.json'), JSON.stringify({ secret: 'ひみつのことば' }))
  // A temporary body a crashed put-away left.
  fs.writeFileSync(path.join(archive, 'sessions', 'gone.op-crashed.tmp'), JSON.stringify({ secret: 'ひみつのことば' }))
  await store.flush()
  assert.ok(everything(archive).includes('ひみつのことば'), 'the words were in the archive before')
  store.delete(company, 'gone')
  // Every reader sees the tombstone at once.
  assert.equal(store.get(company, 'gone'), null)
  assert.equal(store.titleOf(company, 'gone'), null)
  assert.equal(store.open(company, 'gone'), null)
  assert.equal(store.patch(company, 'gone', { pinned: true }), null)
  assert.deepEqual((await store.searchArchived(company, 'ひみつ')).hits, [])
  await store.flush()
  // Anything queued for the company after the tombstone's write runs after the sanitising.
  assert.equal(await store.restore(company, 'not-there'), 'missing')
  assert.equal(everything(archive).includes('ひみつのことば'), false)
  assert.equal(everything(archive).includes('相談 gone'), false)
  assert.equal(fs.readFileSync(file, 'utf8').includes('ひみつのことば'), false)
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8').includes('ひみつのことば'), false)
  assert.equal(reopen().get(company, 'gone'), null)
})

test('the archive is cleared only after the tombstone is on disk; the check after startup finishes it (delete order)', async t => {
  const { dir, store, body } = fixture(t, { retryDelayMs: 60_000 })
  store.save(company, session('gone'))
  await store.archive(company, ['gone'])
  await store.flush()
  // The live file cannot be written now: the tombstone is not on disk, so the archived copy must stay.
  const original = fs.promises.open
  t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof original>) => {
    if (String(args[0]).startsWith(path.join(dir, `${company}.json`))) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    return original(...args)
  })
  store.delete(company, 'gone')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.ok(fs.existsSync(body('gone')), 'kept while the tombstone is not written')
  assert.equal(store.get(company, 'gone'), null)
  t.mock.restoreAll()
  // The tombstone is written by the store's retry (here: the quit's flush); the archive is cleared after it, no restart needed.
  store.flushSync()
  for (let i = 0; i < 40 && fs.existsSync(body('gone')); i++) await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(fs.existsSync(body('gone')), false)
})

test('flush waits for a deletion\'s clearing of the archive too: nothing of it is left, nothing still writing', async t => {
  const { store, body, archive } = fixture(t)
  store.save(company, session('gone', 'ひみつのことば'))
  await store.archive(company, ['gone'])
  await store.flush()
  store.delete(company, 'gone')
  await store.flush()
  assert.equal(fs.existsSync(body('gone')), false)
  assert.equal(everything(archive).includes('ひみつのことば'), false)
})

test('a quit that overtakes a deletion write still clears the deleted words from .bak', async t => {
  const { store, file } = fixture(t)
  store.save(company, session('gone', 'ひみつのことば'))
  store.save(company, session('kept'))
  await store.flush()
  store.delete(company, 'gone')
  // The deletion's asynchronous write starts (zero delay), then the app quits before it commits.
  await new Promise(resolve => setTimeout(resolve, 0))
  store.flushSync()
  await store.flush()
  assert.equal(fs.readFileSync(file, 'utf8').includes('ひみつのことば'), false)
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8').includes('ひみつのことば'), false)
})

test('the archive search finds exactly what the live search found (same words, same rule)', async t => {
  const { store } = fixture(t, { searchSliceMs: 0 })
  const words = ['改行\nを含む\tことば', '"引用"と\\記号', 'ＡＢＣ全角', 'line\nbreak', 'ｶﾀｶﾅ', '普通の文']
  words.forEach((w, i) => store.save(company, session(`s${i}`, w)))
  store.save(company, session('instruction', 'ふつう', { messages: [{ id: 'x', role: 'user', content: 'アプリの指示だけ', timestamp: T, appInstruction: { kind: 'task', recordId: 'task-000001', title: 't' } as never }] }))
  store.save(company, session('drafted', 'ふつう', { draftInput: '下書きのことば' }))
  const queries = ['改行\nを', 'n', 't', '"引用"', '\\', 'abc', 'カタカナ', '普通', 'アプリの指示', '下書き', 'の相談', 'ない言葉', '答え s1', 'break',
    // The line's own JSON around the words is never matched.
    ']', '[', '"', ',', '","', 's0', 'u0000', '00']
  const before = new Map(queries.map(q => [q, store.search(company, q).sort()]))
  // The draft keeps one out of the archive; the rest go.
  const all = store.list(company).map(s => s.id)
  store.patch(company, 'drafted', { pinned: false })
  await store.archive(company, all)
  const draftedLive = store.list(company).map(s => s.id)
  assert.deepEqual(draftedLive, ['drafted'])
  for (const q of queries) {
    const archived = (await store.searchArchived(company, q)).hits.map(s => s.id)
    assert.deepEqual([...archived, ...store.search(company, q)].sort(), before.get(q), q)
  }
})

test('a search gives the main thread back between pieces of a month file and can be called off', async t => {
  // The scan asks between pieces (≈1 MB each) whether to pause, and stops when the pause says the search was called off.
  const month = Buffer.from(Array.from({ length: 12 }, (_, i) => textLine(`c${i}`, 'g', `${'長い文章 '.repeat(60_000)}${i}`)).join('\n') + '\n')
  let pauses = 0
  const hits: string[] = []
  assert.equal(await scanText(month, '長い文章 11', id => hits.push(id), { due: () => true, pause: async () => { pauses++; return true } }), true)
  assert.deepEqual(hits, ['c11'])
  assert.ok(pauses >= 5, `paused between pieces (${pauses})`)
  assert.equal(await scanText(month, '長い文章', () => {}, { due: () => true, pause: async () => false }), false)
  // Through the store: an aborted search says it is incomplete.
  const { store } = fixture(t, { searchSliceMs: 0 })
  store.save(company, session('a', '長い文章'))
  await store.archive(company, ['a'])
  const controller = new AbortController()
  controller.abort()
  assert.equal((await store.searchArchived(company, '長い文章', controller.signal)).complete, false)
})

test('reading the live list never touches the archive (startup path, I4)', async t => {
  const { reopen, store } = fixture(t)
  store.save(company, session('a')); store.save(company, session('b'))
  await store.archive(company, ['a'])
  await store.flush()
  const reads: string[] = []
  for (const name of ['readFileSync', 'readdirSync', 'existsSync', 'statSync'] as const) {
    const original = fs[name] as (...args: unknown[]) => unknown
    t.mock.method(fs, name, (...args: unknown[]) => { reads.push(String(args[0])); return original(...args) })
  }
  const fresh = reopen()
  fresh.list(company); fresh.summaries(company); fresh.search(company, '相談'); fresh.get(company, 'b')
  assert.deepEqual(reads.filter(p => p.includes(`${path.sep}archive`)), [])
})

test('hand-off files of a consultation put away are kept; only a deletion removes them (P1)', async t => {
  const { dir, store } = fixture(t)
  store.save(company, session('kept')); store.save(company, session('gone'))
  await store.flush()
  const handoffs = new HandoffStore(path.join(dir, 'handoffs'), store)
  for (const id of ['kept', 'gone', 'unknown']) {
    fs.mkdirSync(path.dirname(handoffs.file(company, id)), { recursive: true })
    fs.writeFileSync(handoffs.file(company, id), '{}')
  }
  await store.archive(company, ['kept'])
  store.delete(company, 'gone')
  await store.flush()
  await handoffs.cleanupDeleted()
  assert.ok(fs.existsSync(handoffs.file(company, 'kept')), 'a put-away consultation keeps its hand-off file')
  assert.ok(fs.existsSync(handoffs.file(company, 'unknown')), 'not known here is not deleted')
  assert.equal(fs.existsSync(handoffs.file(company, 'gone')), false)
})

test('a record\'s consultation is chosen among live and archived together, by today\'s order (P2)', async t => {
  const { store } = fixture(t)
  const record = 'task-0000aa'
  // Live: one that only links the record. Archived: newer and about it as its main topic → that one.
  store.save(company, session('linked', undefined, { updatedAt: '2026-03-01T00:00:00.000Z' }))
  store.patch(company, 'linked', { addLink: { kind: 'record', id: record } })
  store.save(company, session('main-archived', undefined, { updatedAt: '2026-02-01T00:00:00.000Z', topicRecordId: record }))
  await store.archive(company, ['main-archived'])
  const live = store.summaries(company)
  assert.equal(consultationAbout(live, record), 'linked', 'the live list alone would pick the other one')
  const archived = await store.archivedAbout(company, [record])
  assert.equal(consultationAbout(withArchived(live, archived), record), 'main-archived')
  await store.archiveReady(company)
  assert.equal(consultationAbout(store.summariesWithArchived(company), record), 'main-archived')
  // Brought back a moment ago and still listed by the archive: once, the live one.
  assert.deepEqual(withArchived([{ ...archived[0], archived: undefined }], archived).length, 1)
})

test('until the archive\'s index is read, the merged list is refused rather than answered without it', async t => {
  const { reopen, store } = fixture(t)
  store.save(company, session('a'))
  await store.archive(company, ['a'])
  await store.flush()
  const fresh = reopen()
  assert.throws(() => fresh.summariesWithArchived(company), /いまは調べられません/)
  await fresh.archiveReady(company)
  assert.deepEqual(fresh.summariesWithArchived(company).map(s => s.id), ['a'])
})
