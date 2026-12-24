/**
 * A mail draft's PDF made from a document (`electron/features/outbound-mail/made-pdfs.ts`), through the mail card's own
 * calls, the real document server and the PDF maker, with a printing that serves the page and a server kept in memory.
 *
 * Guards:
 * - opening the draft makes a changed document's PDF again (a picture of its page counts) and puts it in the old one's
 *   place in one version; an unchanged one is left alone; the new one carries where the document is now, never less careful;
 * - a send while a document differs from its PDF does not reach the server; once the card has read the draft again it does;
 * - a document gone or not printable keeps the PDF attached, said to be as of its time, and that one may be sent;
 * - a draft changed elsewhere meanwhile is read again, never overwritten; two openings at once print once;
 * - a document still showing 「要確認」 is not sent by one press, after a restart too; the person's second yes sends it, and
 *   filling the document in is enough (the next opening's PDF is clean);
 * - what a PDF was made from is still known after a restart, and never reaches the server or the renderer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AllowedRoots } from '../electron/allowed-roots'
import { createDocFrames } from '../electron/features/doc-frames/protocol'
import { createDocPdf, createDocUnchanged } from '../electron/features/doc-frames/pdf'
import { createMadePdfs } from '../electron/features/outbound-mail/made-pdfs'
import { createOutboundMailApi } from '../electron/features/outbound-mail/ipc'
import { mailAttachmentReader } from '../electron/records/mail-attachments'
import type { AttachmentOrigin } from '../../shared/core/mail'
import type { MailAttachInput, OutboundMailView } from '../../shared/types/outbound-mail'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const MAIL = 'outbound_message-0123456789abcdef'
const HTML = '営業部/.personal/提案書/提案書.html'
const quiet = { warn: () => {} }
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const hashOf = (version: number) => `sha256:${String(version).padStart(64, '0')}`

async function world() {
  const base = fs.realpathSync(makeTempDir('acb-made-pdfs-'))
  const root = path.join(base, 'company')
  const html = path.join(root, ...HTML.split('/'))
  fs.mkdirSync(path.dirname(html), { recursive: true })
  fs.writeFileSync(html, '<p>10万円</p>')
  fs.writeFileSync(path.join(path.dirname(html), 'logo.png'), 'logo-1')
  const roots = new AllowedRoots()
  roots.add(root)
  const frames = createDocFrames({ paths: roots, notDownloaded: () => [], log: quiet })
  const w = {
    html, printed: 0, broken: 0, origin: undefined as AttachmentOrigin | undefined, clock: new Date(2026, 11, 24, 14, 5),
    sends: [] as unknown[], attached: [] as MailAttachInput[], beforeAttach: () => {}, oldServer: false, removeFails: false, draft: null as unknown as OutboundMailView,
  }
  const shell = {
    // The page and its picture, as a real printing asks for them; the PDF holds what was served.
    async print(grantFor: (id: number) => string) {
      const url = grantFor(7)
      w.printed++
      const page = await (await frames.serve({ url, method: 'GET' })).text()
      const logo = await (await frames.serve({ url: new URL('logo.png', url).href, method: 'GET' })).text()
      return { ok: true as const, bytes: new Uint8Array(Buffer.from(`%PDF-1.7 ${w.printed} ${page} ${logo}`)), blocked: [], missed: 0, broken: w.broken, hiddenSlides: 0, text: page.replace(/<[^>]*>/g, '') }
    },
  }
  const docPdf = createDocPdf({ frames, shell, log: quiet })
  const start = () => {
    const made = createMadePdfs({ file: () => path.join(base, 'made-pdfs.json'), docPdf, unchanged: createDocUnchanged(frames), originOf: async () => w.origin, now: () => w.clock, log: quiet })
    const fetch = (async (url: string, init: RequestInit) => {
      const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
      const body = init.body ? JSON.parse(String(init.body)) as never : null
      if (url.endsWith('/send')) { w.sends.push(body); return answer(200, { data: { draft: { ...w.draft, state: 'sent' }, outcome: 'sent' } }) }
      if (url.endsWith('/attachments')) {
        const input = body as unknown as MailAttachInput
        w.beforeAttach()
        if (input.expectedVersion !== w.draft.version) return answer(409, { error: 'x', code: 'VERSION_CONFLICT' })
        w.attached.push(input)
        const bytes = Buffer.from(input.contentBase64, 'base64')
        const file = { name: input.name, size: bytes.byteLength, sha256: sha(bytes), bytesDeleted: false, ...(input.origin ? { origin: input.origin } : {}) }
        const version = w.draft.version + 1
        w.draft = { ...w.draft, version, hash: hashOf(version), attachments: w.oldServer ? [...w.draft.attachments!, file] : w.draft.attachments!.map(a => (a.sha256 === input.replaces ? file : a)) }
      }
      if (init.method === 'DELETE') {
        const [, sha256, expected] = /attachments\/([0-9a-f]{64})\?expectedVersion=(\d+)$/.exec(url)!
        if (w.removeFails) return answer(500, {})
        if (Number(expected) !== w.draft.version) return answer(409, { error: 'x', code: 'VERSION_CONFLICT' })
        const version = w.draft.version + 1
        w.draft = { ...w.draft, version, hash: hashOf(version), attachments: w.draft.attachments!.filter(a => a.sha256 !== sha256) }
      }
      return answer(200, { data: { draft: w.draft } })
    }) as unknown as typeof globalThis.fetch
    return { made, api: createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch, log: quiet, madePdfs: made }) }
  }
  let app = start()
  const first = await mailAttachmentReader(root, docPdf)(HTML)
  assert.ok(!('error' in first) && first.madeFrom)
  app.made.note('co', first.sha256, first.madeFrom)
  w.draft = {
    id: MAIL, state: 'draft', version: 2, hash: hashOf(2), channel: 'email', interactionId: null, from: 'sato@div.example', byMe: true, to: [], cc: [], subject: 's', body: 'b', bodyDeleted: false, linkCount: 0,
    meetingId: null, bundleId: null, sentAt: null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: 't',
    attachments: [{ name: first.name, size: first.bytes.byteLength, sha256: first.sha256, bytesDeleted: false }, { name: '別紙.pdf', size: 9, sha256: 'e'.repeat(64), bytesDeleted: false }],
  }
  w.printed = 0
  const open = async () => { const r = await app.api.get('co', MAIL); assert.ok(r.success); return r.draft }
  const send = (draft: OutboundMailView) => app.api.send('co', MAIL, draft.hash, null, draft.attachments!.map(a => a.sha256), null, false, draft.attachments!.filter(a => a.made?.asOf).map(a => a.sha256))
  const sendAnyway = (draft: OutboundMailView) => app.api.send('co', MAIL, draft.hash, null, draft.attachments!.map(a => a.sha256), null, true)
  const text = (draft: OutboundMailView) => Buffer.from(w.attached.find(a => sha(Buffer.from(a.contentBase64, 'base64')) === draft.attachments![0].sha256)?.contentBase64 ?? '', 'base64').toString()
  const inSet = (draft: OutboundMailView) => app.made.refusal('co', draft.attachments!.map(a => a.sha256))
  return { w, inSet, open, send, sendAnyway, text, first, restart: () => { app = start() }, done: () => fs.rmSync(base, { recursive: true, force: true }) }
}

test('an unchanged document: its PDF is left as it is, said when it was made, and sent in one press', async () => {
  const { w, open, send, first, done } = await world()
  try {
    const draft = await open()
    assert.deepEqual(draft.attachments![0].made, { at: w.clock.toISOString() })
    assert.equal(draft.attachments![1].made, undefined)
    assert.equal(draft.attachments![0].sha256, first.sha256)
    assert.equal(w.printed, 0)
    assert.equal((await send(draft)).success, true)
    assert.deepEqual(w.sends, [{ hash: draft.hash, attachmentsShown: draft.attachments!.map(a => a.sha256) }])
  } finally { done() }
})

test('a document changed since — its text or a picture of its page — is made again as the draft is opened, in the old one\'s place', async () => {
  const { w, open, text, first, restart, done } = await world()
  try {
    fs.writeFileSync(w.html, '<p>12万円</p>')
    w.clock = new Date(2026, 11, 25, 9, 0)
    // The app was started again meanwhile.
    restart()
    const draft = await open()
    assert.match(text(draft), /12万円/)
    assert.deepEqual(draft.attachments!.map(a => a.name), ['提案書.pdf', '別紙.pdf'])
    assert.deepEqual(draft.attachments![0].made, { at: w.clock.toISOString(), remade: true })
    assert.deepEqual(Object.keys(w.attached[0]).sort(), ['contentBase64', 'expectedVersion', 'name', 'replaces'])
    assert.equal(w.attached[0].replaces, first.sha256)
    fs.writeFileSync(path.join(path.dirname(w.html), 'logo.png'), 'logo-2')
    assert.match(text(await open()), /logo-2/)
    await open()
    assert.equal(w.printed, 2)
  } finally { done() }
})

test('a document changed after the card was drawn: nothing is sent until the draft was read again with its new PDF', async () => {
  const { w, open, send, text, done } = await world()
  try {
    const seen = await open()
    fs.writeFileSync(w.html, '<p>12万円</p>')
    const refused = await send(seen)
    assert.ok(!refused.success && refused.code === 'DOCUMENT_CHANGED')
    assert.deepEqual(w.sends, [])
    const now = await open()
    assert.notEqual(now.hash, seen.hash)
    assert.match(text(now), /12万円/)
    assert.equal((await send(now)).success, true)
    assert.equal(w.sends.length, 1)
  } finally { done() }
})

test('a document gone, or one that cannot be printed whole: the PDF attached stays, said as of its time, and can be sent', async () => {
  for (const spoil of ['gone', 'broken'] as const) {
    const { w, open, send, first, done } = await world()
    try {
      const at = w.clock.toISOString()
      const seen = await open()
      if (spoil === 'gone') fs.rmSync(w.html)
      else { fs.writeFileSync(w.html, '<p>12万円</p>'); w.broken = 1 }
      // Not told yet: not sent.
      assert.equal((await send(seen)).success, false)
      const told = await open()
      assert.equal(told.attachments![0].sha256, first.sha256)
      assert.deepEqual(told.attachments![0].made, { at, asOf: true })
      // Another card, still showing it as the document's PDF: not sent from there.
      assert.equal((await send(seen)).success, false)
      assert.equal((await send(told)).success, true)
      assert.equal(w.sends.length, 1)
      // Printable again: made again at the next opening.
      fs.writeFileSync(w.html, '<p>15万円</p>')
      w.broken = 0
      assert.equal((await open()).attachments![0].made?.asOf, undefined)
    } finally { done() }
  }
})

test('the new PDF says where the document is now, and never less than the old one said', async () => {
  const { w, open, done } = await world()
  try {
    fs.writeFileSync(w.html, 'v2')
    w.origin = 'private'
    assert.equal((await open()).attachments![0].origin, 'private')
    fs.writeFileSync(w.html, 'v3')
    w.origin = undefined
    assert.equal((await open()).attachments![0].origin, 'private')
  } finally { done() }
})

test('a draft changed elsewhere while the PDF was made keeps that change and gets the PDF; two openings at once print once', async () => {
  const { w, open, text, done } = await world()
  try {
    fs.writeFileSync(w.html, '<p>12万円</p>')
    w.beforeAttach = () => { w.beforeAttach = () => {}; w.draft = { ...w.draft, version: 3, hash: hashOf(3), subject: '直した件名' } }
    const draft = await open()
    assert.equal(draft.subject, '直した件名')
    assert.match(text(draft), /12万円/)
    fs.writeFileSync(w.html, '<p>13万円</p>')
    w.printed = 0
    const [a, b] = await Promise.all([open(), open()])
    assert.equal(w.printed, 1)
    assert.equal(a.hash, b.hash)
  } finally { done() }
})

test('a colleague\'s mail, and one no longer a draft, are never remade', async () => {
  const { w, open, done } = await world()
  try {
    fs.writeFileSync(w.html, 'v2')
    w.draft = { ...w.draft, byMe: false }
    await open()
    w.draft = { ...w.draft, byMe: true, state: 'sent' }
    await open()
    assert.equal(w.printed, 0)
  } finally { done() }
})

test('a server that does not know `replaces` and only adds: the old PDF is taken off, and nothing is sent while both are there', async () => {
  const { w, open, send, text, first, restart, done } = await world()
  try {
    w.oldServer = true
    w.removeFails = true
    fs.writeFileSync(w.html, '<p>12万円</p>')
    const both = await open()
    assert.equal(both.attachments!.length, 3)
    assert.equal((await send(both)).success, false)
    // Not even when the document is gone, the app started again, and the card says each PDF is as of its time.
    fs.rmSync(w.html)
    restart()
    const gone = await open()
    assert.equal((await send({ ...gone, attachments: gone.attachments!.map(a => ({ ...a, made: { at: 't', asOf: true as const } })) })).success, false)
    assert.deepEqual(w.sends, [])

    fs.writeFileSync(w.html, '<p>12万円</p>')
    w.removeFails = false
    const now = await open()
    assert.equal(now.attachments!.some(a => a.sha256 === first.sha256), false)
    assert.deepEqual(now.attachments!.map(a => a.name), ['別紙.pdf', '提案書.pdf'])
    assert.match(text({ ...now, attachments: [...now.attachments!].reverse() }), /12万円/)
    assert.equal(w.printed, 1)
    assert.equal((await send(now)).success, true)
  } finally { done() }
})

test('a document still showing 「要確認」 is not sent in one press; filled in, it is; or the person says it may go so', async () => {
  const { w, open, send, sendAnyway, restart, done } = await world()
  try {
    fs.writeFileSync(w.html, '<p>回数（要確認：回数）</p><p>講師（要確認）</p>')
    await open()
    restart()
    const seen = await open()
    assert.equal(seen.attachments![0].made!.unfilled, 2)
    const refused = await send(seen)
    assert.ok(!refused.success && refused.code === 'UNFILLED_LEFT')
    assert.match(refused.error, /「提案書\.pdf」に「要確認」の印が残っています/)
    assert.deepEqual(w.sends, [])

    fs.writeFileSync(w.html, '<p>回数 2回</p><p>要確認事項はありません</p>')
    const clean = await open()
    assert.equal(clean.attachments![0].made!.unfilled, undefined)
    assert.equal((await send(clean)).success, true)

    fs.writeFileSync(w.html, '<p>回数（要確認：回数）</p>')
    const again = await open()
    assert.equal((await sendAnyway(again)).success, true)
    assert.equal((w.sends[1] as { leaveUnfilled?: boolean }).leaveUnfilled, true)
  } finally { done() }
})

test('the one press of a set takes the same refusal: a document changed since is not sent; read again it is; one that cannot be made again names the mail\'s own card', async () => {
  const { w, inSet, open, done } = await world()
  try {
    const seen = await open()
    assert.equal(await inSet(seen), null)
    fs.writeFileSync(w.html, '<p>12万円</p>')
    assert.equal((await inSet(seen))?.code, 'DOCUMENT_CHANGED')
    const now = await open()
    assert.equal(await inSet(now), null)
    fs.rmSync(w.html)
    const stuck = await inSet(await open())
    assert.equal(stuck?.code, 'DOCUMENT_CHANGED')
    assert.match(stuck!.error, /メールのカードから/)
  } finally { done() }
})
