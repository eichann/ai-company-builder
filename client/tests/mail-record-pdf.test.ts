/**
 * A mail draft's PDF of a record's document (a quote), in the app: the AI names the record, the server fills the page, this
 * app prints and attaches it (`records/tools.ts`, `features/outbound-mail/record-pdfs.ts`).
 *
 * Guards:
 * - the AI gives a record and a document, never an amount: what is attached is the server's page, printed, with the
 *   record it came from; one that cannot be made is said, with the draft it is missing from;
 * - given again, the same document stays and another one takes its place: never two quotes on one mail;
 * - opening the card puts the record as it is now in the old PDF's place; an unchanged one is not printed; a draft
 *   changed elsewhere meanwhile is read again; one that cannot be made keeps the draft (the server refuses its send);
 * - the page never reaches the AI or the renderer, and nothing of it is left on this computer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { aiMailSummary } from '../shared/outbound-mail'
import { createOutboundMailApi } from '../electron/features/outbound-mail/ipc'
import { createPagePdf } from '../electron/features/doc-frames/pdf'
import { createDocFrames } from '../electron/features/doc-frames/protocol'
import type { TypeDefinition } from '../../shared/core/record-types'
import type { MailAttachInput, OutboundMailView } from '../../shared/types/outbound-mail'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const MAIL = 'outbound_message-0123456789abcdef'
const DEAL = 'deal-0123456789'
const REF = `r${'1'.repeat(24)}`
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex')
const quiet = { warn: () => {} }

function world(over: Partial<OutboundMailView> = {}) {
  const w = {
    amount: '1,800,000', refuse: null as string | null, printed: 0, linked: [] as string[], unprintable: false, beforeAttach: () => {}, attached: [] as MailAttachInput[], asked: [] as unknown[], puts: [] as unknown[], signalled: [] as number[], urls: [] as string[],
    draft: {
      id: MAIL, state: 'draft', version: 1, hash: `sha256:${'b'.repeat(64)}`, channel: 'email', interactionId: null, from: 'sato@kensho-a.example', byMe: true,
      to: [{ ref: REF, email: 'suzuki@a-corp.example', name: '鈴木', source: 'typed', firstTime: false }], cc: [], subject: '見積書のご送付', body: '合計は 1,800,000 円です。',
      bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: DEAL, sentAt: null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: 't', attachments: [], ...over,
    } as OutboundMailView,
  }
  const page = () => { const html = `<p>${w.amount}円</p>`; return { record: { id: DEAL, plugin: 'sample-flow', document: 'quote', digest: sha(html) }, name: '見積書_見本.pdf', html } }
  const fetch = (async (url: string, init: RequestInit = {}) => {
    w.urls.push(url)
    if (init.method === 'PUT') w.puts.push(JSON.parse(String(init.body)))
    const json = (status: number, data: unknown) => new Response(JSON.stringify(status < 400 ? { success: true, data } : data), { status })
    if (url.endsWith('/me/record-tokens')) return json(201, { token: 'acb_rec_co.' + 'a'.repeat(64), tokenId: 'tok-1', scope: 'act', expiresAt: 'x' })
    if (url.endsWith('/types')) return json(200, { types: [{ definition: { name: 'outbound_message', storage: 'server', actions: {}, fields: {} } as unknown as TypeDefinition }] })
    if (url.endsWith('/plugins')) return json(200, { plugins: [] })
    if (url.endsWith('/attachments')) {
      const input = JSON.parse(String(init.body)) as MailAttachInput & { ask?: unknown; linked?: string }
      // The server's limit, counted on what the change leaves (shared/core/mail.ts `ATTACHMENT_LIMITS`).
      const leaves = w.draft.attachments!.filter(a => a.sha256 !== input.replaces).length + 1
      if (input.linked && leaves > 3 && !w.draft.attachments!.some(a => a.sha256 === sha(input.linked!))) return json(400, { error: '付けるファイルは 3 つまでです', code: 'MAIL_INVALID' })
      if (input.linked) {
        w.linked.push(input.linked)
        if (w.refuse) return json(403, { error: w.refuse, code: 'DRIVE_NOT_PICKED' })
        const file = { name: '見積書.pdf', size: 5, sha256: sha(input.linked), bytesDeleted: false }
        w.draft = { ...w.draft, version: w.draft.version + 1, attachments: [...w.draft.attachments!.filter(a => a.sha256 !== file.sha256 && a.sha256 !== input.replaces), file] }
        return json(200, { draft: w.draft, attached: file.sha256 })
      }
      if (input.ask) { w.asked.push(input.ask); return w.refuse ? json(409, { error: w.refuse, code: 'DOCUMENT_EMPTY' }) : json(200, { draft: w.draft, page: page() }) }
      w.beforeAttach()
      if (input.expectedVersion !== w.draft.version) return json(409, { error: 'x', code: 'VERSION_CONFLICT' })
      w.attached.push(input)
      const bytes = Buffer.from(input.contentBase64, 'base64')
      const file = { name: input.name, size: bytes.byteLength, sha256: sha(bytes), bytesDeleted: false, ...(input.record ? { record: input.record } : {}) }
      w.draft = { ...w.draft, version: w.draft.version + 1, attachments: [...w.draft.attachments!.filter(a => a.sha256 !== input.replaces), file] }
    }
    return json(200, { draft: w.draft })
  }) as unknown as typeof globalThis.fetch
  const pagePdf = async (html: string) => w.unprintable ? { ok: false as const, message: 'x' } : ({ ok: true as const, bytes: new Uint8Array(Buffer.from(`%PDF-1.7 ${++w.printed} ${html}`)) })
  const card = createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch, pagePdf, log: quiet })
  const tools = async (onAppCard: (part: { data?: unknown }) => void = () => {}) => {
    const access = await createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch }).openTurn('co', { conversationId: 'conv-1', agent: 'claude-code', scope: 'act' })
    return (await createRecordTools(access!, undefined, { companyId: 'co', conversationId: 'conv-1', onAppCard, onRecordChanged: () => { w.signalled.push(w.draft.attachments!.length) }, pagePdf }))!
  }
  return { w, card, tools }
}
const CREATE = { bundleId: DEAL, toRefs: [REF], subject: '見積書のご送付', body: '本文' }
const QUOTE = { attachments: [{ record: DEAL, document: '見積書' }] }
const shown = (d: OutboundMailView) => Buffer.from(d.attachments![0].sha256).toString()

test('the AI names the record: the server\'s page is printed and attached with where it came from; the AI is told no amount', async () => {
  const { w, tools } = world()
  const told = await (await tools()).execute('mail_draft_create', { ...CREATE, ...QUOTE })
  assert.equal(w.attached.length, 1)
  assert.equal(w.attached[0].name, '見積書_見本.pdf')
  assert.equal(w.attached[0].record?.id, DEAL)
  assert.match(Buffer.from(w.attached[0].contentBase64, 'base64').toString(), /1,800,000円/)
  assert.deepEqual(JSON.parse(told).attachments[0], { name: '見積書_見本.pdf', size: w.draft.attachments![0].size, record: DEAL, document: 'quote' })
  assert.equal(told.includes('<p>'), false)
  // A card open on the draft is told once the file is on it, not only before.
  assert.equal(w.signalled.at(-1), 1)
})

test('a file named two ways makes no draft; a document that cannot be made is said, never passed over', async () => {
  const { w, tools } = world()
  const t = await tools()
  for (const bad of [{ record: DEAL, path: 'a.pdf' }, { document: '見積書' }]) assert.match(JSON.parse(await t.execute('mail_draft_create', { ...CREATE, attachments: [bad] })).error, /どれか1つ/)
  assert.equal(w.urls.some(u => u.endsWith('/outbound')), false)
  w.refuse = '「席数」が空なので、見積書を作れません。'
  const told = JSON.parse(await t.execute('mail_draft_create', { ...CREATE, ...QUOTE }))
  assert.match(told.attachmentProblem, /「席数」が空/)
  assert.deepEqual(told.attachments, [])
})

test('given again: the same quote stays, another one takes its place — one quote on the mail', async () => {
  const { w, tools } = world()
  const t = await tools()
  await t.execute('mail_draft_create', { ...CREATE, ...QUOTE })
  const first = shown(w.draft)
  await t.execute('mail_draft_update', { id: MAIL, expectedVersion: w.draft.version, ...QUOTE })
  assert.equal(shown(w.draft), first)
  w.amount = '1,230,000'
  await t.execute('mail_draft_update', { id: MAIL, expectedVersion: w.draft.version, ...QUOTE })
  assert.equal(w.draft.attachments!.length, 1)
  assert.equal(w.attached[1].replaces, first)
  assert.notEqual(shown(w.draft), first)
})

test('opening the card: the record as it is now is what is attached; unchanged, nothing is printed', async () => {
  const { w, card, tools } = world()
  await (await tools()).execute('mail_draft_create', { ...CREATE, ...QUOTE })
  await card.get('co', MAIL)
  assert.equal(w.printed, 1)
  w.amount = '1,230,000'
  const opened = await card.get('co', MAIL)
  assert.ok(opened.success)
  assert.equal(opened.draft.attachments!.length, 1)
  assert.match(Buffer.from(w.attached[1].contentBase64, 'base64').toString(), /1,230,000円/)
  assert.equal(JSON.stringify(opened).includes('<p>'), false)

  // Another card renewed it first: the draft as it is then, nothing overwritten.
  w.amount = '1,000,000'
  w.beforeAttach = () => { w.beforeAttach = () => {}; w.draft = { ...w.draft, version: w.draft.version + 1, subject: 'ほかで直した' } }
  const raced = await card.get('co', MAIL)
  assert.equal(raced.success && raced.draft.subject, 'ほかで直した')
  assert.equal(w.attached.length, 2)

  w.unprintable = true
  w.amount = '900,000'
  const stuck = await card.get('co', MAIL)
  assert.equal(stuck.success && stuck.draft.attachments![0].record!.notRenewed, true)

  w.refuse = 'x'
  const kept = await card.get('co', MAIL)
  assert.equal(kept.success && kept.draft.attachments!.length, 1)
})

test('words older than the record: the AI is told to read it again and which document to name, and names it with the words', async () => {
  for (const older of [{ now: 'e'.repeat(64) }, { changed: true as const, digest: 'e'.repeat(64) }]) {
    const { w, tools } = world({ attachments: [{ name: 'a.pdf', size: 3, sha256: 'c'.repeat(64), bytesDeleted: false, record: { id: DEAL, plugin: 'sample-flow', document: 'quote', digest: 'd'.repeat(64), ...older } }] })
    const t = await tools()
    const told = JSON.parse(await t.execute('mail_draft_update', { id: MAIL, expectedVersion: 1, body: 'もう少し丁寧に' }))
    assert.match(told.attachments[0].changed, new RegExp(`元の仕事の内容が変わっています。.*documentsRead: \\["${'e'.repeat(64)}"\\]`))
    await t.execute('mail_draft_update', { id: MAIL, expectedVersion: 1, body: '直した', documentsRead: ['e'.repeat(64)] })
    assert.deepEqual(w.puts.at(-1), { expectedVersion: 1, body: '直した', documentsRead: ['e'.repeat(64)] })
  }
})

test('a sent mail, and one of someone else\'s, are shown as they went: nothing is asked or made', async () => {
  for (const over of [{ state: 'sent' as const }, { byMe: false }]) {
    const { w, card } = world({ ...over, attachments: [{ name: 'a.pdf', size: 3, sha256: 'c'.repeat(64), bytesDeleted: false, record: { id: DEAL, plugin: 'sample-flow', document: 'quote', digest: 'd'.repeat(64) } }] })
    await card.get('co', MAIL)
    assert.deepEqual(w.asked, [])
  }
})

test('the page is printed as a document with no script, from a folder of its own that is taken away after', async () => {
  const temp = makeTempDir('acb-page-pdf-test-')
  const frames = createDocFrames({ paths: { validate: p => p, rootOf: () => null }, notDownloaded: () => [], log: quiet })
  let served: Response | null = null
  let fails = false
  const pagePdf = createPagePdf({ frames, tempDir: () => temp, log: quiet, shell: { async print(grantFor) {
    served = await frames.serve({ url: grantFor(7), method: 'GET' })
    if (fails) throw new Error('x')
    return { ok: true, bytes: Buffer.from(`%PDF-1.7 ${await served.text()}`), blocked: [], missed: 0, broken: 0, hiddenSlides: 0, text: '' }
  } } })
  const pdf = await pagePdf('<p>1,230,000円</p>')
  assert.ok(pdf.ok)
  assert.match(Buffer.from(pdf.bytes).toString(), /1,230,000円/)
  assert.match(served!.headers.get('content-security-policy')!, /script-src 'none'/)
  assert.deepEqual(fs.readdirSync(temp), [])
  fails = true
  assert.equal((await pagePdf('<p>x</p>')).ok, false)
  assert.deepEqual(fs.readdirSync(temp), [])
})

test('a Drive PDF linked to the case: the AI names it, the server copies it; what cannot be read leaves the file already there and is said', async () => {
  const { w, tools } = world()
  const t = await tools()
  const FILE = 'fake-drive-file-0001'
  const told = JSON.parse(await t.execute('mail_draft_create', { ...CREATE, attachments: [{ driveFileId: FILE }] }))
  assert.deepEqual([w.linked, w.attached.length, w.printed], [[FILE], 0, 0])
  assert.deepEqual(told.attachments, [{ name: '見積書.pdf', size: 5 }])
  assert.equal(w.signalled.at(-1), 1)
  // Named again it stays; one that cannot be read takes nothing off.
  await t.execute('mail_draft_update', { id: MAIL, expectedVersion: w.draft.version, attachments: [{ driveFileId: FILE }] })
  assert.equal(w.draft.attachments!.length, 1)
  w.refuse = '本人がいない間は、読みに行けません。付けていません。'
  const kept = JSON.parse(await t.execute('mail_draft_update', { id: MAIL, expectedVersion: w.draft.version, attachments: [{ driveFileId: 'fake-drive-file-0002' }] }))
  assert.match(kept.attachmentProblem, /付けていません/)
  assert.equal(w.draft.attachments!.length, 1)
  assert.equal(w.urls.some(u => u.includes(`/attachments/`)), false)
})

test('a full draft takes a linked PDF in the place of the file not named again, in one change', async () => {
  const { w, tools } = world()
  const t = await tools()
  const ids = [1, 2, 3, 4].map(n => ({ driveFileId: `fake-drive-file-000${n}` }))
  await t.execute('mail_draft_create', { ...CREATE, attachments: ids.slice(0, 3) })
  const told = JSON.parse(await t.execute('mail_draft_update', { id: MAIL, expectedVersion: w.draft.version, attachments: ids.slice(1) }))
  assert.equal(told.attachmentProblem, undefined)
  assert.deepEqual(new Set(w.draft.attachments!.map(a => a.sha256)), new Set(ids.slice(1).map(a => sha(a.driveFileId))))
})

test('見積書がつながっていない案件では、カードも AI の言葉も今と何も変わらない', async () => {
  const { w, tools } = world()
  const cards: unknown[] = []
  const t = await tools(part => cards.push(part.data))
  const told = JSON.parse(await t.execute('mail_draft_create', CREATE))
  assert.deepEqual(told, JSON.parse(JSON.stringify(aiMailSummary(w.draft))))
  assert.doesNotMatch(told.instruction, /見積|Drive|ドライブ/)
  assert.deepEqual([w.linked, w.urls.some(u => u.endsWith('/attachments'))], [[], false])
  assert.deepEqual((cards[0] as { draft: unknown }).draft, w.draft)
})
