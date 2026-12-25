/**
 * PDFs attached to a mail draft in the app (`.claude/rules/outbound-mail.md` "Attachments").
 *
 * Guards:
 * - main reads a file the AI names only inside the consultation's company folder: `..`, an absolute
 *   path elsewhere and a link pointing out are refused; `.personal/` (where a Skill writes) is fine;
 * - only PDFs (the name and the first bytes), at most 10 MB;
 * - an HTML document is attached as its PDF, made then; one outside the consultation's company folder is
 *   never opened, and one that could not become a PDF (or a too large one) says why;
 * - a file that cannot be attached stops the tool before anything reaches the server; the files go
 *   up with the turn's record token (never the session), and the draft is still not sent;
 * - mail_draft_update's list is the draft's list: files no longer named are taken off; a file whose
 *   server copy retention removed is sent up again (one still kept is not), and the AI is told which;
 * - the card's send names the files shown (their sha256 only; anything else never leaves main);
 * - 「開いて確かめる」 opens exactly the bytes asked for (other bytes from the server are not opened),
 *   fetched with the session.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { mailAttachmentReader, readMailAttachment, type PdfOfDocument } from '../electron/records/mail-attachments'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { createOutboundMailApi } from '../electron/features/outbound-mail/ipc'
import { MAIL_DRAFT_PART_TYPE, readMailDraft } from '../shared/outbound-mail'
import { earlierShown } from '../../shared/core/outbound-words'
import type { OutboundMailView } from '../../shared/types/outbound-mail'
import type { TypeDefinition } from '../../shared/core/record-types'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const TOKEN = 'acb_rec_co.' + 'a'.repeat(64)
const SESSION = 'better-auth.session_token=SECRET.sig'
const HASH = `sha256:${'b'.repeat(64)}`
const REF = `r${'1'.repeat(24)}`
const MAIL = 'outbound_message-0123456789abcdef'
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const pdf = (text = 'x') => Buffer.from(`%PDF-1.7\n${text}\n%%EOF\n`)

function company() {
  const root = makeTempDir('acb-mail-files-test-')
  const outside = makeTempDir('acb-mail-outside-')
  const write = (rel: string, bytes: Uint8Array) => {
    const abs = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, bytes)
    return abs
  }
  return { root, outside, write, done: () => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }) } }
}

test('a file is read only inside the company folder; .personal is fine; only a PDF of at most 10 MB', () => {
  const c = company()
  try {
    const proposal = pdf('proposal')
    c.write('営業部/.personal/提案書/2026-11-06_A社/提案書（A社様）.pdf', proposal)
    const ok = readMailAttachment('営業部/.personal/提案書/2026-11-06_A社/提案書（A社様）.pdf', c.root)
    assert.ok(!('error' in ok))
    assert.equal(ok.name, '提案書（A社様）.pdf')
    assert.equal(ok.sha256, sha(proposal))
    assert.deepEqual(Buffer.from(ok.bytes), proposal)

    fs.writeFileSync(path.join(c.outside, 'secret.pdf'), pdf('secret'))
    for (const bad of ['../secret.pdf', `${c.outside}/secret.pdf`, '~/secret.pdf', '', 'a\0.pdf']) {
      assert.ok('error' in readMailAttachment(bad, c.root), bad)
    }
    // A link inside the folder pointing out of it is not followed out (a folder link too).
    fs.symlinkSync(path.join(c.outside, 'secret.pdf'), path.join(c.root, 'link.pdf'))
    fs.symlinkSync(c.outside, path.join(c.root, '営業部', 'outside'))
    assert.match((readMailAttachment('link.pdf', c.root) as { error: string }).error, /外を指す/)
    assert.match((readMailAttachment('営業部/outside/secret.pdf', c.root) as { error: string }).error, /外を指す/)

    c.write('営業部/notes.txt', pdf('a text file'))
    assert.match((readMailAttachment('営業部/notes.txt', c.root) as { error: string }).error, /PDF/)
    c.write('営業部/fake.pdf', Buffer.from('MZ not a pdf'))
    assert.match((readMailAttachment('営業部/fake.pdf', c.root) as { error: string }).error, /PDF/)
    c.write('営業部/big.pdf', Buffer.concat([pdf(), Buffer.alloc(10 * 1024 * 1024)]))
    assert.match((readMailAttachment('営業部/big.pdf', c.root) as { error: string }).error, /10 MB/)
    assert.ok('error' in readMailAttachment('営業部/missing.pdf', c.root))
    assert.ok('error' in readMailAttachment('営業部', c.root))
  } finally {
    c.done()
  }
})

test('an HTML document is attached as the PDF made of it then; outside the company folder it is never opened', async () => {
  const c = company()
  try {
    const page = c.write('営業部/.personal/提案書/提案書（A社様）.html', Buffer.from('<p>提案</p>'))
    const PARTS = { '提案書（A社様）.html': 'a'.repeat(64) }
    const asked: string[] = []
    let answer: Awaited<ReturnType<PdfOfDocument>> = { ok: true, name: '提案書（A社様）.pdf', bytes: pdf('made'), parts: PARTS, unfilled: 0 }
    const read = mailAttachmentReader(c.root, async file => { asked.push(file); return answer })
    assert.deepEqual(await read('営業部/.personal/提案書/提案書（A社様）.html'), { name: '提案書（A社様）.pdf', bytes: pdf('made'), sha256: sha(pdf('made')), madeFrom: { file: page, parts: PARTS } })
    assert.deepEqual(asked, [page])

    asked.length = 0
    fs.writeFileSync(path.join(c.outside, 'secret.html'), '<p>x</p>')
    fs.symlinkSync(c.outside, path.join(c.root, '営業部', 'outside'))
    for (const bad of [`${c.outside}/secret.html`, '../secret.html', '~/secret.html', '営業部/outside/secret.html', '営業部/missing.html']) {
      assert.ok('error' in await read(bad), bad)
    }
    assert.deepEqual(asked, [], 'none of them was opened')

    answer = { ok: false, message: '画像が見つかりません。' }
    assert.deepEqual(await read('営業部/.personal/提案書/提案書（A社様）.html'), { error: '画像が見つかりません。' })
    answer = { ok: true, name: 'a.pdf', bytes: Buffer.concat([pdf(), Buffer.alloc(10 * 1024 * 1024)]), parts: PARTS, unfilled: 0 }
    assert.match((await read('営業部/.personal/提案書/提案書（A社様）.html') as { error: string }).error, /10 MB/)

    // A PDF file is still read as it is.
    c.write('営業部/a.pdf', pdf('file'))
    assert.equal((await read('営業部/a.pdf') as { sha256: string }).sha256, sha(pdf('file')))
  } finally {
    c.done()
  }
})

const draft = (over: Partial<OutboundMailView> = {}): OutboundMailView => ({
  id: MAIL, state: 'draft', version: 1, hash: HASH, channel: 'email', interactionId: null, from: 'sato@div.example',
  to: [{ ref: REF, email: 'suzuki@a-corp.example', name: '鈴木', source: 'hubspot', firstTime: false }], cc: [],
  subject: '提案書のご送付', body: '本文', bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: 'deal-0123456789', sentAt: null,
  providerMessageId: null, lastChangedBy: 'ai', updatedAt: 't', attachments: [], ...over,
})

interface Seen { url: string; method: string; headers: Record<string, string>; body?: string }

/** A server holding one draft: attaching / taking off a file makes a new version. */
function fakeServer(start: OutboundMailView = draft(), opts: { replaceFiles?: boolean; failUpload?: boolean } = {}) {
  const seen: Seen[] = []
  let current = start
  const fetch = (async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET'
    seen.push({ url, method, headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    const json = (status: number, data: unknown) => new Response(JSON.stringify({ success: true, data }), { status })
    if (url.endsWith('/me/record-tokens')) return json(201, { token: TOKEN, tokenId: 'tok-1', scope: 'act', expiresAt: 'x' })
    if (url.endsWith('/api/records-ai/types')) return json(200, { types: [{ definition: { name: 'outbound_message', storage: 'server', actions: {}, fields: {} } as unknown as TypeDefinition }] })
    if (url.endsWith('/api/records-ai/plugins')) return json(200, { plugins: [] })
    // The run's one mail drafted again: the server kept its files for this call's (`filesAfter`).
    if (url.endsWith('/api/records-ai/outbound') && opts.replaceFiles) return json(200, { draft: current, reused: true, replaceFiles: true, note: '前の下書きを直しました。' })
    if (url.endsWith('/api/records-ai/outbound')) return json(201, { draft: current })
    if (url.endsWith(`/outbound/${MAIL}/attachments`) && method === 'POST' && opts.failUpload) {
      return new Response(JSON.stringify({ success: false, error: '下書きを保存できませんでした。', code: 'MAIL_NOT_SAVED' }), { status: 409 })
    }
    if (url.endsWith(`/outbound/${MAIL}/attachments`) && method === 'POST') {
      const body = JSON.parse(String(init.body)) as { expectedVersion: number; name: string; contentBase64: string }
      const bytes = Buffer.from(body.contentBase64, 'base64')
      current = { ...current, version: current.version + 1, attachments: [...(current.attachments ?? []).filter(a => a.sha256 !== sha(bytes)), { name: body.name, size: bytes.byteLength, sha256: sha(bytes), bytesDeleted: false }] }
      return json(200, { draft: current })
    }
    const del = /\/outbound\/[^/]+\/attachments\/([0-9a-f]{64})\?expectedVersion=\d+$/.exec(url)
    if (del && method === 'DELETE') {
      current = { ...current, version: current.version + 1, attachments: (current.attachments ?? []).filter(a => a.sha256 !== del[1]) }
      return json(200, { draft: current })
    }
    if (url.endsWith(`/api/records-ai/outbound/${MAIL}`)) return json(200, { draft: current })
    return json(200, { ok: true })
  }) as unknown as typeof globalThis.fetch
  return { api: createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch }), seen, now: () => current }
}

async function turnWith(root: string | null, start?: OutboundMailView, opts: { replaceFiles?: boolean; failUpload?: boolean } = {}) {
  const server = fakeServer(start, opts)
  const cards: unknown[] = []
  const access = await server.api.openTurn('co', { conversationId: 'conv-1', agent: 'claude-code', scope: 'act' })
  const tools = await createRecordTools(access!, undefined, {
    companyId: 'co', conversationId: 'conv-1', onAppCard: p => { if (p.type === MAIL_DRAFT_PART_TYPE) cards.push(p.data) }, newId: () => 'card-1',
    ...(root ? { readMailAttachment: async (p: string) => readMailAttachment(p, root) } : {}),
  })
  return { tools: tools!, cards, seen: server.seen, current: server.now }
}

test('the AI attaches PDFs: checked first (nothing made when one cannot be), uploaded with the record token, the draft not sent', async () => {
  const c = company()
  try {
    const proposal = pdf('proposal')
    c.write('営業部/.personal/提案書/提案書.pdf', proposal)
    c.write('営業部/memo.txt', Buffer.from('memo'))
    const { tools, cards, seen, current } = await turnWith(c.root)
    const create = { bundleId: 'deal-0123456789', toRefs: [REF], subject: '提案書のご送付', body: '本文' }
    const refused = JSON.parse(await tools.execute('mail_draft_create', { ...create, attachments: [{ path: '営業部/.personal/提案書/提案書.pdf' }, { path: '../outside.pdf' }] }))
    assert.match(refused.error, /会社フォルダの中/)
    assert.equal(seen.filter(s => s.url.includes('/outbound')).length, 0)
    assert.match(JSON.parse(await tools.execute('mail_draft_create', { ...create, attachments: [{ path: '営業部/memo.txt' }] })).error, /PDF/)
    assert.equal(seen.filter(s => s.url.includes('/outbound')).length, 0)

    const told = JSON.parse(await tools.execute('mail_draft_create', { ...create, attachments: [{ path: '営業部/.personal/提案書/提案書.pdf' }] }))
    const upload = seen.find(s => s.url.endsWith('/attachments'))!
    assert.equal(upload.headers.Authorization, `Bearer ${TOKEN}`)
    assert.equal(upload.headers.Cookie, undefined)
    assert.deepEqual(JSON.parse(upload.body!), { expectedVersion: 1, name: '提案書.pdf', contentBase64: proposal.toString('base64') })
    assert.equal(seen.some(s => /\/send$/.test(s.url)), false)
    assert.match(told.instruction, /NOT sent/)
    assert.deepEqual(told.attachments, [{ name: '提案書.pdf', size: proposal.byteLength }])
    assert.equal(JSON.stringify(told).includes('.personal'), false)
    assert.equal(cards.length, 1)
    assert.deepEqual(current().attachments?.map(a => a.sha256), [sha(proposal)])

    // An update's list is the draft's list: [] takes every file off (and changes nothing else).
    const cleared = JSON.parse(await tools.execute('mail_draft_update', { id: MAIL, expectedVersion: 2, attachments: [] }))
    assert.deepEqual(cleared.attachments, [])
    assert.equal(seen.filter(s => s.method === 'PUT').length, 0)
    assert.equal(seen.filter(s => s.method === 'DELETE').length, 1)
    // A stale version: nothing taken off or added.
    const stale = JSON.parse(await tools.execute('mail_draft_update', { id: MAIL, expectedVersion: 1, attachments: [{ path: '営業部/.personal/提案書/提案書.pdf' }] }))
    assert.equal(stale.code, 'VERSION_CONFLICT')
    assert.equal(seen.filter(s => s.url.endsWith('/attachments')).length, 1)
  } finally {
    c.done()
  }
})

test('the run\'s one mail drafted again: the new files go on first, then the ones of before come off — a failed upload leaves them', async () => {
  const c = company()
  try {
    const older = pdf('proposal 10:00')
    const newer = pdf('proposal 10:05')
    c.write('営業部/.personal/提案書/提案書.pdf', newer)
    const start = draft({ version: 2, attachments: [{ name: '提案書.pdf', size: older.byteLength, sha256: sha(older), bytesDeleted: false }] })
    const create = { bundleId: 'deal-0123456789', toRefs: [REF], subject: '提案書のご送付', body: '提案書を添付します。', attachments: [{ path: '営業部/.personal/提案書/提案書.pdf' }] }

    const ok = await turnWith(c.root, start, { replaceFiles: true })
    const told = JSON.parse(await ok.tools.execute('mail_draft_create', create))
    assert.equal(JSON.parse(ok.seen.find(s => s.url.endsWith('/api/records-ai/outbound'))!.body!).filesAfter, true)
    assert.deepEqual(ok.current().attachments?.map(a => a.sha256), [sha(newer)])
    const order = ok.seen.filter(s => s.url.includes('/attachments')).map(s => s.method)
    assert.deepEqual(order, ['POST', 'DELETE'])
    assert.equal(told.attachmentProblem, undefined)

    const failed = await turnWith(c.root, start, { replaceFiles: true, failUpload: true })
    const said = JSON.parse(await failed.tools.execute('mail_draft_create', create))
    assert.deepEqual(failed.current().attachments?.map(a => a.sha256), [sha(older)])
    assert.equal(failed.seen.some(s => s.method === 'DELETE'), false)
    assert.match(said.attachmentProblem, /付けきれませんでした/)
  } finally {
    c.done()
  }
})

test('a file whose server copy was removed (a draft unchanged for 90 days) is sent up again by the update; the AI is told which one was removed', async () => {
  const c = company()
  try {
    const removed = pdf('removed')
    const kept = pdf('kept')
    c.write('営業部/.personal/提案書/removed.pdf', removed)
    c.write('営業部/.personal/提案書/kept.pdf', kept)
    const why = 'このファイルは、下書きが90日変わらなかったためサーバーから消しました。送るときは、もう一度付けてください。'
    const start = draft({ version: 3, attachments: [
      { name: 'removed.pdf', size: removed.byteLength, sha256: sha(removed), bytesDeleted: true, bytesDeletedText: why },
      { name: 'kept.pdf', size: kept.byteLength, sha256: sha(kept), bytesDeleted: false },
    ] })
    const { tools, seen, current } = await turnWith(c.root, start)
    const shown = JSON.parse(await tools.execute('mail_draft_show', { id: MAIL }))
    assert.deepEqual(shown.attachments, [{ name: 'removed.pdf', size: removed.byteLength, removed: why }, { name: 'kept.pdf', size: kept.byteLength }])
    const updated = JSON.parse(await tools.execute('mail_draft_update', { id: MAIL, expectedVersion: 3, attachments: [{ path: '営業部/.personal/提案書/removed.pdf' }, { path: '営業部/.personal/提案書/kept.pdf' }] }))
    const uploads = seen.filter(s => s.url.endsWith('/attachments') && s.method === 'POST').map(s => JSON.parse(s.body!))
    assert.deepEqual(uploads, [{ expectedVersion: 3, name: 'removed.pdf', contentBase64: removed.toString('base64') }])
    assert.equal(current().attachments?.every(a => !a.bytesDeleted), true)
    // The AI is told the draft as the server keeps it now: nothing removed any more.
    assert.equal(updated.version, 4)
    assert.deepEqual(updated.attachments, [{ name: 'kept.pdf', size: kept.byteLength }, { name: 'removed.pdf', size: removed.byteLength }])
  } finally {
    c.done()
  }
})

test('without a company folder no file can be attached (nothing made)', async () => {
  const { tools, seen } = await turnWith(null)
  const r = JSON.parse(await tools.execute('mail_draft_create', { bundleId: 'deal-0123456789', toRefs: [REF], subject: 's', body: 'b', attachments: [{ path: 'a.pdf' }] }))
  assert.match(r.error, /会社フォルダがない/)
  assert.equal(seen.filter(s => s.url.includes('/outbound')).length, 0)
})

test('the card\'s send names the files shown (sha256 only); anything else never leaves main', async () => {
  const seen: Seen[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    return new Response(JSON.stringify({ success: true, data: { outcome: 'sent', draft: draft({ state: 'sent' }) } }), { status: 200 })
  }) as unknown as typeof globalThis.fetch
  const api = createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} } })
  const file = 'c'.repeat(64)
  await api.send('co', MAIL, HASH, null, [file])
  assert.deepEqual(JSON.parse(seen[0].body!), { hash: HASH, attachmentsShown: [file] })
  for (const bad of [['../x'], [file, file, file, file], 'all', [{ sha256: file }]] as unknown[]) {
    assert.equal((await api.send('co', MAIL, HASH, null, bad as string[])).success, false)
  }
  assert.equal(seen.length, 1)
  await api.removeAttachment('co', MAIL, file, 3)
  assert.deepEqual([seen[1].method, seen[1].url], ['DELETE', `https://acb.example.jp/api/companies/co/outbound/${MAIL}/attachments/${file}?expectedVersion=3`])
  assert.equal(seen[1].headers.Cookie, SESSION)
  assert.equal((await api.removeAttachment('co', MAIL, '../x', 3)).success, false)
  assert.equal(seen.length, 2)
  // A stored card keeps the files as listed; a malformed list draws none.
  assert.deepEqual(readMailDraft({ ...draft(), attachments: [{ name: 'a.pdf', size: 3, sha256: file, bytesDeleted: false }] })?.attachments, [{ name: 'a.pdf', size: 3, sha256: file, bytesDeleted: false }])
  assert.deepEqual(readMailDraft({ ...draft(), attachments: [{ name: '../a.pdf', size: 3, sha256: file }] })?.attachments, [])
})

test('a file\'s pages for the card: drawn from the very bytes asked for, as pictures only; other bytes are never drawn, and say so', async () => {
  const bytes = pdf('the proposal')
  let answer = bytes
  const seen: Seen[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string> })
    await new Promise(resolve => setTimeout(resolve, 250))
    return new Response(answer, { status: 200, headers: { 'content-type': 'application/pdf' } })
  }) as unknown as typeof globalThis.fetch
  const drawn: Buffer[] = []
  const left: number[] = []
  const page = { src: 'data:image/jpeg;base64,AA==', width: 1000, height: 1414 }
  let pages: Array<typeof page> | null = [page]
  const api = createOutboundMailApi({
    baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} },
    pdfPages: async (b, until) => { drawn.push(Buffer.from(b)); left.push(until! - Date.now()); return pages },
  })
  assert.deepEqual(await api.attachmentPages('co', MAIL, sha(bytes)), { success: true, pages: [page] })
  assert.deepEqual([seen[0].url, seen[0].headers.Cookie], [`https://acb.example.jp/api/companies/co/outbound/${MAIL}/attachments/${sha(bytes)}`, SESSION])
  assert.deepEqual(drawn, [bytes])
  // The file took a while to come: the drawing has only what is left of the one time for both.
  assert.ok(left[0] <= 25_000 - 200 && left[0] > 20_000, String(left[0]))
  // Too long, locked or broken: said as no pages (the card keeps 「開いて確かめる」).
  pages = null
  assert.deepEqual(await api.attachmentPages('co', MAIL, sha(bytes)), { success: true, pages: null })
  answer = pdf('something else')
  const other = await api.attachmentPages('co', MAIL, sha(bytes))
  assert.deepEqual([other.success, 'code' in other && other.code, drawn.length], [false, 'ATTACHMENT_NOT_THE_SAME', 2])
  assert.equal((await api.attachmentPages('co', MAIL, 'not-a-hash')).success, false)
  assert.equal(seen.length, 3)
  // Cut off on the way (a slow line, the time limit): not told as another file, which would stop the send.
  const cut = createOutboundMailApi({
    baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], log: { warn: () => {} },
    fetch: (async () => new Response(new ReadableStream({ start: c => { c.enqueue(bytes.subarray(0, 4)); c.error(new Error('cut')) } }), { status: 200 })) as unknown as typeof globalThis.fetch,
  })
  const answered = await cut.attachmentPages('co', MAIL, sha(bytes))
  assert.deepEqual([answered.success, 'offline' in answered && answered.offline, 'code' in answered], [false, true, false])
})

test('「開いて確かめる」: the bytes asked for, fetched with the session, saved apart and opened; other bytes are not opened', async () => {
  const filesDir = makeTempDir('acb-mail-open-test-')
  try {
    const bytes = pdf('the proposal')
    let answer = bytes
    let gone = false
    const seen: Seen[] = []
    const fetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string> })
      if (gone) return new Response(JSON.stringify({ error: 'このファイルは、下書きが90日変わらなかったためサーバーから消しました。', code: 'ATTACHMENT_GONE' }), { status: 410 })
      return new Response(answer, { status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="file.pdf"; filename*=UTF-8''${encodeURIComponent('../提案書.pdf')}` } })
    }) as unknown as typeof globalThis.fetch
    const opened: string[] = []
    const api = createOutboundMailApi({
      baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} },
      shell: { openPath: async p => { opened.push(p); return '' } }, filesDir: () => filesDir,
    })
    assert.deepEqual(await api.openAttachment('co', MAIL, sha(bytes)), { success: true })
    assert.equal(seen[0].url, `https://acb.example.jp/api/companies/co/outbound/${MAIL}/attachments/${sha(bytes)}`)
    assert.equal(seen[0].headers.Cookie, SESSION)
    assert.equal(opened.length, 1)
    assert.equal(path.basename(opened[0]), '提案書.pdf')
    assert.equal(path.relative(filesDir, opened[0]).startsWith('..'), false)
    assert.deepEqual(fs.readFileSync(opened[0]), bytes)
    // The server handing other bytes (or not a PDF): nothing is opened.
    answer = pdf('something else')
    assert.equal((await api.openAttachment('co', MAIL, sha(bytes))).success, false)
    assert.equal((await api.openAttachment('co', MAIL, 'not-a-hash')).success, false)
    assert.equal(opened.length, 1)
    // Its copy removed (a draft unchanged for 90 days): the server's words and the code the card reads the draft again on.
    gone = true
    assert.deepEqual(await api.openAttachment('co', MAIL, sha(bytes)), {
      success: false, offline: false, error: 'このファイルは、下書きが90日変わらなかったためサーバーから消しました。', code: 'ATTACHMENT_GONE',
    })
    assert.equal(opened.length, 1)
  } finally {
    fs.rmSync(filesDir, { recursive: true, force: true })
  }
})

test('the send says which earlier message the card showed (null: none); anything else never leaves main', async () => {
  const bodies: unknown[] = []
  const fetch = (async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(init.body as string)); return new Response(JSON.stringify({ data: { outcome: 'sent', draft: draft({ state: 'sent' }) } }), { status: 200 }) }) as unknown as typeof globalThis.fetch
  const api = createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} } })
  const send = (shown?: unknown) => api.send('co', MAIL, HASH, null, null, null, false, null, null, shown as string)
  for (const shown of ['send-1', null, undefined]) await send(shown)
  assert.deepEqual(bodies, [{ hash: HASH, earlierShown: 'send-1' }, { hash: HASH, earlierShown: null }, { hash: HASH }])
  for (const bad of ['', 'x'.repeat(81), 1, ['send-1']]) assert.equal((await send(bad)).success, false)
  assert.equal(bodies.length, 3)
})

test('an earlier message is read whatever record it is opened by (a 任せた催促: its やること), so the next press says it was shown', () => {
  const chat = (messageId: string) => readMailDraft(draft({
    channel: 'slack', subject: '', to: [{ ref: REF, email: 'moriya@div.example', name: null, source: 'member', firstTime: false }],
    earlierToSame: { sendId: 'reminder-1:1', messageId, message: '11/04 10:05 に、この件で同じ相手へ送っています' },
  }))
  for (const id of ['task-0ea1ea1ea1ea1ea1', 'outbound_message-0ea1ea1ea1ea1ea1']) {
    const read = chat(id)
    assert.equal(read?.earlierToSame?.messageId, id)
    assert.equal(earlierShown(read!), 'reminder-1:1')
  }
  assert.equal(chat('../x')?.earlierToSame, undefined)
})

test('the send names whom the card showed (one address, last argument); anything else never leaves main', async () => {
  const bodies: unknown[] = []
  const fetch = (async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(init.body as string)); return new Response(JSON.stringify({ data: { outcome: 'sent', draft: draft({ state: 'sent' }) } }), { status: 200 }) }) as unknown as typeof globalThis.fetch
  const api = createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} } })
  const send = (shown?: unknown) => api.send('co', MAIL, HASH, null, null, null, false, null, shown as string[])
  await send(['moriya@div.example'])
  await send(null)
  assert.deepEqual(bodies, [{ hash: HASH, recipientsShown: ['moriya@div.example'] }, { hash: HASH }])
  for (const bad of [[], ['a@x.example', 'b@x.example'], 'a@x.example', [{ email: 'a@x.example' }]]) assert.equal((await send(bad)).success, false)
  assert.equal(bodies.length, 2)
})

test('a send whose answer never came is told as not known; one that surely never left, and every other call, as before', async () => {
  const cut = (code?: string, syscall?: string) => Object.assign(new TypeError('fetch failed'), code ? { cause: { code, syscall } } : {})
  let answer: () => Response = () => { throw cut() }
  const api = createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch: (async () => answer()) as unknown as typeof globalThis.fetch, log: { warn: () => {} } })
  const code = async (r: Promise<{ success: boolean; code?: string | null }>) => { const a = await r; return a.success ? 'ok' : a.code }
  const send = () => code(api.send('co', MAIL, HASH, null))
  for (const lost of [
    () => { throw cut() }, () => { throw cut('ECONNRESET', 'read') }, () => { throw cut('EHOSTUNREACH', 'read') }, () => { throw new DOMException('timed out', 'TimeoutError') },
    () => new Response('<html>', { status: 502 }), () => new Response('{"data":', { status: 200 }),
  ]) { answer = lost; assert.equal(await send(), 'SEND_RESULT_LOST', String(lost)) }
  // Refused by the server in its own words, or never connected: known not to have gone.
  answer = () => new Response(JSON.stringify({ error: '内容が変わりました。', code: 'CONTENT_CHANGED' }), { status: 409 })
  assert.equal(await send(), 'CONTENT_CHANGED')
  for (const never of [cut('ECONNREFUSED', 'connect'), cut('EHOSTUNREACH', 'connect'), cut('ENOTFOUND', 'getaddrinfo')]) {
    answer = () => { throw never }
    assert.equal(await send(), null)
  }
  // Nothing but a send says so.
  answer = () => { throw cut() }
  assert.equal(await code(api.discard('co', MAIL)), null)
})
