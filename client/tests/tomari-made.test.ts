/**
 * What a handed consultation made, in とまり's 「頼んだこと」 (orchestrator design 2026-12-04 stage 2b, I17, I18, D-N3; Codex
 * design review 3). client/shared/tomari-made.ts, electron/features/tomari/made.ts, asked-ipc.ts (`tomari:made`,
 * `tomari:openMade`), features/google/drive.ts (`onPutDone`).
 * Guards:
 * - I17: only the app's records — a file a turn of a consultation とまり handed on created, a Drive put the app's tool
 *   reported done and new (never an update or a replay); a consultation とまり did not hand on records nothing;
 * - I18: nothing named unless checked now — a private folder the member cannot read now (or unknown), a link on the way,
 *   a folder left out, outside the company folder: counted only; a Drive file is never named, one from a private folder is
 *   counted only;
 * - records (owner decision 2026-12-17 B): a record the app's records tool created in a handed consultation, by id only
 *   (never a title; the screen reads it with the member's permission), recorded once, in the same cap; a bad id never;
 * - opening: ids only (main re-reads the record), only with the press's mark, only the kinds on the short list (never
 *   something that runs), the Drive page built from its id; an OS error is never handed on.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { screenPath } from '../shared/pc-path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariStore } from '../electron/features/tomari/store'
import { createTomariMade } from '../electron/features/tomari/made'
import { registerTomariAskedIpc } from '../electron/features/tomari/asked-ipc'
import { createOwnWordsMarks } from '../electron/features/chat/own-words'
import { createTomariAsked } from '../electron/features/tomari/asked'
import { tomariMadeOpenText, tomariMadeOpens, tomariMadeWithFile, tomariMadeWithRecord } from '../shared/tomari-made'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { RecordTurnAccess } from '../electron/records/api'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { readTomariMade, TOMARI_LIMITS } from '../shared/tomari-file'
import { AllowedRoots } from '../electron/allowed-roots'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { createDriveTools, driveFileViewUrl } from '../electron/features/google/drive'

const dirs: string[] = []
after(() => { for (const d of dirs) removeTempDir(d) })

function world(options: { readable?: string[] | undefined; viaLink?: boolean } = { readable: [] }) {
  const base = makeTempDir('acb-tomari-made-')
  dirs.push(base)
  fs.mkdirSync(path.join(base, 'company'))
  // The company folder may be known by a link to it (another spelling of its place).
  if (options.viaLink) fs.symlinkSync(path.join(base, 'company'), path.join(base, 'known-as'))
  const root = options.viaLink ? path.join(base, 'known-as') : fs.realpathSync(path.join(base, 'company'))
  const write = (rel: string, body = 'x') => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body) }
  // A private folder is a scope repository cloned inside the company folder.
  fs.mkdirSync(path.join(root, '経理', '.git'), { recursive: true })
  fs.mkdirSync(path.join(root, '人事', '.git'), { recursive: true })
  for (const f of ['営業部/比較.md', '営業部/提案.pptx', '営業部/run.command', '経理/給与.xlsx', '人事/評価.md', '残す/除外.md']) write(f)
  fs.mkdirSync(path.join(base, 'outside'))
  fs.writeFileSync(path.join(base, 'outside', 'secret.md'), 's')
  fs.symlinkSync(path.join(base, 'outside'), path.join(root, '営業部', 'link'))
  const store = createTomariStore({ dir: () => path.join(base, 'tomari'), userId: () => 'user_a', session: () => 's', now: () => 1_000, log: { warn: () => {} } })
  const opened: string[] = []
  const clouds: string[] = []
  let readable = options.readable
  const made = createTomariMade({
    store, shown: async () => true, readableNow: async () => readable, notDownloaded: () => ['残す'],
    companyRoot: (companyId, r) => (r === root && companyId === 'co1' ? root : null),
    openPath: async abs => { opened.push(abs); return abs.endsWith('.pptx') ? '' : 'LSOpenURLs failed for /Users/someone/secret' },
    openCloud: async id => { clouds.push(id); return true },
    log: { warn: () => {} },
  })
  const handle = store.forSignedIn('co1')!
  // とまり handed `req-1` to the consultation `conv-1`.
  assert.equal(handle.putRequest({ id: 'req-1', askedAt: 1, messageId: null, records: [], unpressedCards: 0, handoff: { sessionId: 'conv-1', status: 'working', resultSeen: false, startedAt: 1, lastMoveAt: null } }), true)
  return { root, store, made, opened, clouds, setReadable: (r: string[] | undefined) => { readable = r } }
}

test('I17: a file a turn of a handed consultation created is recorded once; another consultation\'s is not', () => {
  const w = world()
  w.made.fileMade('co1', 'conv-1', '営業部/比較.md')
  w.made.fileMade('co1', 'conv-1', '営業部/比較.md')
  w.made.fileMade('co1', 'conv-other', '営業部/提案.pptx')
  assert.deepEqual(w.store.read('co1')?.state.made, [{ requestId: 'req-1', files: ['営業部/比較.md'], cloud: [], more: false }])
})

test('past the cap the list says there may be more; the file keeps only known fields', () => {
  let entry = undefined as ReturnType<typeof tomariMadeWithFile> | undefined
  for (let i = 0; i <= TOMARI_LIMITS.madePerRequest; i++) entry = tomariMadeWithFile(entry ?? undefined, 'r', `f${i}.md`) ?? entry
  assert.equal(entry?.files.length, TOMARI_LIMITS.madePerRequest)
  assert.equal(entry?.more, true)
  // A name slipped into the file does not survive the next read (no field for it).
  const read = readTomariMade({ requestId: 'r', files: ['a.md'], cloud: [{ fileId: 'abcdefghij12', putId: 'p1', fromPrivate: false, name: '秘密' }], more: false })
  assert.deepEqual(read?.cloud, [{ fileId: 'abcdefghij12', putId: 'p1', fromPrivate: false }])
})

test('I18: shown only when checked now — private not readable, unknown, left out, a link, gone: never named', async () => {
  const w = world({ readable: ['経理'] })
  for (const f of ['営業部/比較.md', '経理/給与.xlsx', '人事/評価.md', '残す/除外.md', '営業部/link/secret.md', '営業部/消えた.md']) w.made.fileMade('co1', 'conv-1', f)
  const shown = (await w.made.shownFor('co1', w.root))['req-1']
  assert.deepEqual(shown.items.map(i => i.kind === 'file' ? i.path : i.kind), ['営業部/比較.md', '経理/給与.xlsx'])
  // 人事 (not readable now), 残す (left out), the link: counted; the deleted one: not there any more.
  assert.equal(shown.hidden, 3)
  assert.ok(!JSON.stringify(shown).includes('人事') && !JSON.stringify(shown).includes('secret'))
  // Not known whom the member reads now: every private folder's file is counted only.
  w.setReadable(undefined)
  const unknown = (await w.made.shownFor('co1', w.root))['req-1']
  assert.ok(!JSON.stringify(unknown).includes('経理'))
  // Another folder than the company's registered one: nothing named.
  assert.deepEqual((await w.made.shownFor('co1', '/elsewhere'))['req-1'].items, [])
})

test('Drive: recorded from the app\'s tool only; never named; one from a private folder only counted; its page built from the id', async () => {
  const w = world()
  w.made.cloudMade('co1', 'conv-1', { fileId: 'drive-file-0001', putId: 'drive-put-1', fromPrivate: false })
  w.made.cloudMade('co1', 'conv-1', { fileId: 'drive-file-0002', putId: 'drive-put-2', fromPrivate: true })
  const shown = (await w.made.shownFor('co1', w.root))['req-1']
  assert.deepEqual(shown.items, [{ id: 'cdrive-put-1', kind: 'cloud', opens: 'cloud' }])
  assert.equal(shown.hidden, 1)
  assert.deepEqual(await w.made.open('co1', w.root, 'req-1', 'cdrive-put-1'), { ok: true, opened: 'cloud' })
  assert.deepEqual(w.clouds, ['drive-file-0001'])
  assert.deepEqual(await w.made.open('co1', w.root, 'req-1', 'cdrive-put-2'), { ok: false, reason: 'not-here' })
  assert.equal(driveFileViewUrl('drive-file-0001'), 'https://drive.google.com/file/d/drive-file-0001/view')
  assert.equal(driveFileViewUrl('x/../evil'), null)
})

test('opening in the app names the file as the member opened the folder: the app\'s own path check lets it in', async () => {
  const w = world({ readable: [], viaLink: true })
  w.made.fileMade('co1', 'conv-1', '営業部/比較.md')
  const roots = new AllowedRoots()
  roots.add(w.root)
  const opened = await w.made.open('co1', w.root, 'req-1', 'f0')
  assert.ok(opened.ok && opened.opened === 'app')
  assert.equal(roots.validate(opened.path), path.join(w.root, '営業部', '比較.md'))
})

test('opening: the app\'s kinds back to the app, the Mac\'s app only for documents and media, never what runs; checked again', async () => {
  const w = world({ readable: [] })
  for (const f of ['営業部/比較.md', '営業部/提案.pptx', '営業部/run.command', '経理/給与.xlsx', '営業部/link/secret.md']) w.made.fileMade('co1', 'conv-1', f)
  assert.deepEqual(await w.made.open('co1', w.root, 'req-1', 'f0'), { ok: true, opened: 'app', path: screenPath(path.join(w.root, '営業部', '比較.md')) })
  assert.deepEqual(await w.made.open('co1', w.root, 'req-1', 'f1'), { ok: true, opened: 'mac' })
  assert.deepEqual(await w.made.open('co1', w.root, 'req-1', 'f2'), { ok: false, reason: 'kind' })
  assert.deepEqual(await w.made.open('co1', w.root, 'req-1', 'f3'), { ok: false, reason: 'not-here' }, 'a private folder not readable now')
  assert.deepEqual(await w.made.open('co1', w.root, 'req-1', 'f4'), { ok: false, reason: 'not-here' }, 'a link on the way')
  assert.deepEqual(w.opened, [path.join(w.root, '営業部', '提案.pptx')])
  // An OS error is never handed on (it carries a path).
  w.made.fileMade('co1', 'conv-1', '営業部/提案2.docx')
  fs.writeFileSync(path.join(w.root, '営業部', '提案2.docx'), 'x')
  const failed = await w.made.open('co1', w.root, 'req-1', 'f5')
  assert.deepEqual(failed, { ok: false, reason: 'failed' })
  for (const ext of ['app', 'pkg', 'dmg', 'command', 'terminal', 'webloc', 'inetloc', 'fileloc', 'sh', 'xlsm', 'docm', 'pptm', 'doc', 'xls', 'ppt', 'zip']) assert.equal(tomariMadeOpens(`a.${ext}`), null, ext)
})

test('the IPC: ids only, the main window only, with the press\'s mark for exactly that item', async () => {
  const w = world()
  w.made.fileMade('co1', 'conv-1', '営業部/提案.pptx')
  const TOMARI = 'tomari-conv'
  const marks = createOwnWordsMarks({ now: () => 1_000 })
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>()
  const asked = createTomariAsked({ store: w.store, shown: async () => true, conversationIdOf: () => TOMARI, consultationTitle: () => null })
  registerTomariAskedIpc({ handle: (ch: string, fn: (event: { sender: { id: number } }, ...args: unknown[]) => unknown) => { handlers.set(ch, fn) }, on: () => {} } as never, {
    asked, relay: { answer: async () => ({ ok: false, reason: 'failed' }) } as never, redeem: (ids, target) => marks.redeem(ids, target), isMainWindow: id => id === 1,
    made: w.made, conversationIdOf: () => TOMARI, shown: async () => true,
  })
  const call = (ch: string, sender: number, ...args: unknown[]) => Promise.resolve(handlers.get(ch)!({ sender: { id: sender } }, ...args))
  const mark = (text: string) => { marks.noteInput(1, { type: 'mouseDown' }); return marks.issue(1, { companyId: 'co1', conversationId: TOMARI, text }) ?? 'none' }
  // Another window: nothing.
  assert.deepEqual(await call('tomari:made', 2, 'co1', w.root), {})
  assert.deepEqual(await call('tomari:openMade', 2, 'co1', w.root, 'req-1', 'f0', mark(tomariMadeOpenText('req-1', 'f0'))), { ok: false, reason: 'not-shown' })
  // A mark for another item does not open this one.
  assert.deepEqual(await call('tomari:openMade', 1, 'co1', w.root, 'req-1', 'f0', mark(tomariMadeOpenText('req-1', 'f9'))), { ok: false, reason: 'not-shown' })
  assert.deepEqual(w.opened, [])
  assert.deepEqual(await call('tomari:openMade', 1, 'co1', w.root, 'req-1', 'f0', mark(tomariMadeOpenText('req-1', 'f0'))), { ok: true, opened: 'mac' })
  assert.equal(w.opened.length, 1)
})

test('the Drive tool tells a new file it put, never an update or a replay, never a name', async () => {
  const told: unknown[] = []
  const answer = (over: Record<string, unknown>, existing = false) => ({ success: true, data: { existing, drivePut: { id: 'drive-put-1', state: 'done', name: '機密の名前.pdf', folderName: 'f', link: 'l', fileId: 'drive-file-0001', revisionId: 'r', mimeType: 'application/pdf', updatedFileId: null, ...over } } })
  for (const [body, expect] of [[answer({}), 1], [answer({}, true), 0], [answer({ updatedFileId: 'drive-file-0001' }), 0], [answer({ state: 'unknown' }), 0]] as const) {
    told.length = 0
    const fetch = (async (url: string) => {
      const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status })
      if (url.endsWith('/me/record-tokens')) return json(201, { success: true, data: { token: 'acb_rec_co.' + 'a'.repeat(64), tokenId: 't', scope: 'act', expiresAt: 'x' } })
      if (url.endsWith('/api/records-ai/types')) return json(200, { success: true, data: { types: [] } })
      if (url.endsWith('/api/records-ai/plugins')) return json(200, { success: true, data: { plugins: [] } })
      if (url.split('?')[0].endsWith('/google/drive/status')) return json(200, { success: true, data: { available: true, granted: true, picks: [], puts: [] } })
      if (url.endsWith('/google/drive/put')) return json(200, body)
      return json(404, {})
    }) as unknown as typeof globalThis.fetch
    const api = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch })
    const access = await api.openTurn('co', { conversationId: 'conv-1', agent: 'claude-code', scope: 'act' })
    const root = fs.realpathSync(makeTempDir('acb-made-drive-'))
    dirs.push(root)
    fs.writeFileSync(path.join(root, '報告.pdf'), '%PDF-1.7\n%%EOF\n')
    const roots = new AllowedRoots()
    roots.add(root)
    const t = await createRecordTools(access!, undefined, {
      companyId: 'co', conversationId: 'conv-1',
      toolProviders: [a => createDriveTools(a, {
        picking: { pick: async () => ({ ok: false, reason: 'cancelled', message: 'x' }) }, companyId: 'co', companyRoot: root,
        local: { pathGuard: roots, notDownloaded: () => [], privateFolders: () => [] }, onPutDone: put => told.push(put),
      })],
    })
    await t!.execute('drive_put', { path: '報告.pdf', folderId: 'fake-folder-0001' })
    assert.equal(told.length, expect)
    if (expect) assert.deepEqual(told[0], { fileId: 'drive-file-0001', putId: 'drive-put-1', fromPrivate: false })
  }
})

test('I18: private folders inside one another — reading the outer one does not name the inner one\'s files; another company\'s folder: nothing', async () => {
  const w = world({ readable: ['経理'] })
  fs.mkdirSync(path.join(w.root, '経理', '給与', '.git'), { recursive: true })
  fs.writeFileSync(path.join(w.root, '経理', '給与', '明細.xlsx'), 'x')
  w.made.fileMade('co1', 'conv-1', '経理/給与/明細.xlsx')
  w.made.fileMade('co1', 'conv-1', '経理/給与.xlsx')
  const shown = (await w.made.shownFor('co1', w.root))['req-1']
  assert.deepEqual(shown.items.map(i => i.kind === 'file' ? i.path : ''), ['経理/給与.xlsx'])
  assert.equal(shown.hidden, 1)
  assert.deepEqual(await w.made.open('co1', w.root, 'req-1', 'f0'), { ok: false, reason: 'not-here' })
  // The same folder asked for with another company's id: nothing named, nothing opened.
  assert.deepEqual(await w.made.shownFor('co2', w.root), {})
})

test('records: one the records tool created in a handed consultation is kept by id, once, in the cap; another consultation\'s, a bad id: nothing', async () => {
  const w = world()
  w.made.recordMade('co1', 'conv-1', 'task-0123456789ab')
  w.made.recordMade('co1', 'conv-1', 'task-0123456789ab')
  w.made.recordMade('co1', 'conv-1', '../etc')
  w.made.recordMade('co1', 'conv-other', 'task-ffffffffffff')
  assert.deepEqual(w.store.read('co1')?.state.made, [{ requestId: 'req-1', files: [], cloud: [], more: false, records: ['task-0123456789ab'] }])
  // Shown by id for the screen to name with the member's permission.
  const shown = await w.made.shownFor('co1', w.root)
  assert.deepEqual(shown['req-1']?.items, [{ id: 'rtask-0123456789ab', kind: 'record', recordId: 'task-0123456789ab', opens: 'record' }])
  // The rule itself: an id only, once; records share the cap with files and Drive puts.
  assert.equal(tomariMadeWithRecord(undefined, 'r', '見積の題名'), null)
  const one = tomariMadeWithRecord(undefined, 'r', 'task-0123456789ab')!
  assert.equal(tomariMadeWithRecord(one, 'r', 'task-0123456789ab'), null)
  const records = Array.from({ length: TOMARI_LIMITS.madePerRequest }, (_, i) => `task-${String(i).padStart(12, '0')}`)
  const full = { requestId: 'r', files: [], cloud: [], more: false, records }
  assert.equal(tomariMadeWithFile(full, 'r', 'a.md')?.more, true)
  assert.equal(tomariMadeWithFile(full, 'r', 'a.md')?.files.length, 0)
  // The file's reader holds the shared cap too.
  assert.equal(readTomariMade({ requestId: 'r', files: Array.from({ length: TOMARI_LIMITS.madePerRequest }, (_, i) => `f${i}.md`), cloud: [], more: true, records: ['task-0123456789ab'] }), null)
  // The file keeps only record ids.
  assert.equal(readTomariMade({ requestId: 'r', files: [], cloud: [], more: false, records: ['見積の題名'] }), null)
  assert.deepEqual(readTomariMade({ requestId: 'r', files: [], cloud: [], more: false, records: ['task-0123456789ab'] })?.records, ['task-0123456789ab'])
})

test('records: the chat\'s records tool tells which record a consultation made (its id), never on a failed create', async () => {
  const told: Array<[string, string, unknown]> = []
  let fail = false
  const access: RecordTurnAccess = {
    scope: 'act', memberTurn: true,
    async call(method, p) {
      if (p === '/types') return { types: coreTypeDefinitions().map(definition => ({ definition })) }
      if (p === '/plugins') return { plugins: [] }
      if (p === '/item' && method === 'POST') { if (fail) throw new Error('refused'); return { record: { id: 'task-made000001', type: 'task' } } }
      return {}
    },
    async close() {},
  }
  const deps = {
    records: { openTurnFor: async () => ({ access }) }, history: { get: () => undefined, patch: () => null }, privateFolders: { readable: () => [] }, claudeCli: {}, shellEnv: {},
    recordMade: (companyId: string, conversationId: string, recordId: unknown) => told.push([companyId, conversationId, recordId]),
  } as unknown as ChatServerConfigDeps
  const tools = await createChatServerConfig(deps).createRecordTools!({ companyId: 'co', conversationId: 'conv-1', agent: 'claude-code', actions: true, memberTurn: true })
  assert.ok(tools && !('unavailable' in tools))
  await tools.execute('records_create', { type: 'task', title: '見積を直す' })
  fail = true
  await tools.execute('records_create', { type: 'task', title: '見積を直す' }).catch(() => null)
  assert.deepEqual(told, [['co', 'conv-1', 'task-made000001']])
})
