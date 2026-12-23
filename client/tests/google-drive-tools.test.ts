/**
 * Google Drive in the consultation (`.claude/rules/google-drive.md`), the app's side.
 *
 * Guards (each mutation-checked, see the PR):
 * - picking opens only the server's Picker page in the member's browser, with the one-time pick
 *   ticket in the URL fragment; the ticket never reaches the AI's tool output, a record-token
 *   request or a log line; asking for the ticket and waiting for its result use the member's session;
 * - the app waits for the result, stops waiting (and closes the ticket) when the AI is stopped or after
 *   10 minutes, and says cancelled / failed as the server answers;
 * - without the Drive permission, the first pick opens Google's consent (features: drive only)
 *   and waits for it — nothing is picked before;
 * - the Drive tools exist only where the server says Drive is set up; drive_put only with an
 *   act token (Codex reads);
 * - drive_put reads a local file only inside the company folder (by real location), never in
 *   a private folder (the refusal never names it) or a folder left out on this computer; PDF /
 *   HTML only, content checked; the same file, folder and name always carry the same request key;
 * - only Drive ids come back as picks; a picked PDF is saved under `.personal/google-drive/`;
 * - a pasted link's files reach the ticket only as Drive ids, and only for a files pick.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import path from 'path'
import { AllowedRoots } from '../electron/allowed-roots'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { createDrivePicking, createDriveTools, drivePutRequestKey, readLocalFileForDrive, type DrivePickingDeps } from '../electron/features/google/drive'
import { recordToolProviders } from '../electron/records/tool-providers'
import type { MyGoogle } from '../shared/google'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const TOKEN = 'acb_rec_co.' + 'a'.repeat(64)
const SESSION = 'better-auth.session_token=SECRET.sig'
const TICKET = 'b'.repeat(64)
const TICKET_ID = 'ticket-1'
const FOLDER = 'fake-folder-proposals-0001'
const DOC = 'fake-doc-past-proposal-0001'
const PDF = Buffer.from('%PDF-1.7\n%%EOF\n')

interface Seen { url: string; method: string; headers: Record<string, string>; body?: string }

type PickState = Record<string, unknown>
/** What the server says while the app waits: by default once waiting, then the folder picked. */
const PICKED: PickState = { state: 'picked', picks: [{ id: FOLDER, kind: 'folder', name: '提案書', mimeType: 'application/vnd.google-apps.folder', pickedAt: 't', expiresAt: 't' }, { id: 'bad id!', kind: 'file', name: 'x', mimeType: 'x', pickedAt: 't', expiresAt: 't' }], refused: 0 }

function fakeServer(scope: 'read' | 'act', opts: { available?: boolean; pdf?: boolean; revision?: string; states?: PickState[]; ticket?: string } = {}) {
  const seen: Seen[] = []
  const states = [...(opts.states ?? [{ state: 'waiting', opened: false }, PICKED])]
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    const json = (status: number, data: unknown) => new Response(JSON.stringify({ success: true, data }), { status })
    if (url.endsWith('/me/record-tokens')) return json(201, { token: TOKEN, tokenId: 'tok-1', scope, expiresAt: 'x' })
    if (url.endsWith('/api/records-ai/types')) return json(200, { types: [] })
    if (url.endsWith('/api/records-ai/plugins')) return json(200, { plugins: [] })
    if (url.split('?')[0].endsWith('/api/records-ai/google/drive/status')) {
      return json(200, { available: opts.available ?? true, granted: true, picks: [], puts: [{ fileId: 'fake-upload-1', name: '面談報告書', mimeType: 'application/vnd.google-apps.document', folderId: FOLDER, link: 'l', revisionId: opts.revision ?? 'version:1', at: 't' }] })
    }
    if (url.endsWith('/api/records-ai/google/drive/read')) {
      return json(200, opts.pdf
        ? { file: { id: DOC, name: '手書き/メモ.pdf', mimeType: 'application/pdf', modifiedTime: null }, header: 'H', text: null, footer: 'F', truncated: false, pdfBase64: PDF.toString('base64'), instructionLike: [] }
        : { file: { id: DOC, name: '過去の提案書', mimeType: 'application/vnd.google-apps.document', modifiedTime: null }, header: '【外から】', text: '対象：営業部', footer: '【ここまで】', truncated: false, pdfBase64: null, instructionLike: [] })
    }
    if (url.endsWith('/api/records-ai/google/drive/put')) {
      return json(200, { existing: false, drivePut: { id: 'drive-put-1', state: 'done', name: 'x.pdf', mimeType: 'application/pdf', bytes: 1, sha256: 'x', folderId: FOLDER, folderName: '提案書', fileId: 'fake-upload-1', revisionId: 'rev-1', link: 'https://drive.google.com/file/d/fake-upload-1/view', createdAt: 't', finishedAt: 't', reason: null } })
    }
    if (url.endsWith('/me/google/drive/pick-tickets')) return json(200, { ticketId: TICKET_ID, ticket: opts.ticket ?? TICKET, expiresAt: 't' })
    if (url.endsWith(`/me/google/drive/pick-tickets/${TICKET_ID}`)) {
      if (init.method === 'DELETE') return json(200, { closed: true })
      return json(200, states.length > 1 ? states.shift() : states[0])
    }
    return json(404, {})
  }) as unknown as typeof globalThis.fetch
  return { fetch, seen }
}

const my = (features: MyGoogle['features']): MyGoogle => ({ available: true, reason: null, connected: true, status: 'active', googleEmail: 'sato@div.example', features, domain: 'div.example', practice: false })

function picking(server: ReturnType<typeof fakeServer>, over: Partial<DrivePickingDeps> = {}) {
  const opened: string[] = []
  const connects: string[][] = []
  const logs: string[] = []
  let features: MyGoogle['features'] = ['minutes', 'drive']
  const deps: DrivePickingDeps = {
    baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch: server.fetch,
    openBrowser: async url => { opened.push(url) },
    google: {
      status: async () => ({ success: true, data: my(features) }),
      connect: async (_c, f) => { connects.push(f); return { success: true } },
    },
    sleep: async () => { features = ['minutes', 'drive'] },
    log: { warn: (...a: unknown[]) => { logs.push(a.join(' ')) } },
    ...over,
  }
  return { p: createDrivePicking(deps), opened, connects, logs, withoutDrive: () => { features = ['minutes'] } }
}

async function tools(scope: 'read' | 'act', root: string | null, opts: { available?: boolean; pdf?: boolean; revision?: string; topicTask?: () => string | null; onlyUnder?: string | null } = {}, pick = picking(fakeServer(scope))) {
  const server = fakeServer(scope, opts)
  const api = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch: server.fetch })
  const access = await api.openTurn('co', { conversationId: 'conv-1', agent: 'claude-code', scope })
  const roots = new AllowedRoots()
  if (root) roots.add(root)
  const t = await createRecordTools(access!, undefined, {
    companyId: 'co', conversationId: 'conv-1',
    toolProviders: [a => createDriveTools(a, { picking: pick.p, companyId: 'co', companyRoot: root, local: { pathGuard: roots, notDownloaded: () => ['営業部/置いていない'], privateFolders: () => ['人事'], ...(opts.onlyUnder !== undefined ? { onlyUnder: opts.onlyUnder } : {}) }, topicTask: opts.topicTask })],
  })
  return { t: t!, seen: server.seen, pick }
}

function companyFolder(): string {
  const root = fs.realpathSync(makeTempDir('acb-drive-'))
  fs.mkdirSync(path.join(root, '営業部', '.personal'), { recursive: true })
  fs.writeFileSync(path.join(root, '営業部', 'ご提案.pdf'), PDF)
  fs.writeFileSync(path.join(root, '営業部', '.personal', 'ご提案.html'), '<p>提案</p>')
  fs.writeFileSync(path.join(root, '営業部', '偽物.pdf'), '<html>not a pdf</html>')
  fs.writeFileSync(path.join(root, '営業部', 'メモ.docx'), 'PK')
  fs.writeFileSync(path.join(root, '営業部', '.personal', '面談報告書.md'), '# 面談報告書\n')
  // A private folder's clone: a repository of its own.
  fs.mkdirSync(path.join(root, '営業部', '秘密の案件', '.git'), { recursive: true })
  fs.writeFileSync(path.join(root, '営業部', '秘密の案件', '提案.pdf'), PDF)
  fs.mkdirSync(path.join(root, '人事'), { recursive: true })
  fs.writeFileSync(path.join(root, '人事', '評価.pdf'), PDF)
  const outside = makeTempDir('acb-outside-')
  fs.writeFileSync(path.join(outside, 'secret.pdf'), PDF)
  fs.symlinkSync(path.join(outside, 'secret.pdf'), path.join(root, '営業部', 'link.pdf'))
  return root
}

test('the Drive tools exist only where Drive is set up; drive_put only with an act token', async () => {
  assert.deepEqual((await tools('act', null, { available: false })).t.specs.filter(s => s.name.startsWith('drive_')), [])
  const act = (await tools('act', null)).t.specs.map(s => s.name).filter(n => n.startsWith('drive_'))
  assert.deepEqual(act.sort(), ['drive_pick_files', 'drive_pick_folder', 'drive_picked', 'drive_put', 'drive_put_check', 'drive_read'])
  const read = (await tools('read', null)).t.specs.map(s => s.name).filter(n => n.startsWith('drive_'))
  assert.ok(!read.includes('drive_put'))
  assert.ok((await tools('act', null)).t.instructions.includes('【Google Drive】'))
})

test('picking: the browser opens only the server\'s Picker page, the ticket in the fragment; the AI sees ids and names only', async () => {
  const pick = picking(fakeServer('act'))
  const { t, seen } = await tools('act', null, {}, pick)
  const out = await t.execute('drive_pick_folder', {})
  assert.deepEqual(JSON.parse(out).picked, [{ id: FOLDER, name: '提案書', kind: 'folder', mimeType: 'application/vnd.google-apps.folder' }])
  assert.deepEqual(pick.opened, [`https://acb.example.jp/api/google-picker#t=${TICKET}`])
  // The ticket is the page's alone: not in the AI's answer, a record-token request or a log line.
  assert.ok(!out.includes(TICKET))
  for (const s of seen) assert.ok(!JSON.stringify(s).includes(TICKET))
  assert.deepEqual(pick.logs.filter(l => l.includes(TICKET)), [])
})

test('picking uses the member\'s session (not the record token) to start and to wait; the released app\'s token route is never asked', async () => {
  const server = fakeServer('act')
  const pick = picking(server)
  const r = await pick.p.pick('co', 'files')
  assert.equal(r.ok, true)
  const calls = server.seen.filter(s => s.url.includes('/me/google/drive/'))
  assert.deepEqual(calls.map(c => `${c.method} ${c.url.replace('https://acb.example.jp/api/companies/co', '')}`),
    ['POST /me/google/drive/pick-tickets', `GET /me/google/drive/pick-tickets/${TICKET_ID}`, `GET /me/google/drive/pick-tickets/${TICKET_ID}`, `DELETE /me/google/drive/pick-tickets/${TICKET_ID}`])
  for (const c of calls) {
    assert.equal(c.headers.Cookie, SESSION)
    assert.equal(c.headers.Authorization, undefined)
  }
  assert.deepEqual(JSON.parse(calls[0].body!), { mode: 'files' })
})

test('the browser never opens anything but the server\'s Picker page with a ticket of the right shape', async () => {
  for (const ticket of ['short', 'b'.repeat(64) + '#x', 'B'.repeat(64), 'https://evil.example/?' + 'b'.repeat(64)]) {
    const server = fakeServer('act', { ticket })
    const pick = picking(server)
    const r = await pick.p.pick('co', 'folder')
    assert.equal(r.ok, false, ticket)
    assert.deepEqual(pick.opened, [], ticket)
  }
  const pick = picking(fakeServer('act'), { baseUrl: () => 'file:///etc' })
  assert.equal((await pick.p.pick('co', 'folder')).ok, false)
  assert.deepEqual(pick.opened, [])
})

test('a pasted link: the ticket carries only Drive ids to show, in files mode only', async () => {
  const server = fakeServer('act')
  const pick = picking(server)
  await pick.p.pick('co', 'files', undefined, { fileIds: [DOC, 'bad id!', "x');alert(1)//", DOC] })
  await pick.p.pick('co', 'folder', undefined, { fileIds: [DOC] })
  await pick.p.pick('co', 'files', undefined, { fileIds: ['bad id!'] })
  const asked = server.seen.filter(s => s.url.endsWith('/pick-tickets')).map(s => JSON.parse(s.body!).fileIds)
  assert.deepEqual(asked, [[DOC], undefined, undefined])
})

test('waiting: cancelled in the browser, failed on the server, the AI stopped; each result acknowledged', async () => {
  const closes = (server: ReturnType<typeof fakeServer>) => server.seen.filter(s => s.method === 'DELETE' && s.url.endsWith(`/pick-tickets/${TICKET_ID}`)).length

  const cancelled = fakeServer('act', { states: [{ state: 'waiting', opened: true }, { state: 'cancelled' }] })
  const c = await picking(cancelled).p.pick('co', 'folder')
  assert.deepEqual([c.ok, !c.ok && c.reason], [false, 'cancelled'])
  assert.equal(closes(cancelled), 1)

  const failed = fakeServer('act', { states: [{ state: 'failed', error: '管理者が Google Drive のファイル選び（Picker）をまだ設定していません。' }] })
  const f = await picking(failed).p.pick('co', 'folder')
  assert.deepEqual([f.ok, !f.ok && f.reason, !f.ok && f.message], [false, 'refused', '管理者が Google Drive のファイル選び（Picker）をまだ設定していません。'])

  // The AI's turn stopped while waiting: the app stops and closes the ticket on the server.
  const stopped = fakeServer('act', { states: [{ state: 'waiting', opened: true }] })
  const ctl = new AbortController()
  let polls = 0
  const s = await picking(stopped, { sleep: async () => { if (++polls === 3) ctl.abort() } }).p.pick('co', 'folder', ctl.signal)
  assert.deepEqual([s.ok, !s.ok && s.reason], [false, 'cancelled'])
  assert.equal(closes(stopped), 1)
})

test('the AI stopped while a poll answering 「picked」 was in flight: stopped wins', async () => {
  const server = fakeServer('act', { states: [PICKED] })
  const ctl = new AbortController()
  const answerAfterStop = (async (url: string, init: RequestInit) => {
    const res = await server.fetch(url, init)
    if (url.includes('/pick-tickets/') && (init.method ?? 'GET') === 'GET') ctl.abort()
    return res
  }) as unknown as typeof globalThis.fetch
  const r = await picking({ ...server, fetch: answerAfterStop }).p.pick('co', 'folder', ctl.signal)
  assert.deepEqual([r.ok, !r.ok && r.message], [false, '止められました。'])
  assert.equal(server.seen.filter(x => x.method === 'DELETE').length, 1)
})

test('the time: the server ends the wait; a pick still being kept past ten minutes is waited for; a silent server stops at the backstop', async () => {
  const minute = (over: Partial<DrivePickingDeps>, server: ReturnType<typeof fakeServer>) => {
    let clock = 0
    return picking(server, { now: () => clock, sleep: async () => { clock += 60_000; if (clock > 30 * 60_000) throw new Error('still waiting after 30 minutes') }, ...over })
  }
  // The server said the ticket is over.
  const over = fakeServer('act', { states: [{ state: 'waiting', opened: true }, { state: 'expired' }] })
  const e = await minute({}, over).p.pick('co', 'folder')
  assert.deepEqual([e.ok, !e.ok && e.message], [false, '選ばれないまま時間が過ぎました。'])

  // The person chose at the last moment: the server is still keeping it at minutes 10 and 11, then answers it at 12.
  const late = fakeServer('act', { states: [...Array.from({ length: 9 }, () => ({ state: 'waiting', opened: true })), { state: 'waiting', opened: true, saving: true }, { state: 'waiting', opened: true, saving: true }, PICKED] })
  const r = await minute({}, late).p.pick('co', 'folder')
  assert.equal(r.ok, true)

  // A server that only ever says waiting: the backstop past its end and the grace, and the ticket closed.
  const silent = fakeServer('act', { states: [{ state: 'waiting', opened: true }] })
  const t = await minute({}, silent).p.pick('co', 'folder')
  assert.deepEqual([t.ok, !t.ok && t.message], [false, '選ばれないまま時間が過ぎました。'])
  assert.equal(silent.seen.filter(x => x.method === 'DELETE').length, 1)
  assert.ok(silent.seen.filter(x => x.method === 'GET' && x.url.endsWith(`/pick-tickets/${TICKET_ID}`)).length >= 12)
})

test('the page never took its config (the browser did not open it): the app ends after two minutes, not ten', async () => {
  const server = fakeServer('act', { states: [{ state: 'waiting', opened: false }] })
  let clock = 0
  const r = await picking(server, { now: () => clock, sleep: async () => { clock += 30_000; if (clock > 5 * 60_000) throw new Error('still waiting') } }).p.pick('co', 'folder')
  assert.deepEqual([r.ok, !r.ok && r.reason], [false, 'refused'])
  assert.match(!r.ok ? r.message : '', /開かれませんでした/)
  assert.equal(server.seen.filter(x => x.method === 'DELETE').length, 1)
})

test('a signed-out session stops at once', async () => {
  const signedOut = fakeServer('act')
  const f401 = signedOut.fetch
  const answer401 = (async (url: string, init: RequestInit) => url.includes('/pick-tickets/') && (init.method ?? 'GET') === 'GET' ? new Response('{}', { status: 401 }) : f401(url, init)) as unknown as typeof globalThis.fetch
  let polls = 0
  const s = await picking({ ...signedOut, fetch: answer401 }, { sleep: async () => { if (++polls > 3) throw new Error('kept waiting after a 401') } }).p.pick('co', 'folder')
  assert.deepEqual([s.ok, !s.ok && s.reason], [false, 'refused'])
})

test('a stalled request never holds the wait: the AI stopped while the server does not answer ends the pick', { timeout: 10_000 }, async () => {
  const server = fakeServer('act')
  const stalled = (async (url: string, init: RequestInit) => {
    if (url.includes('/pick-tickets/') && (init.method ?? 'GET') === 'GET') {
      return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    }
    return server.fetch(url, init)
  }) as unknown as typeof globalThis.fetch
  const ctl = new AbortController()
  const r = await picking({ ...server, fetch: stalled }, { requestTimeoutMs: 60_000, sleep: async () => { setTimeout(() => ctl.abort(), 5) } }).p.pick('co', 'folder', ctl.signal)
  assert.deepEqual([r.ok, !r.ok && r.reason], [false, 'cancelled'])
  assert.equal(server.seen.filter(x => x.method === 'DELETE').length, 1)

  // Without a stop, one stalled request ends at its own limit and the wait goes on to the server's answer.
  const later = fakeServer('act', { states: [PICKED] })
  let first = true
  const once = (async (url: string, init: RequestInit) => {
    if (first && url.includes('/pick-tickets/') && (init.method ?? 'GET') === 'GET') {
      first = false
      return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    }
    return later.fetch(url, init)
  }) as unknown as typeof globalThis.fetch
  // (A request's own limit is an unref'd timer: hold the loop open meanwhile, as the app's window does.)
  const hold = setInterval(() => {}, 1000)
  const ok = await picking({ ...later, fetch: once }, { requestTimeoutMs: 20 }).p.pick('co', 'folder').finally(() => clearInterval(hold))
  assert.equal(ok.ok, true)
})

test('the AI stopped while waiting for Google\'s consent: no ticket asked, no browser page opened', async () => {
  // Stopped before the consent arrived.
  const before = fakeServer('act')
  const ctl = new AbortController()
  const p1 = picking(before, { sleep: async () => { ctl.abort() } })
  p1.withoutDrive()
  const r1 = await p1.p.pick('co', 'folder', ctl.signal)
  assert.deepEqual([r1.ok, !r1.ok && r1.reason], [false, 'cancelled'])
  // Stopped at the moment the consent arrived: the stop still wins.
  const same = fakeServer('act')
  const ctl2 = new AbortController()
  let granted = false
  const p3 = picking(same, {
    google: { status: async () => ({ success: true, data: my(granted ? ['minutes', 'drive'] : ['minutes']) }), connect: async () => ({ success: true }) },
    sleep: async () => { granted = true; ctl2.abort() },
  })
  const r2 = await p3.p.pick('co', 'folder', ctl2.signal)
  assert.deepEqual([r2.ok, !r2.ok && r2.reason], [false, 'cancelled'])
  for (const [server, pick] of [[before, p1], [same, p3]] as const) {
    assert.deepEqual(server.seen.filter(x => x.url.includes('/pick-tickets')), [])
    assert.deepEqual(pick.opened, [])
  }
})

test('without the Drive permission: Google\'s consent first (drive only), then the Picker', async () => {
  const server = fakeServer('act')
  const pick = picking(server)
  pick.withoutDrive()
  const r = await pick.p.pick('co', 'folder')
  assert.equal(r.ok, true)
  assert.deepEqual(pick.connects, [['drive']])
  // Declined: nothing is picked and the Picker never opens.
  const declined = picking(fakeServer('act'), { sleep: async () => {}, consentWaitMs: 0 })
  declined.withoutDrive()
  const no = await declined.p.pick('co', 'folder')
  assert.equal(no.ok, false)
  assert.deepEqual(declined.opened, [])
})

test('drive_read: outside text; a picked PDF saved under .personal/google-drive/', async () => {
  const root = companyFolder()
  const text = await (await tools('read', root)).t.execute('drive_read', { fileId: DOC })
  assert.ok(text.startsWith('【外から】\n対象：営業部\n【ここまで】'))
  const pdf = JSON.parse(await (await tools('read', root, { pdf: true })).t.execute('drive_read', { fileId: DOC }))
  assert.match(pdf.savedPdf, /^\.personal\/google-drive\/fake-doc-past-pr-手書き_メモ\.pdf$/)
  assert.ok(fs.readFileSync(path.join(root, pdf.savedPdf)).equals(PDF))
  // The AI is told it reads back what its drive_put made by that fileId, without asking the member to pick it (owner
  // decision 2026-11-13), and that HTML is only text.
  const specs = (await tools('read', root)).t.specs
  const d = specs.find(s => s.name === 'drive_read')!.description
  assert.match(d, /drive_put で置いたファイルを読む（置いたファイルは、置いたときの fileId か drive_picked の putFiles の fileId で、選んでもらわずに読める/)
  assert.match(d, /one drive_put made \(by the fileId the put returned or drive_picked's putFiles — no pick needed; never a file someone else put\)/)
  assert.match(d, /HTML is only text, never opened or run/)
  assert.match(specs.find(s => s.name === 'drive_picked')!.description, /putFiles: drive_read reads them back/)
})

test('drive_put: only a PDF / HTML / Markdown / text inside the company folder, never a private or left-out folder', async () => {
  const root = companyFolder()
  const { t, seen } = await tools('act', root)
  const put = async (p: string) => JSON.parse(await t.execute('drive_put', { path: p, folderId: FOLDER }))
  const refusals: Record<string, string> = {
    '../outside.pdf': '会社フォルダの中',
    '/etc/hosts': '会社フォルダの中',
    '営業部/link.pdf': 'リンク',
    '営業部/秘密の案件/提案.pdf': '限られた人だけ',
    '人事/評価.pdf': '限られた人だけ',
    '営業部/置いていない/x.pdf': 'ダウンロードしていない',
    '営業部/偽物.pdf': 'PDF ではない',
    '営業部/メモ.docx': 'PDF・HTML・Markdown',
    '.git/config': '置けません',
  }
  for (const [p, words] of Object.entries(refusals)) {
    const r = await put(p)
    assert.ok(typeof r.error === 'string' && r.error.includes(words), `${p}: ${JSON.stringify(r)}`)
    assert.ok(!r.error.includes('秘密の案件') && !r.error.includes('人事'), `${p}: names the folder`)
  }
  assert.equal(seen.filter(s => s.url.endsWith('/google/drive/put')).length, 0)
  const ok = await put('営業部/ご提案.pdf')
  assert.equal(ok.state, 'done')
  assert.equal(ok.link, 'https://drive.google.com/file/d/fake-upload-1/view')
  const html = await put('営業部/.personal/ご提案.html')
  assert.equal(html.state, 'done')
  const sent = seen.filter(s => s.url.endsWith('/google/drive/put')).map(s => JSON.parse(s.body!))
  assert.equal(sent[0].kind, 'pdf')
  assert.equal(sent[0].name, 'ご提案.pdf')
  assert.equal(Buffer.from(sent[0].contentBase64, 'base64').equals(PDF), true)
  assert.equal(sent[0].requestKey, drivePutRequestKey(FOLDER, 'ご提案.pdf', sent[0].sha256))
  assert.equal(sent[1].kind, 'html')
  // The record token, never the session.
  for (const s of seen.filter(x => x.url.includes('/records-ai/'))) assert.equal(s.headers.Cookie, undefined)
})

test('drive_put names the consultation\'s やること (the app\'s topic, read at each put) so the server links the file; never one the AI chose', async () => {
  const root = companyFolder()
  let topic: string | null = 'task-0123456789abcdef'
  const { t, seen } = await tools('act', root, { topicTask: () => topic })
  const sent = () => seen.filter(s => s.url.endsWith('/google/drive/put')).map(s => JSON.parse(s.body!))
  await t.execute('drive_put', { path: '営業部/ご提案.pdf', folderId: FOLDER })
  assert.equal(sent()[0].recordId, 'task-0123456789abcdef')
  // The topic taken off (or none): nothing named, the put as before.
  topic = null
  await t.execute('drive_put', { path: '営業部/ご提案.pdf', folderId: FOLDER })
  assert.equal('recordId' in sent()[1], false)
  // The AI cannot name a record itself.
  const forged = JSON.parse(await t.execute('drive_put', { path: '営業部/ご提案.pdf', folderId: FOLDER, recordId: 'task-ffffffffffffffff' }))
  assert.ok(typeof forged.error === 'string')
  assert.equal(sent().length, 2)
})

test('drive_put: Markdown a Google document unless as: file keeps it a .md file; text as is, never converted; HTML when asked; a PDF never converted; updateFileId passed on; its words say when a file is new', async () => {
  const root = companyFolder()
  const { t, seen } = await tools('act', root)
  const sent = () => seen.filter(s => s.url.endsWith('/google/drive/put')).map(s => JSON.parse(s.body!))
  await t.execute('drive_put', { path: '営業部/.personal/面談報告書.md', folderId: FOLDER })
  assert.deepEqual([sent()[0].kind, sent()[0].as, sent()[0].name], ['markdown', 'google_doc', '面談報告書'])
  assert.equal(sent()[0].requestKey, drivePutRequestKey(FOLDER, '面談報告書', sent()[0].sha256, { as: 'google_doc' }))
  await t.execute('drive_put', { path: '営業部/.personal/ご提案.html', folderId: FOLDER, as: 'google_doc' })
  assert.deepEqual([sent()[1].kind, sent()[1].as, sent()[1].name], ['html', 'google_doc', 'ご提案'])
  const pdfDoc = JSON.parse(await t.execute('drive_put', { path: '営業部/ご提案.pdf', folderId: FOLDER, as: 'google_doc' }))
  assert.ok(typeof pdfDoc.error === 'string')
  assert.equal(sent().length, 2)
  // Markdown kept a .md file (material for an AI or a Skill): its name and kind as they are, no conversion asked, the
  // key a plain file's; a link in it is no reason to refuse (a file is not rendered by Drive).
  fs.writeFileSync(path.join(root, '営業部', '.personal', 'AIに読ませる.md'), '# 資料\nhttps://example.com/ref\n![図](https://example.com/x.png)\n')
  const md = JSON.parse(await t.execute('drive_put', { path: '営業部/.personal/AIに読ませる.md', folderId: FOLDER, as: 'file' }))
  assert.equal(md.state, 'done')
  assert.deepEqual([sent()[2].kind, 'as' in sent()[2], sent()[2].name], ['markdown', false, 'AIに読ませる.md'])
  assert.equal(sent()[2].requestKey, drivePutRequestKey(FOLDER, 'AIに読ませる.md', sent()[2].sha256))
  // Plain text: a .txt file as is; never a Google document.
  fs.writeFileSync(path.join(root, '営業部', '.personal', 'メモ.txt'), 'メモ\n')
  await t.execute('drive_put', { path: '営業部/.personal/メモ.txt', folderId: FOLDER })
  assert.deepEqual([sent()[3].kind, 'as' in sent()[3], sent()[3].name], ['text', false, 'メモ.txt'])
  assert.ok(typeof JSON.parse(await t.execute('drive_put', { path: '営業部/.personal/メモ.txt', folderId: FOLDER, as: 'google_doc' })).error === 'string')
  fs.writeFileSync(path.join(root, '営業部', '.personal', '壊れた.txt'), Buffer.from([0x41, 0x00, 0x42]))
  assert.match(JSON.parse(await t.execute('drive_put', { path: '営業部/.personal/壊れた.txt', folderId: FOLDER })).error, /テキスト ではない/)
  // JSON (owner request 2026-11-14): a .json file as is; never a Google document; a broken one is not sent.
  fs.writeFileSync(path.join(root, '営業部', '.personal', '就活_asis.json'), '{"rev": 2}\n')
  fs.writeFileSync(path.join(root, '営業部', '.personal', '書きかけ.json'), '{"rev": 2,')
  assert.match(JSON.parse(await t.execute('drive_put', { path: '営業部/.personal/書きかけ.json', folderId: FOLDER })).error, /JSON として正しくない/)
  assert.match(JSON.parse(await t.execute('drive_put', { path: '営業部/.personal/就活_asis.json', folderId: FOLDER, as: 'google_doc' })).error, /JSON（\.json） は Google ドキュメントにできません/)
  assert.equal(sent().length, 4)
  const descr = t.specs.find(s => s.name === 'drive_put')!.description
  // The AI is told .md can be kept as it is, and when (the member asks, or material for an AI / a Skill).
  assert.match(descr, /AI や Skill にあとで読ませる資料のときは as: file で \.md ファイルのまま/)
  assert.match(descr, /pass as: file to keep it a \.md file/)
  // Overwriting: the fileId goes as updateFileId, and the key is another one than a new file's.
  const upd = JSON.parse(await t.execute('drive_put', { path: '営業部/.personal/面談報告書.md', folderId: FOLDER, updateFileId: 'fake-upload-1' }))
  assert.equal(sent()[4].updateFileId, 'fake-upload-1')
  assert.notEqual(sent()[4].requestKey, sent()[0].requestKey)
  assert.equal(upd.state, 'done')
  await t.execute('drive_put', { path: '営業部/.personal/就活_asis.json', folderId: FOLDER })
  assert.deepEqual([sent()[5].kind, 'as' in sent()[5], sent()[5].name], ['json', false, '就活_asis.json'])
  assert.equal(JSON.parse(await t.execute('drive_put', { path: '営業部/ご提案.pdf', folderId: FOLDER, updateFileId: '../x' })).error, '入力が正しくありません。')
  // The description is honest about when a new file is made (the 11/10 incident) and how to update one.
  const d = t.specs.find(s => s.name === 'drive_put')!.description
  assert.match(d, /updateFileId を渡さないと、いつも新しいファイルを作る/)
  assert.match(d, /without it a NEW file is always made/)
  assert.doesNotMatch(d, /cannot be overwritten/)
  // drive_picked lists what may be updated.
  const picked = JSON.parse(await t.execute('drive_picked', {}))
  assert.deepEqual(picked.putFiles.map((f: { fileId: string }) => f.fileId), ['fake-upload-1'])
})

test('a scheduled job\'s run: drive_put reads only from its own deliverable area, by name and by real location', async () => {
  const root = companyFolder()
  const area = path.join(root, '営業部', '.personal', 'reports')
  fs.mkdirSync(area, { recursive: true })
  fs.writeFileSync(path.join(area, '報告.md'), '# 報告\n')
  fs.symlinkSync(path.join(root, '営業部', 'ご提案.pdf'), path.join(area, 'link.pdf'))
  const { t, seen } = await tools('act', root, { onlyUnder: '営業部/.personal/reports' })
  const put = async (p: string) => JSON.parse(await t.execute('drive_put', { path: p, folderId: FOLDER }))
  for (const p of ['営業部/ご提案.pdf', '人事/評価.pdf', '営業部/.personal/ご提案.html', '営業部/.personal/reports', '営業部/.personal/reports/link.pdf']) {
    const r = await put(p)
    assert.ok(typeof r.error === 'string', `${p}: ${JSON.stringify(r)}`)
  }
  assert.match((await put('営業部/ご提案.pdf')).error, /この仕事の保存場所/)
  assert.equal(seen.filter(s => s.url.endsWith('/google/drive/put')).length, 0)
  assert.equal((await put('営業部/.personal/reports/報告.md')).state, 'done')
  // No area at all (a job that saves nothing): nothing may be put.
  const none = await tools('act', root, { onlyUnder: null })
  assert.ok(typeof JSON.parse(await none.t.execute('drive_put', { path: '営業部/.personal/reports/報告.md', folderId: FOLDER })).error === 'string')
})

test('the tool providers give a job run\'s consultation its area (main\'s held run), and nothing else that limit', async () => {
  const root = companyFolder()
  const area = path.join(root, '営業部', '.personal', 'reports')
  fs.mkdirSync(area, { recursive: true })
  fs.writeFileSync(path.join(area, '報告.md'), '# 報告\n')
  const server = fakeServer('act')
  const api = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch: server.fetch })
  const access = await api.openTurn('co', { conversationId: 'conv-job', agent: 'claude-code', scope: 'act' })
  const roots = new AllowedRoots()
  roots.add(root)
  const pick = picking(server)
  const make = (conversationId: string) => createRecordTools(access!, undefined, {
    companyId: 'co', conversationId,
    toolProviders: recordToolProviders({
      drivePicking: pick.p, paths: roots, privateFolders: { readable: () => [] },
      jobWriteArea: c => (c === 'conv-job' ? { place: '営業部', folder: 'reports', reads: [] } : null),
      // A job whose grant puts into a Drive folder (jobs.md "A deliverable place outside").
      jobDelivery: c => (c === 'conv-job' ? { connector: 'google' } : null),
    }, { companyId: 'co', companyRoot: root, conversationId }),
  })
  const job = (await make('conv-job'))!
  assert.match(JSON.parse(await job.execute('drive_put', { path: '営業部/ご提案.pdf', folderId: FOLDER })).error, /この仕事の保存場所/)
  assert.equal(JSON.parse(await job.execute('drive_put', { path: '営業部/.personal/reports/報告.md', folderId: FOLDER })).state, 'done')
  // Any other consultation: the company folder as before.
  const plain = (await make('conv-other'))!
  assert.equal(JSON.parse(await plain.execute('drive_put', { path: '営業部/ご提案.pdf', folderId: FOLDER })).state, 'done')
  // A run-bound token whose job area is not known: nothing at all (never the whole company folder).
  const bound = (await createRecordTools(access!, undefined, {
    companyId: 'co', conversationId: 'conv-bound',
    toolProviders: recordToolProviders({ drivePicking: pick.p, paths: roots, privateFolders: { readable: () => [] }, jobWriteArea: () => null, runBound: () => true }, { companyId: 'co', companyRoot: root, conversationId: 'conv-bound' }),
  }))!
  assert.match(JSON.parse(await bound.execute('drive_put', { path: '営業部/.personal/reports/報告.md', folderId: FOLDER })).error, /この仕事の保存場所/)
})

test('an update names the revision it replaces: a later update of the same content is another request', async () => {
  const root = companyFolder()
  const a = await tools('act', root, { revision: 'version:1' })
  await a.t.execute('drive_put', { path: '営業部/.personal/面談報告書.md', folderId: FOLDER, updateFileId: 'fake-upload-1' })
  const b = await tools('act', root, { revision: 'version:2' })
  await b.t.execute('drive_put', { path: '営業部/.personal/面談報告書.md', folderId: FOLDER, updateFileId: 'fake-upload-1' })
  const key = (s: typeof a.seen) => JSON.parse(s.filter(x => x.url.endsWith('/google/drive/put'))[0].body!).requestKey
  assert.notEqual(key(a.seen), key(b.seen))
  // A file the status does not list as one the member's puts made: not sent at all.
  const unknown = JSON.parse(await a.t.execute('drive_put', { path: '営業部/.personal/面談報告書.md', folderId: FOLDER, updateFileId: 'fake-upload-unknown-1' }))
  assert.match(unknown.error, /putFiles/)
  // A document that would fetch from outside: refused here already.
  fs.writeFileSync(path.join(root, '営業部', '.personal', '外.md'), '![x](https://evil.example/x.png)\n')
  assert.match(JSON.parse(await a.t.execute('drive_put', { path: '営業部/.personal/外.md', folderId: FOLDER })).error, /外を読み込むかもしれない部分/)
})

test('the same file, folder and name → the same request key; anything else → another', () => {
  const a = drivePutRequestKey(FOLDER, 'ご提案.pdf', 'a'.repeat(64))
  // A plain new file keeps the key it always had (a repeat across an update of the app is still the same put).
  assert.equal(a, drivePutRequestKey(FOLDER, 'ご提案.pdf', 'a'.repeat(64), { as: 'file' }))
  assert.notEqual(a, drivePutRequestKey(FOLDER, 'ご提案.pdf', 'a'.repeat(64), { as: 'google_doc' }))
  assert.notEqual(a, drivePutRequestKey(FOLDER, 'ご提案.pdf', 'a'.repeat(64), { updateFileId: 'fake-upload-1' }))
  assert.equal(a, drivePutRequestKey(FOLDER, 'ご提案.pdf'.normalize('NFD'), 'a'.repeat(64)))
  assert.notEqual(a, drivePutRequestKey(FOLDER, 'ご提案.pdf', 'b'.repeat(64)))
  assert.notEqual(a, drivePutRequestKey('fake-folder-other-0001', 'ご提案.pdf', 'a'.repeat(64)))
  assert.notEqual(a, drivePutRequestKey(FOLDER, 'ご提案2.pdf', 'a'.repeat(64)))
})

test('a local file check on its own: a missing file, a folder', () => {
  const root = companyFolder()
  const roots = new AllowedRoots()
  roots.add(root)
  const deps = { pathGuard: roots, notDownloaded: () => [], privateFolders: () => undefined }
  assert.ok('error' in readLocalFileForDrive('営業部/無い.pdf', root, deps))
  assert.ok('error' in readLocalFileForDrive('営業部', root, deps))
  const ok = readLocalFileForDrive(path.join(root, '営業部', 'ご提案.pdf'), root, deps)
  assert.ok('bytes' in ok && ok.kind === 'pdf' && ok.name === 'ご提案.pdf')
})

test('a copy to attach comes with the member\'s session, its bytes decoded; the server\'s refusals become the browser feature\'s plain reasons', async () => {
  const answers: Array<[number, unknown]> = []
  const seen: Array<{ url: string; body: string; cookie: string }> = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, body: String(init.body), cookie: String((init.headers as Record<string, string>).Cookie) })
    const [status, body] = answers.shift()!
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof globalThis.fetch
  const { p } = picking({ fetch, seen: [] } as never, { fetch })
  answers.push([200, { data: { name: '見積.pdf', mimeType: 'application/pdf', modifiedTime: null, sha256: 'a'.repeat(64), bytesBase64: PDF.toString('base64'), from: 'Google Drive' } }])
  const ok = await p.attachCopy('co', DOC)
  assert.ok(ok.ok)
  assert.deepEqual(Buffer.from(ok.copy.bytes), PDF)
  assert.equal(ok.copy.from, 'Google Drive')
  assert.equal(seen[0].url, 'https://acb.example.jp/api/companies/co/me/google/drive/attach-copy')
  assert.equal(seen[0].body, JSON.stringify({ fileId: DOC }))
  assert.equal(seen[0].cookie, SESSION)
  for (const [code, why] of [['DRIVE_NOT_PICKED', 'not-picked'], ['DRIVE_ATTACH_BUSY', 'busy'], ['DRIVE_TYPE_NOT_ATTACHABLE', 'not-attachable'], ['DRIVE_NO_ACCESS', 'gone'], ['ACB_STOPPED', 'stopped'], ['DRIVE_FILE_TOO_LARGE', 'too-large'], ['DRIVE_FILE_CHANGED', 'moved'], ['GOOGLE_CONSENT_NEEDED', 'unavailable'], ['GOOGLE_UNAVAILABLE', 'failed'], ['SOMETHING_NEW', 'failed']] as const) {
    answers.push([403, { error: 'x', code }])
    assert.deepEqual(await p.attachCopy('co', DOC), { ok: false, why }, code)
  }
  // A server from before the route: told as such, not as a passing fault.
  for (const body of [{ error: 'Not found', code: 'NOT_FOUND' }, { error: 'Not found' }]) {
    answers.push([404, body])
    assert.deepEqual(await p.attachCopy('co', DOC), { ok: false, why: 'not-supported' })
  }
  // An answer without its bytes: not a copy.
  answers.push([200, { data: { name: '見積.pdf' } }])
  assert.deepEqual(await p.attachCopy('co', DOC), { ok: false, why: 'failed' })
  // The origin and the listed names are passed on as given (an older server sends neither).
  answers.push([200, { data: { name: '見積.pdf', mimeType: 'application/pdf', modifiedTime: null, sha256: 'a'.repeat(64), bytesBase64: PDF.toString('base64'), from: 'Google Drive', origin: 'private', knownNames: ['2026/12 見積'] } }])
  const withOrigin = await p.attachCopy('co', DOC)
  assert.ok(withOrigin.ok && withOrigin.copy.origin === 'private' && withOrigin.copy.knownNames[0] === '2026/12 見積')
})

test('a copy to attach has its own time limit (not a short request\'s), and a stop is told as a stop', async () => {
  // A server that never answers (a timer keeps the test alive, as a pending socket would).
  const hang = (async (_url: string, init: RequestInit) => new Promise((_, reject) => {
    const alive = setTimeout(() => reject(new Error('never')), 10_000)
    init.signal?.addEventListener('abort', () => { clearTimeout(alive); reject(new Error('aborted')) })
  })) as unknown as typeof globalThis.fetch
  const { p } = picking({ fetch: hang, seen: [] } as never, { fetch: hang, requestTimeoutMs: 5, attachCopyTimeoutMs: 60 })
  const began = Date.now()
  assert.deepEqual(await p.attachCopy('co', DOC), { ok: false, why: 'copy-offline' })
  assert.ok(Date.now() - began >= 50, 'not cut at the short request limit')
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 5)
  assert.deepEqual(await p.attachCopy('co', DOC, stop.signal), { ok: false, why: 'cancelled' })
})

test('files picked to attach to a browser write may be any type: the picker is asked for the link purpose', async () => {
  const asked: unknown[] = []
  const pick = picking(fakeServer('act'))
  pick.p.pick = (async (_c: string, _m: string, _s: unknown, o: unknown) => { asked.push(o); return { ok: false, reason: 'cancelled' } }) as never
  const { t } = await tools('act', null, {}, pick)
  await t.execute('drive_pick_files', { forAttach: true })
  await t.execute('drive_pick_files', {})
  assert.deepEqual(asked, [{ purpose: 'link' }, {}])
})
