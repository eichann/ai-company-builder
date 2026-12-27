/**
 * The checked rows of a mail read (`services/readable-row.ts`), who may read a mail (`services/mail/mail-reading.ts`, moved
 * out of approval-access.ts) and where the AI's record from a received message goes (`record-engine/ai-placement.ts`).
 * #1270 F01 / F02. The decisions, in the owner's words, are the test names; each guard was broken once in the PR.
 */
import { describe, expect, it } from 'vitest'
import { concernedReadingOf } from '../../src/services/approval-access'
import { BY_PLACE, recordReader, recordReaders, type ConcernedReading, type RecordAccessRow } from '../../src/services/record-access'
import { openReadable, readRow, readableRows, whoAndWhenOnlySummary, type ReadableRow, type WhoAndWhenField } from '../../src/services/readable-row'
import { readByEveryone } from '../../src/services/records'
import { placeFromMessageForAi, writtenPlaceOf } from '../../src/services/record-engine/ai-placement'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { RecordRow, RecordStateRow } from '../../src/ports/records'
import type { ScopeWithRules } from '../../shared/core/permissions'
import { MAIL_STUB_FIELDS, MAIL_STUB_NOTICE } from '../../shared/core/mail-visibility'

const CO = 'co-a'
const alice = { companyId: CO, userId: 'u-alice', role: 'member' }
const bob = { companyId: CO, userId: 'u-bob', role: 'member' }
const approver = { companyId: CO, userId: 'u-approver', role: 'admin' }
/** The company root, read by everyone: only the mail rule decides below. */
const open: ScopeWithRules[] = [{ id: 's-root', path: '', kind: 'company', departmentId: null, repoId: null, rules: [{ id: 'r', subjectType: 'everyone', subjectId: null, canRead: true, canWrite: true }] }]
const SECRET_SUBJECT = '極秘の値引きのご相談'
const row = (id: string, type: string, over: Partial<RecordRow> = {}): RecordRow => ({
  id, type, typeVersion: 1, scopeId: null, path: null, folder: '', personalOwner: null, members: null, audience: null,
  title: SECRET_SUBJECT, summary: `本文の一部：${SECRET_SUBJECT}`, createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z', removedAt: null, ...over,
})
const MAIL = row('outbound_message-0001aa', 'outbound_message')
const APPROVAL = row('approval-0001aa', 'approval')
const MAIL_FIELDS = {
  requested_by: 'u-alice', sent_at: '2026-12-18T01:00:00.000Z', channel: 'email', subject: SECRET_SUBJECT,
  body: `BODY-MARK ${SECRET_SUBJECT}`, to: 'boss@partner.example', from_address: 'boss@partner.example', attachments: '["見積.pdf"]',
}
const STATE: RecordStateRow = { recordId: MAIL.id, state: 'sent', fields: JSON.stringify(MAIL_FIELDS), version: 3, updatedAt: '2026-12-18T01:00:00.000Z' }
const records = { states: (ids: string[]) => (ids.includes(MAIL.id) ? [STATE] : []) }

/**
 * One company's storage, as the mail rule reads it: a mail alice sent (a send started) to an outside address only. Only
 * what `mail-reading.ts` asks is here.
 */
const companyData = {
  forCompany: () => ({
    records: {
      stateFields: (ids: string[]) => ids.filter(id => id === MAIL.id).map(recordId => ({ recordId, state: 'sent', version: 3, updatedAt: STATE.updatedAt, values: { requested_by: 'u-alice' } })),
      linksFrom: () => [],
    },
    outbound: {
      withStartedSend: (ids: string[]) => ids.filter(id => id === MAIL.id),
      startedSendRecipients: (ids: string[]) => ids.filter(id => id === MAIL.id).map(messageId => ({ messageId, emails: ['boss@partner.example'] })),
      receiptsOf: () => [],
    },
    inbox: { reachedOf: () => [], receivedOn: () => [] },
  }),
} as unknown as CompanyDataSource
/** Approval requests: the approver (and only they) is among a request's people. */
const approvals = { reading: (m: { userId: string }) => ({ reads: () => m.userId === 'u-approver', prime: () => {} }) }
const rule = concernedReadingOf(companyData, approvals, { visibility: () => 'parties_notice', emailOf: () => null })
const readerOf = (m: typeof alice) => recordReader(m, open, rule)

describe('確かめた行（読めると確かめた行）', () => {
  it('確かめた行は、確かめた本人にしか開けない（ほかの人・ほかの会社・ほかの記録には使い回せない）— a proof opens only for its member and its record', () => {
    const read = readRow(readerOf(alice), alice, records, MAIL)
    expect(read.kind).toBe('readable')
    if (read.kind !== 'readable') return
    expect(openReadable(read.proof, alice, MAIL.id)).toBe(MAIL)
    expect(() => openReadable(read.proof, bob, MAIL.id)).toThrow(/another member/)
    expect(() => openReadable(read.proof, { ...alice, companyId: 'co-b' }, MAIL.id)).toThrow(/another member/)
    expect(() => openReadable(read.proof, alice, 'outbound_message-0002bb')).toThrow(/another record/)
  })

  it('写した証明や作った証明では、何も開けない — a copied or made-up proof opens nothing', () => {
    const read = readRow(readerOf(alice), alice, records, MAIL)
    if (read.kind !== 'readable') throw new Error('expected readable')
    // A test may build a fake one to show it is refused; in src the lint refuses this cast (gates.mjs).
    const copied = { ...read.proof } as ReadableRow
    expect(() => openReadable(copied, alice, MAIL.id)).toThrow(/not made by readRow/)
    expect(() => openReadable({ recordId: MAIL.id } as unknown as ReadableRow, alice, MAIL.id)).toThrow(/not made by readRow/)
  })

  it('消した記録は、だれにも読めない — a removed row is none', () => {
    expect(readRow(readerOf(alice), alice, records, { ...MAIL, removedAt: '2026-12-18T02:00:00.000Z' }).kind).toBe('none')
  })

  it('ほかの人の読み手や、場所だけを見る読み手では、確かめた行を作れない — another member\'s reader, or one that asks the place alone, makes no checked row', () => {
    expect(() => readRow(readerOf(alice), bob, records, MAIL)).toThrow(/another member/)
    expect(() => readRow(readerOf(alice), { ...alice, companyId: 'co-b' }, records, MAIL)).toThrow(/another member/)
    expect(() => readRow(recordReader(bob, open, BY_PLACE), bob, records, MAIL)).toThrow(/places alone/)
  })
})

describe('誰からいつだけの行', () => {
  it('当事者でない人には、送ったメールは「誰が・いつ」だけ。件名・本文・宛先・添付は見えない — a member who is not a party gets who and when only', () => {
    const read = readRow(readerOf(bob), bob, records, MAIL)
    expect(read.kind).toBe('who-and-when-only')
    if (read.kind !== 'who-and-when-only') return
    const shown = JSON.stringify(read.row)
    for (const hidden of [SECRET_SUBJECT, 'boss@partner.example', '見積.pdf', 'BODY-MARK']) expect(shown).not.toContain(hidden)
    expect(read.row.title).toBe('メールを送りました')
    expect(read.row.reducedNotice).toBe(MAIL_STUB_NOTICE)
  })

  it('誰からいつだけの行は、許された項目だけで新しく作る（元の行に隠した項目が残らない）— built new from the allowed fields only', () => {
    const shown = whoAndWhenOnlySummary(MAIL, STATE)
    expect(Object.keys(shown).sort()).toEqual(['fields', 'id', 'path', 'reduced', 'reducedNotice', 'state', 'summary', 'title', 'type', 'typeVersion', 'updatedAt', 'version'])
    expect(Object.keys(shown.fields).every(k => MAIL_STUB_FIELDS.includes(k))).toBe(true)
    expect(shown.fields).toEqual({ requested_by: 'u-alice', sent_at: '2026-12-18T01:00:00.000Z', channel: 'email' })
    expect(shown.summary).toBe('')
    expect(shown.path).toBeNull()
    // The type's list of fields is the rule's list (`WhoAndWhenField` and `MAIL_STUB_FIELDS`).
    const typed: Record<WhoAndWhenField, true> = { requested_by: true, assignee: true, sent_at: true, channel: true, occurred_at: true }
    expect(Object.keys(typed).sort()).toEqual([...MAIL_STUB_FIELDS].sort())
  })

  it('一覧でも、全部読める行だけが中身つきで返る — a list keeps only rows read in full', () => {
    expect(readableRows(readerOf(bob), bob, records, [MAIL, APPROVAL]).map(r => r.id)).toEqual([])
    expect(readableRows(readerOf(alice), alice, records, [MAIL]).map(r => r.id)).toEqual([MAIL.id])
  })
})

describe('承認とメールの読み方（判定はメールの領域、承認はそれを呼ぶだけ）', () => {
  it('承認者は承認に要る中身だけ見える。承認できる人でも、当事者でないメールは「送ったこと」まで — the approver reads the request, not the mail', () => {
    expect(readRow(readerOf(approver), approver, records, APPROVAL).kind).toBe('readable')
    expect(readRow(readerOf(approver), approver, records, MAIL).kind).toBe('who-and-when-only')
    // And someone who is not among the request's people does not read the request at all.
    expect(readRow(readerOf(bob), bob, records, APPROVAL).kind).toBe('none')
  })

  it('送った人は、自分のメールを全部読める — the sender reads all of it', () => {
    expect(readRow(readerOf(alice), alice, records, MAIL).kind).toBe('readable')
  })
})

describe('来た連絡から AI が作る物の置き場所（#1270 F02）', () => {
  const nothingAsked = { pluginType: false, members: null, folder: null, companySaid: false }

  it('来た連絡から AI が作る物は、本人だけ。それ以外の置き場所は作れない — the only place is the member\'s own', () => {
    const placed = placeFromMessageForAi(alice, nothingAsked)
    expect(placed).not.toBeNull()
    expect(writtenPlaceOf(placed!, alice)).toEqual({ folder: null, personalOwner: 'u-alice', members: null })
  })

  it('部署・決まった人・全社・本人だけにできない種類を AI が頼んでも、広げずに断る — anything wider is refused, never narrowed quietly', () => {
    expect(placeFromMessageForAi(alice, { ...nothingAsked, folder: '営業' })).toBeNull()
    expect(placeFromMessageForAi(alice, { ...nothingAsked, members: ['u-bob'] })).toBeNull()
    expect(placeFromMessageForAi(alice, { ...nothingAsked, companySaid: true })).toBeNull()
    expect(placeFromMessageForAi(alice, { ...nothingAsked, pluginType: true })).toBeNull()
  })

  it('ある人のために決めた置き場所は、ほかの人の記録には使えない — decided for one member, refused for another', () => {
    const placed = placeFromMessageForAi(alice, nothingAsked)!
    expect(() => writtenPlaceOf(placed, bob)).toThrow(/another member/)
    expect(() => writtenPlaceOf(placed, { ...alice, companyId: 'co-b' })).toThrow(/another member/)
  })
})

describe('the rows all of several people read', () => {
  const people = ['u-a', 'u-b', 'u-c'].map(userId => ({ companyId: 'co', userId, role: 'member' as const }))
  const mail = (id: string) => row(id, 'outbound_message')
  const [all, notB, onlyA] = [mail('all'), mail('not-b'), mail('only-a')]
  const reads: Record<string, string[]> = { 'u-a': ['all', 'not-b', 'only-a'], 'u-b': ['all'], 'u-c': ['all', 'not-b'] }
  /** As the mail's own rule: what was read for one person is kept in their reader; asked of a row it was not handed, it reads it alone. */
  const counted = () => {
    const made: string[] = []
    let alone = 0
    const concerned: ConcernedReading = m => {
      made.push(m.userId)
      const facts = new Map<string, boolean>()
      const learn = (r: RecordAccessRow) => facts.set(r.id, reads[m.userId].includes(r.id))
      return { reads: r => { if (!facts.has(r.id)) { alone++; learn(r) } return facts.get(r.id) === true }, prime: rows => rows.forEach(learn) }
    }
    return { concerned, made, alone: () => alone }
  }

  it('the same answer as asking each person of each row, whoever is asked first', () => {
    const rows = [all, notB, onlyA, row('task-0001aa', 'task'), row('mine', 'task', { personalOwner: 'u-a' }), row('listed', 'task', { members: ['u-a', 'u-b'] })]
    for (const order of [people, [...people].reverse()]) {
      const { concerned } = counted()
      const each = rows.filter(r => recordReaders('co', r, order, open, concerned).length === order.length)
      expect(readByEveryone(records, rows, order, open, concerned)).toEqual(each)
      expect(each.map(r => r.id)).toEqual(['all', 'task-0001aa'])
    }
  })
  it('one reader a person, its facts read for all the rows at once; nobody more once no row is left', () => {
    const c = counted()
    readByEveryone(records, [all, notB, onlyA], people, open, c.concerned)
    expect([c.made, c.alone()]).toEqual([['u-a', 'u-b', 'u-c'], 0])
    const none = counted()
    expect(readByEveryone(records, [onlyA], people, open, none.concerned)).toEqual([])
    expect(none.made).toEqual(['u-a', 'u-b'])
  })
  it('the company\'s data is opened for a person only for the kind of row they are asked of, once however many rows', () => {
    const opened = { mail: 0, approval: 0 }
    const counting = concernedReadingOf(
      { forCompany: (c: string) => { opened.mail++; return companyData.forCompany(c) } } as unknown as CompanyDataSource,
      { reading: m => { opened.approval++; return approvals.reading(m) } }, { visibility: () => 'parties_notice', emailOf: () => null })
    const asked = (rows: RecordRow[]) => { opened.mail = 0; opened.approval = 0; readByEveryone(records, rows, [alice], open, counting); return { ...opened } }
    expect(asked([row('task-0001aa', 'task'), row('task-0002aa', 'task')])).toEqual({ mail: 0, approval: 0 })
    expect(asked([MAIL, row('outbound_message-0002aa', 'outbound_message')])).toEqual({ mail: 1, approval: 0 })
    expect(asked([APPROVAL, row('approval-0002aa', 'approval')])).toEqual({ mail: 0, approval: 1 })
  })
})
