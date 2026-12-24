/**
 * The line on a mail's card about a file from a folder only some members read.
 *
 * Guards:
 * - main decides it from where the file is and the private folders the server lists now (the AI says nothing about it);
 * - what cannot be told is said as such (`unknown`), never passed as an ordinary file;
 * - the server is told only `private` / `unknown`: no folder's name leaves this PC;
 * - an HTML document goes up as its PDF with the document's own mark; what it was made from stays on this PC, and
 *   stopping the consultation reaches the printing;
 * - bytes already on the draft without the mark are sent up again when they now carry one.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { originOfFile } from '../electron/private-origin'
import type { PdfOfDocument } from '../electron/records/mail-attachments'
import { createRecordsApi } from '../electron/records/api'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { createWorkingFolders } from '../electron/services/working-folders'
import { readMailDraft } from '../shared/outbound-mail'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const MAIL = 'outbound_message-0123456789abcdef'
const PDF = Buffer.from('%PDF-1.7\nproposal\n%%EOF\n')
const SHA = createHash('sha256').update(PDF).digest('hex')

function company() {
  const root = makeTempDir('acb-mail-origin-')
  const write = (rel: string, bytes: Uint8Array | string = PDF) => {
    const abs = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, bytes)
    return rel
  }
  return { root, write, done: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('a file is from a private folder by its place, a link\'s real place or the folder\'s own copy; what cannot be told is unknown', () => {
  const c = company()
  try {
    const inside = c.write('営業部/契約書/.personal/提案書/a.pdf')
    const beside = c.write('営業部/契約書の写し/a.pdf')
    const privates = ['営業部/契約書']
    assert.equal(originOfFile(c.root, inside, privates), 'private')
    assert.equal(originOfFile(c.root, beside, privates), undefined)
    fs.symlinkSync(path.join(c.root, '営業部/契約書/.personal/提案書'), path.join(c.root, '営業部/近道'))
    assert.equal(originOfFile(c.root, '営業部/近道/a.pdf', privates), 'private')
    // The server could not be asked: said so, unless the copy on this PC already tells.
    assert.equal(originOfFile(c.root, beside, null), 'unknown')
    const taken = c.write('人事部/評価/a.pdf')
    c.write('人事部/評価/.git/config', '[remote "origin"]\n\turl = https://acb.example.jp/git/scopes/s1.git\n')
    assert.equal(originOfFile(c.root, taken, null), 'private')
    assert.equal(originOfFile(c.root, taken, []), 'private')
    // The backup history may hold copies of private folders' files.
    assert.equal(originOfFile(c.root, c.write('.backups/1/a.pdf'), []), 'unknown')
  } finally { c.done() }
})

async function chat(root: string, o: { privates?: string[] | undefined; asked?: () => void; workingFolder?: boolean; attached?: unknown[]; docPdf?: PdfOfDocument; noted?: unknown[][]; signal?: AbortSignal }) {
  const uploads: Array<Record<string, unknown>> = []
  let current: Record<string, unknown> = {
    id: MAIL, state: 'draft', version: 1, hash: `sha256:${'b'.repeat(64)}`, channel: 'email', interactionId: null, from: 'sato@div.example',
    to: [{ ref: `r${'1'.repeat(24)}`, email: 'suzuki@a-corp.example', name: '鈴木', source: 'hubspot', firstTime: false }], cc: [],
    subject: 's', body: 'b', bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: 'deal-0123456789', sentAt: null,
    providerMessageId: null, lastChangedBy: 'ai', updatedAt: 't', attachments: o.attached ?? [],
  }
  const fetch = (async (url: string, init: RequestInit) => {
    const json = (status: number, data: unknown) => new Response(JSON.stringify({ success: true, data }), { status })
    if (url.endsWith('/me/record-tokens')) return json(201, { token: `acb_rec_co.${'a'.repeat(64)}`, tokenId: 'tok-1', scope: 'act', expiresAt: 'x' })
    if (url.endsWith('/types')) return json(200, { types: [{ definition: { name: 'outbound_message', storage: 'server', actions: {}, fields: {} } }] })
    if (url.endsWith('/plugins')) return json(200, { plugins: [] })
    if (url.endsWith('/attachments') && init.method === 'POST') {
      uploads.push(JSON.parse(String(init.body)))
      current = { ...current, version: (current.version as number) + 1 }
    }
    return json(200, { draft: current })
  }) as unknown as typeof globalThis.fetch
  const api = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch })
  const workingFolders = createWorkingFolders()
  if (o.workingFolder) workingFolders.add(root)
  const deps = {
    workingFolders, records: { openTurnFor: async () => ({ access: await api.openTurn('co', { conversationId: 'c', agent: 'claude-code', scope: 'act' }) }) },
    history: { get: () => null }, claudeCli: {}, config: { load: () => ({}) }, shellEnv: { env: () => ({}) }, chatHistory: { changed: () => {} },
    docPdf: o.docPdf ?? (async () => { throw new Error('no document here') }), madePdfs: { note: (...args: unknown[]) => { o.noted?.push(args) } },
    privateFolders: { readableFresh: async () => { o.asked?.(); return o.privates } },
  } as unknown as ChatServerConfigDeps
  const made = await createChatServerConfig(deps).createRecordTools!({ companyId: 'co', companyRoot: root, conversationId: 'c', agent: 'claude-code', actions: true, memberTurn: true } as never, o.signal)
  assert.ok(made && 'execute' in made, JSON.stringify(made))
  const attach = async (...paths: string[]) => JSON.parse(await made.execute('mail_draft_update', { id: MAIL, expectedVersion: 1, attachments: paths.map(p => ({ path: p })) })) as Record<string, unknown>
  return { attach, uploads }
}

test('the chat tells the server only `private` or `unknown` with the file, asked at that moment; a shared folder\'s file carries nothing', async () => {
  const c = company()
  try {
    const secret = c.write('営業部/契約書/a.pdf')
    const open = c.write('営業部/a.pdf')
    let asked = 0
    const first = await chat(c.root, { privates: ['営業部/契約書'], asked: () => { asked++ } })
    await first.attach(secret)
    assert.equal(asked, 1)
    assert.deepEqual(first.uploads, [{ expectedVersion: 1, name: 'a.pdf', contentBase64: PDF.toString('base64'), origin: 'private' }])
    const plain = await chat(c.root, { privates: ['営業部/契約書'] })
    await plain.attach(open)
    assert.deepEqual(plain.uploads.map(u => 'origin' in u), [false])
    const offline = await chat(c.root, { privates: undefined })
    await offline.attach(open)
    assert.deepEqual(offline.uploads.map(u => u.origin), ['unknown'])
    // The same bytes named from both places: the careful one is said.
    const both = await chat(c.root, { privates: ['営業部/契約書'] })
    await both.attach(open, secret)
    assert.deepEqual(both.uploads.map(u => u.origin), ['private'])
    // A member's own working folder holds no private folder: nothing to ask.
    const own = await chat(c.root, { privates: undefined, workingFolder: true })
    await own.attach(open)
    assert.deepEqual(own.uploads.map(u => 'origin' in u), [false])
  } finally { c.done() }
})

test('an HTML document goes up as its PDF with the document\'s mark, and what it was made from is kept here only', async () => {
  const c = company()
  try {
    const secret = c.write('営業部/契約書/提案書.html', '<p>x</p>')
    const stop = new AbortController()
    const noted: unknown[][] = []
    let printing: AbortSignal | undefined
    const parts = { '提案書.html': 'a'.repeat(64) }
    const t = await chat(c.root, { privates: ['営業部/契約書'], noted, signal: stop.signal, docPdf: async (_file, signal) => { printing = signal; return { ok: true, name: '提案書.pdf', bytes: PDF, parts, unfilled: 0 } } })
    assert.equal('attachmentUnfilled' in await t.attach(secret), false)
    assert.deepEqual(t.uploads, [{ expectedVersion: 1, name: '提案書.pdf', contentBase64: PDF.toString('base64'), origin: 'private' }])
    assert.deepEqual(noted, [['co', SHA, { file: path.join(c.root, secret), parts }]])
    stop.abort()
    assert.equal(printing?.aborted, true)
  } finally { c.done() }
})

test('the AI is told that the document it attached still shows 「要確認」; the server is not', async () => {
  const c = company()
  try {
    const page = c.write('営業部/提案書.html', '<p>x</p>')
    const t = await chat(c.root, { privates: [], docPdf: async () => ({ ok: true, name: '提案書.pdf', bytes: PDF, parts: {}, unfilled: 6 }) })
    assert.match(String((await t.attach(page)).attachmentUnfilled), /提案書\.pdf（6）/)
    assert.deepEqual(t.uploads, [{ expectedVersion: 1, name: '提案書.pdf', contentBase64: PDF.toString('base64') }])
  } finally { c.done() }
})

test('a link moved elsewhere while the server is asked: the mark is about the very bytes that go up', async () => {
  const c = company()
  try {
    c.write('営業部/契約書/a.pdf', Buffer.from('%PDF-1.7\nsecret\n%%EOF\n'))
    c.write('営業部/配布/a.pdf')
    const link = path.join(c.root, '営業部/近道')
    fs.symlinkSync(path.join(c.root, '営業部/契約書'), link)
    const t = await chat(c.root, { privates: ['営業部/契約書'], asked: () => { fs.unlinkSync(link); fs.symlinkSync(path.join(c.root, '営業部/配布'), link) } })
    await t.attach('営業部/近道/a.pdf')
    const secret = Buffer.from(String(t.uploads[0].contentBase64), 'base64').toString().includes('secret')
    assert.equal(t.uploads[0].origin === 'private', secret)
  } finally { c.done() }
})

test('a file already on the draft without the mark is sent up again when it now carries one, and not when it says the same', async () => {
  const c = company()
  try {
    const secret = c.write('営業部/契約書/a.pdf')
    const on = { name: 'a.pdf', size: PDF.byteLength, sha256: SHA, bytesDeleted: false }
    const unmarked = await chat(c.root, { privates: ['営業部/契約書'], attached: [on] })
    await unmarked.attach(secret)
    assert.deepEqual(unmarked.uploads.map(u => u.origin), ['private'])
    const marked = await chat(c.root, { privates: ['営業部/契約書'], attached: [{ ...on, origin: 'private' }] })
    await marked.attach(secret)
    assert.deepEqual(marked.uploads, [])
  } finally { c.done() }
})

test('the card reads the mark, and one it does not know as 「確かめられませんでした」, never as nothing', () => {
  const read = (origin?: unknown) => readMailDraft({
    id: MAIL, state: 'draft', version: 1, hash: `sha256:${'b'.repeat(64)}`, channel: 'email', interactionId: null, from: 'sato@div.example', to: [], cc: [], subject: 's', body: 'b',
    bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: null, sentAt: null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: 't',
    attachments: [{ name: 'a.pdf', size: 3, sha256: SHA, bytesDeleted: false, ...(origin === undefined ? {} : { origin }) }],
  })?.attachments?.[0].origin
  assert.deepEqual([read(), read('private'), read('unknown'), read('later')], [undefined, 'private', 'unknown', 'unknown'])
})
