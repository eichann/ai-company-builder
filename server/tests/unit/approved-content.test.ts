/**
 * 承認した中身 (`src/services/approved-content.ts`, design 「成果物の版と承認」 2026-12-18): only the gate makes approved
 * content and what the senders take; a copy or a forged value opens nothing; a mail is built from the approved version
 * alone and its files' bytes must be the approved ones; right before it leaves, a newer version or an erased text means
 * it is no longer approved. Over the real fixed-content service (an in-memory repository behind it).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { sourceFilesUnder } from '../../shared/testing/service-names'
import { createGoogleMail } from '../../src/adapters/google-mail'
import { memoryFixedPayloads } from '../helpers/approved'
import {
  approvedText, approveShown, chatReplyToSend, mailToSend, openChatReplyToSend, openMailToSend, stillApproved,
  type ApprovedContent, type MailToSend,
} from '../../src/services/approved-content'

const world = () => ({ fixed: memoryFixedPayloads() })

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const PDF = new TextEncoder().encode('%PDF-1.7\n見積書')
const MAIL = { from: 'sato@div.example', to: ['suzuki@a-corp.example'], cc: [], subject: 'お見積り', body: '見積書を添えます。', attachments: [{ name: '見積書.pdf', size: PDF.byteLength, sha256: sha(PDF) }] }
const build = (approved: ApprovedContent, bytes: Uint8Array = PDF) =>
  mailToSend(approved, { date: new Date(0), messageId: () => '<acb.1@div.example>', fileBytes: () => bytes })

describe('承認した中身', () => {
  it('承認した中身は関所だけが作る：見せたハッシュが最新の版のものでなければ作れない（古い版・本文が消えた版・形の違う指紋）', () => {
    const { fixed } = world()
    const v1 = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const v2 = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify({ ...MAIL, body: '直した本文' }))!
    expect(approveShown(fixed, 'c1', 'outbound_message', 'm1', v1.hash)).toEqual({ ok: false, reason: 'changed' })
    expect(approveShown(fixed, 'c1', 'outbound_message', 'm1', 'sha256:xyz')).toEqual({ ok: false, reason: 'bad-hash' })
    const r = approveShown(fixed, 'c1', 'outbound_message', 'm1', v2.hash)
    expect(r.ok && { version: r.approved.version, hash: r.approved.hash }).toEqual({ version: 2, hash: v2.hash })
    fixed.clearBodies('c1', 'outbound_message', ['m1'])
    expect(approveShown(fixed, 'c1', 'outbound_message', 'm1', v2.hash)).toEqual({ ok: false, reason: 'body-deleted' })
  })

  it('コピーや作り物の「承認した中身」では何も開けず、何も送れない', () => {
    const { fixed } = world()
    const v = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const r = approveShown(fixed, 'c1', 'outbound_message', 'm1', v.hash)
    if (!r.ok) throw new Error('approved')
    expect(approvedText(r.approved, 'c1')).toBe(JSON.stringify(MAIL))
    // Another company's name on the same proof opens nothing.
    expect(() => approvedText(r.approved, 'c2')).toThrow()
    const copy = { ...r.approved } as ApprovedContent
    expect(() => approvedText(copy, 'c1')).toThrow()
    expect(stillApproved(fixed, copy)).toBe(false)
    expect(() => build(copy)).toThrow()
    const forgedMail = { version: 1 } as unknown as MailToSend
    expect(() => openMailToSend(forgedMail, 'c1')).toThrow()
    const built = build(r.approved)
    if (!built.ok) throw new Error('built')
    expect(() => openMailToSend({ ...built.mail } as MailToSend, 'c1')).toThrow()
    // Approved in one company, it goes out through no other company's account.
    expect(() => openMailToSend(built.mail, 'c2')).toThrow()
    // What the adapter gets cannot be changed on the way (another message, another thread, another way).
    const opened = openMailToSend(built.mail, 'c1')
    expect(Object.isFrozen(opened)).toBe(true)
    expect(() => { (opened as { raw: string }).raw = 'other' }).toThrow()
    // A stand-in for the stored versions (answering whatever it likes) approves nothing.
    const standIn = { matches: () => ({ ok: true, row: { version: 1, hash: v.hash, canonical: '{}' } }), current: () => null } as never
    expect(() => approveShown(standIn, 'c1', 'outbound_message', 'm1', v.hash)).toThrow()
  })

  it('送るメールは承認した版の中身だけから組み立て、添えるファイルのバイトが承認と違えば作らない', () => {
    const { fixed } = world()
    const v = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const r = approveShown(fixed, 'c1', 'outbound_message', 'm1', v.hash)
    if (!r.ok) throw new Error('approved')
    expect(build(r.approved, new TextEncoder().encode('%PDF-1.7\n請求書'))).toEqual({ ok: false, reason: 'file-changed' })
    const built = build(r.approved)
    if (!built.ok) throw new Error('built')
    const opened = openMailToSend(built.mail, 'c1')
    expect(opened.upload).toBe(true)
    const message = Buffer.from(opened.raw, 'base64url').toString('utf8')
    expect(message).toContain('To: suzuki@a-corp.example')
    expect(message).toContain(Buffer.from('見積書を添えます。', 'utf8').toString('base64'))
    expect(message).toContain(Buffer.from(PDF).toString('base64'))
    // A chat reply is not a mail: the gate makes no mail of it, and a mail's content is no reply.
    const chat = fixed.fix('c1', 'outbound_message', 'm2', JSON.stringify({ from: 'sato@div.example', thread: { channel: 'C1', ts: '1.000100' }, body: '承知しました' }))!
    const rc = approveShown(fixed, 'c1', 'outbound_message', 'm2', chat.hash)
    if (!rc.ok) throw new Error('approved')
    expect(build(rc.approved)).toEqual({ ok: false, reason: 'not-a-mail' })
    expect(chatReplyToSend(r.approved)).toEqual({ ok: false, reason: 'not-a-reply' })
    const reply = chatReplyToSend(rc.approved)
    if (!reply.ok) throw new Error('reply')
    const openedReply = openChatReplyToSend(reply.reply, 'c1')
    expect(openedReply).toEqual({ companyId: 'c1', ref: { channelId: 'C1', threadTs: '1.000100' }, text: '承知しました' })
    expect(Object.isFrozen(openedReply.ref)).toBe(true)
    expect(() => openChatReplyToSend(reply.reply, 'c2')).toThrow()
  })

  it('送る直前の再確認：新しい版ができた・本文が消えたら、もう承認したものではない', () => {
    const { fixed } = world()
    const v = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const r = approveShown(fixed, 'c1', 'outbound_message', 'm1', v.hash)
    if (!r.ok) throw new Error('approved')
    expect(stillApproved(fixed, r.approved)).toBe(true)
    // The same text stored again is a new version (same hash): what was approved is no longer the newest.
    fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))
    expect(stillApproved(fixed, r.approved)).toBe(false)

    const w = world()
    const v2 = w.fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const r2 = approveShown(w.fixed, 'c1', 'outbound_message', 'm1', v2.hash)
    if (!r2.ok) throw new Error('approved')
    w.fixed.clearBodies('c1', 'outbound_message', ['m1'])
    expect(stillApproved(w.fixed, r2.approved)).toBe(false)
  })
})

/**
 * The senders behind the ports are adapters (adapters/google-mail.ts), which import no service: the composition hands
 * each one the gate's opener. A stand-in there (`m => m`) would send anything, so the wiring is checked here: every
 * call of the sender's factory in src/ passes the gate's own function, imported from services/approved-content.ts.
 */
function openerProblems(text: string, file: string, factory: string, dep: string, gateExport: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const gateNames = new Set<string>()
  const declared = new Map<string, number>()
  const problems: string[] = []
  let calls = 0
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && /(^|\/)services\/approved-content$/.test(node.moduleSpecifier.text)) {
      const bindings = node.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings) && !node.importClause?.isTypeOnly) {
        for (const el of bindings.elements) if ((el.propertyName ?? el.name).text === gateExport && !el.isTypeOnly) gateNames.add(el.name.text)
      }
    }
    // Any other binding of a name (a variable, a parameter, a function) could shadow the gate's import.
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isBindingElement(node)) && node.name && ts.isIdentifier(node.name)) {
      declared.set(node.name.text, (declared.get(node.name.text) ?? 0) + 1)
    }
    if (ts.isIdentifier(node) && node.text === factory && !ts.isImportSpecifier(node.parent)) {
      if (!(ts.isCallExpression(node.parent) && node.parent.expression === node)) problems.push(`${file}: ${factory} used other than called directly (an alias would hide a call)`)
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === factory) {
      calls++
      const arg = node.arguments[0]
      const props = arg && ts.isObjectLiteralExpression(arg) ? arg.properties : undefined
      const prop = props?.find(p => p.name && ts.isIdentifier(p.name) && p.name.text === dep)
      const value = prop && ts.isShorthandPropertyAssignment(prop) ? prop.name : prop && ts.isPropertyAssignment(prop) ? prop.initializer : undefined
      if (!props || props.some(p => ts.isSpreadAssignment(p)) || props.filter(p => p.name && ts.isIdentifier(p.name) && p.name.text === dep).length !== 1
        || !value || !ts.isIdentifier(value) || !gateNames.has(value.text)) {
        problems.push(`${file}: ${factory}(…) is not given ${gateExport} of services/approved-content.ts as ${dep} (one literal object, no spread)`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  for (const name of gateNames) if (declared.has(name)) problems.push(`${file}: ${name} is declared again here, shadowing the gate's import`)
  return calls === 0 ? [`${file}: no ${factory}(…) call`] : problems
}

describe('送る部品には関所の開け方だけを渡す', () => {
  const SRC = path.resolve(__dirname, '../../src')
  const callersOf = (factory: string) => sourceFilesUnder(SRC)
    .filter(f => !f.includes(`${path.sep}adapters${path.sep}`) && fs.readFileSync(f, 'utf8').includes(factory))

  it('Gmail の送り口は、組み立てで関所の openMailToSend を受け取る（ほかの関数を渡すと落ちる）', () => {
    const files = callersOf('createGoogleMail')
    expect(files.map(f => path.relative(SRC, f))).toEqual(['composition/connectors.ts'])
    for (const f of files) expect(openerProblems(fs.readFileSync(f, 'utf8'), path.relative(SRC, f), 'createGoogleMail', 'openMailToSend', 'openMailToSend')).toEqual([])
  })

  it('the wiring check is not blind: a stand-in, a renamed local or a missing dep fails', () => {
    const check = (body: string) => openerProblems(`import { openMailToSend } from '../services/approved-content'\nimport { openMailToSend as gate } from '../services/approved-content'\n${body}`, 'x.ts', 'createGoogleMail', 'openMailToSend', 'openMailToSend')
    expect(check('createGoogleMail({ request, companyData, openMailToSend })')).toEqual([])
    expect(check('createGoogleMail({ request, openMailToSend: gate })')).toEqual([])
    expect(check('createGoogleMail({ request, openMailToSend: m => m as never })')).toHaveLength(1)
    expect(check('const openIt = (m: never) => m\ncreateGoogleMail({ request, openMailToSend: openIt })')).toHaveLength(1)
    expect(check('createGoogleMail({ request, companyData })')).toHaveLength(1)
    expect(check('createGoogleMail({ request, openMailToSend, ...overrides })')).toHaveLength(1)
    expect(check('createGoogleMail({ openMailToSend, openMailToSend: m => m as never })')).toHaveLength(1)
    expect(check('function wire(openMailToSend: never) { return createGoogleMail({ openMailToSend }) }')).toHaveLength(1)
    expect(check('createGoogleMail({ openMailToSend })\nconst make = createGoogleMail\nmake({ openMailToSend: m => m })')).toHaveLength(1)
    expect(openerProblems(`import type { openMailToSend } from '../services/approved-content'\ncreateGoogleMail({ openMailToSend })`, 'x.ts', 'createGoogleMail', 'openMailToSend', 'openMailToSend')).toHaveLength(1)
    expect(openerProblems('const x = 1', 'x.ts', 'createGoogleMail', 'openMailToSend', 'openMailToSend')).toHaveLength(1)
  })

  it('関所の開け方を受け取った Gmail の送り口は、作り物のメールを送らない（Google に何も届かない）', async () => {
    const asked: unknown[] = []
    const mail = createGoogleMail({
      companyData: {} as never,
      openMailToSend,
      request: async (_co, _u, req) => { asked.push(req); return { ok: true, status: 200, json: {} } as never },
    })
    await expect(Promise.resolve().then(() => mail.send('c1', 'u1', { version: 1 } as unknown as MailToSend, {}))).rejects.toThrow()
    expect(asked).toEqual([])
  })
})
