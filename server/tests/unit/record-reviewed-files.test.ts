/**
 * The OK of 「見てもらう」 bound to the versions handed over (design 12-18 §2-5, owner decisions 2026-12-19;
 * `services/record-engine/reviewed-files.ts`). The engine runs on a real database; the versions "now" come from a fake
 * (git and the approver's own Google permission are the composition's: the real git path is in
 * `tests/integration/records.test.ts`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, type ActorInput, type RecordEngine } from '../../src/services/record-engine'
import type { VerifiedDriveFile } from '../../src/services/record-engine/types'
import { checkReviewedFiles, compareVersions, fixVersions, type DriveVersionNow, type HandedFileVersions } from '../../src/services/record-engine/reviewed-files'
import type { Member } from '../../src/services/access'

const TS = '2026-12-19T00:00:00.000Z'
const CO = 'g'
const PEOPLE = ['u-owner', 'u-alice', 'u-bob']
const FILE_ID = '1AbCdEfGhIjKlMnOpQrStUv'
const SHA = 'a'.repeat(64)
const DRIVE: VerifiedDriveFile = { fileId: FILE_ID, revisionId: 'rev-1', name: '提案書', mimeType: 'application/pdf', sha256: SHA }
const PATH = '営業部/提案書.md'
const COMMIT = 'c'.repeat(40)
const BLOB = 'b'.repeat(40)

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let tick = 0
const m = (userId: string): Member => ({ companyId: CO, userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN: ActorInput = { kind: 'human' }

/** What each file is now: the Drive file as each member opens it, the company file's blob at a commit or now. */
let driveNow: (member: Member) => DriveVersionNow
let blobs: Record<string, string | null>
let asked: string[]
/** Members who left the company (meanwhile). */
const left = new Set<string>()
const files: HandedFileVersions = {
  blobAt: async (_c, _r, path, at) => {
    if (path !== PATH) return null
    if (!(at in blobs)) throw new Error('git failed')
    return blobs[at]
  },
  driveNow: async (member) => { asked.push(member.userId); return driveNow(member) },
}

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

function build(handedFiles: HandedFileVersions | undefined) {
  engine = createRecordEngine({
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock: { now: () => `2026-12-19T00:00:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 },
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    ...(handedFiles ? { handedFiles } : {}),
    managedFolders: () => [],
    isMember: (_c, userId) => PEOPLE.includes(userId) && !left.has(userId),
    roleOf: (_c, userId) => (left.has(userId) ? null : userId === 'u-owner' ? 'owner' : PEOPLE.includes(userId) ? 'member' : null),
    notify: () => {},
    hasCompanyFolder: () => true,
  })
}

beforeEach(() => {
  tick = 0
  asked = []
  left.clear()
  driveNow = () => ({ kind: 'opened', revisionId: 'rev-1', sha256: SHA })
  blobs = { [COMMIT]: BLOB, now: BLOB }
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${CO}-root`, CO, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${CO}-root-r`, `${CO}-root`, TS)
  source.forCompany(CO).records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(source.forCompany(CO).records, TS)
  build(files)
})

const versionOf = (id: string) => source.forCompany(CO).records.ledger(id).at(-1)!.version

/** alice asked bob; bob links a Drive file and a company file and hands it to alice to look at (with them, or none). */
async function handedOver(attach: 'drive' | 'company' | 'none', revisionId = 'rev-1') {
  const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '提案書を作る', fields: { assignee: 'u-bob' }, links: { files: [PATH] } })).record
  ok(engine.fileLink(m('u-bob'), HUMAN, t.id, 'link', { target: { kind: 'drive', fileId: FILE_ID }, expectedVersion: versionOf(t.id) }, { ...DRIVE, revisionId }))
  const attachments = attach === 'drive' ? [{ link: 'files', target: { kind: 'drive', fileId: FILE_ID } }]
    : attach === 'company' ? [{ link: 'files', path: PATH, commit: COMMIT }] : undefined
  const review = ok(await engine.act(m('u-bob'), HUMAN, t.id, 'request_review', {
    expectedVersion: versionOf(t.id), args: { reviewer: 'u-alice' }, ...(attachments ? { attachments } : {}),
  }))
  asked = []
  return { id: t.id, review }
}
const okBy = (who: string, id: string) => engine.act(m(who), HUMAN, id, 'complete', { expectedVersion: versionOf(id), note: '問題なし' })

describe('「見てもらう」の OK は、添えたファイルの版に結びつく', () => {
  it('見てもらった後にファイルが変わったら、OK は止まる（差し戻しはできる）', async () => {
    const { id } = await handedOver('drive')
    // A new revision in Drive (the fingerprint of a binary file is its revision and its content).
    driveNow = () => ({ kind: 'opened', revisionId: 'rev-2', sha256: SHA })
    const before = versionOf(id)
    for (const who of ['u-alice', 'u-bob']) {
      const r = await okBy(who, id)
      expect(r).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'REVIEWED_FILE_CHANGED' } })
      expect(JSON.stringify(r)).toContain('ファイルが変わりました')
    }
    expect(versionOf(id)).toBe(before)
    expect(ok(await engine.act(m('u-alice'), HUMAN, id, 'send_back', { expectedVersion: before, note: '新しい版で見せてください' })).record.state).toBe('in_progress')
  })

  it('同じ版の中身だけ変わっても止まる（版の印が同じでも中身の指紋で見る）', async () => {
    const { id } = await handedOver('drive')
    driveNow = () => ({ kind: 'opened', revisionId: 'rev-1', sha256: 'd'.repeat(64) })
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_CHANGED' } })
  })

  it('変わっていなければ OK でき、OK の行にどの版への OK かが残る。確かめるのは OK する人の Google の許可で', async () => {
    const { id } = await handedOver('drive')
    const done = ok(await okBy('u-alice', id))
    expect(done.record.state).toBe('done')
    expect(done.entry.attachments).toEqual([{ link: 'files', kind: 'drive', fileId: FILE_ID, revisionId: 'rev-1', sha256: SHA }])
    expect(asked).toEqual(['u-alice'])
  })

  it('開けないファイルには OK できない', async () => {
    const { id } = await handedOver('drive')
    driveNow = () => ({ kind: 'cannot-open' })
    const r = await okBy('u-alice', id)
    expect(r).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'REVIEWED_FILE_CANNOT_OPEN', error: 'ファイルを開けないので、共有を頼んでください' } })
    expect(versionOf(id)).toBe(3)
  })

  it('ファイルを添えない見てもらうは、一行の注意だけで OK できる（確かめる道が無くても止めない）', async () => {
    build(undefined)
    const { id } = await handedOver('none')
    expect(ok(await okBy('u-alice', id)).record.state).toBe('done')
  })

  it('Google ドキュメントは中身で比べる：見えない数え直しで版の番号が進んでも止めず、中身が変われば止める', async () => {
    driveNow = () => ({ kind: 'opened', revisionId: 'version:3', sha256: SHA })
    const { id } = await handedOver('drive', 'version:3')
    driveNow = () => ({ kind: 'opened', revisionId: 'version:9', sha256: 'd'.repeat(64) })
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_CHANGED' } })
    driveNow = () => ({ kind: 'opened', revisionId: 'version:9', sha256: SHA })
    expect(ok(await okBy('u-alice', id)).record.state).toBe('done')
  })

  it('今は確かめられないときは、推測で OK しない（Google が混んでいる・中身が読めない・確かめる道が無い）', async () => {
    const { id } = await handedOver('drive')
    driveNow = () => ({ kind: 'busy' })
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, kind: 'unavailable', body: { code: 'REVIEWED_FILE_UNCHECKED' } })
    driveNow = () => ({ kind: 'opened', revisionId: 'rev-1', sha256: null })
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_UNCHECKED' } })
    build(undefined)
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_UNCHECKED' } })
  })

  it('全社フォルダのファイルは git の中身の印で比べる：見てもらうときに印を残し、変わったら OK は止まる', async () => {
    const { id, review } = await handedOver('company')
    expect(review.entry.attachments).toEqual([{ link: 'files', path: PATH, commit: COMMIT, blob: BLOB }])
    blobs.now = 'e'.repeat(40)
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_CHANGED' } })
    blobs.now = null // deleted since
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_CHANGED' } })
    blobs.now = BLOB
    expect(ok(await okBy('u-alice', id)).entry.attachments).toEqual([{ link: 'files', path: PATH, commit: COMMIT, blob: BLOB }])
  })

  it('差し戻した後は見てもらう前と同じ：担当が自分で完了にするのは、古い版の確かめを受けない（確かめ中の OK だけが結びつく）', async () => {
    const { id } = await handedOver('drive')
    driveNow = () => ({ kind: 'opened', revisionId: 'rev-2', sha256: 'd'.repeat(64) })
    ok(await engine.act(m('u-alice'), HUMAN, id, 'send_back', { expectedVersion: versionOf(id), note: '直してください' }))
    expect(ok(await okBy('u-bob', id)).record.state).toBe('done')
    expect(asked).toEqual([])
  })

  it('取り消しで戻った確かめ中は、その見てもらう（ファイルつき）の版で確かめる（後の見てもらうを取り消しても、確かめは外れない）', async () => {
    const { id } = await handedOver('drive')
    const sentBack = ok(await engine.act(m('u-alice'), HUMAN, id, 'send_back', { expectedVersion: versionOf(id), note: '直してください' })).entry!.version
    const again = ok(await engine.act(m('u-bob'), HUMAN, id, 'request_review', { expectedVersion: versionOf(id), args: { reviewer: 'u-alice' } })).entry!.version
    ok(engine.undo(m('u-bob'), HUMAN, id, { version: again, expectedVersion: versionOf(id) }))
    ok(engine.undo(m('u-alice'), HUMAN, id, { version: sentBack, expectedVersion: versionOf(id) }))
    asked = []
    driveNow = () => ({ kind: 'opened', revisionId: 'rev-2', sha256: SHA })
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_CHANGED' } })
    expect(asked).toEqual(['u-alice'])
  })

  it('見てもらうときの版は、そのとき開いた今の版（つないだ時の版ではない）', async () => {
    driveNow = () => ({ kind: 'opened', revisionId: 'rev-7', sha256: 'f'.repeat(64) })
    const { review } = await handedOver('drive')
    expect(review.entry!.attachments).toEqual([{ link: 'files', kind: 'drive', fileId: FILE_ID, revisionId: 'rev-7', sha256: 'f'.repeat(64) }])
  })

  it('OK には見てもらった版だけが付く：別のファイルを添えた OK は書かない', async () => {
    const { id } = await handedOver('drive')
    const r = await engine.act(m('u-alice'), HUMAN, id, 'complete', { expectedVersion: versionOf(id), note: '問題なし', attachments: [{ link: 'files', path: PATH, commit: COMMIT }] })
    expect(r).toMatchObject({ ok: false, body: { code: 'ATTACHMENTS_WITH_REVIEWED_OK' } })
    expect(versionOf(id)).toBe(3)
  })

  it('OK する人が読めない全社フォルダのファイル（ほかの人の .personal/ など）は、開けないファイルとして OK できない', async () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '下書きを見る', fields: { assignee: 'u-bob' } })).record
    const own = '営業部/.personal/bob-下書き.md'
    ok(engine.fileLink(m('u-bob'), HUMAN, t.id, 'link', { path: own, expectedVersion: versionOf(t.id) }))
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'request_review', {
      expectedVersion: versionOf(t.id), args: { reviewer: 'u-alice' }, attachments: [{ link: 'files', path: own, commit: COMMIT }],
    }))
    expect(await okBy('u-alice', t.id)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_CANNOT_OPEN' } })
  })

  it('確かめている間に会社を離れた人の OK は書かない', async () => {
    const { id } = await handedOver('drive')
    driveNow = (member) => { left.add(member.userId); return { kind: 'opened', revisionId: 'rev-1', sha256: SHA } }
    const before = versionOf(id)
    expect(await okBy('u-alice', id)).toMatchObject({ ok: false, body: { code: 'RECORD_NOT_FOUND' } })
    expect(versionOf(id)).toBe(before)
  })

  it('差し戻して、もう一度見てもらうと、新しい版への OK になる', async () => {
    const { id } = await handedOver('drive')
    driveNow = () => ({ kind: 'opened', revisionId: 'rev-2', sha256: 'd'.repeat(64) })
    ok(await engine.act(m('u-alice'), HUMAN, id, 'send_back', { expectedVersion: versionOf(id), note: '直してください' }))
    // bob links the new version (taken off and linked again: the kept facts are the new ones) and hands it over again.
    ok(engine.fileLink(m('u-bob'), HUMAN, id, 'unlink', { target: { kind: 'drive', fileId: FILE_ID }, expectedVersion: versionOf(id) }))
    ok(engine.fileLink(m('u-bob'), HUMAN, id, 'link', { target: { kind: 'drive', fileId: FILE_ID }, expectedVersion: versionOf(id) }, { ...DRIVE, revisionId: 'rev-2', sha256: 'd'.repeat(64) }))
    ok(await engine.act(m('u-bob'), HUMAN, id, 'request_review', {
      expectedVersion: versionOf(id), args: { reviewer: 'u-alice' }, attachments: [{ link: 'files', target: { kind: 'drive', fileId: FILE_ID } }],
    }))
    expect(ok(await okBy('u-alice', id)).entry.attachments).toEqual([{ link: 'files', kind: 'drive', fileId: FILE_ID, revisionId: 'rev-2', sha256: 'd'.repeat(64) }])
  })
})

describe('the check alone', () => {
  it('an attachment kept before blobs were (none beside its commit) is compared through its commit', async () => {
    const placeOf = (p: string) => ({ repo: { kind: 'company' } as const, path: p })
    const reads = () => true
    const old = [{ link: 'files', path: PATH, commit: COMMIT }]
    expect((await checkReviewedFiles(files, m('u-alice'), old, placeOf, reads)).ok).toBe(true)
    blobs.now = 'e'.repeat(40)
    expect(await checkReviewedFiles(files, m('u-alice'), old, placeOf, reads)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_CHANGED' } })
    // git failing is never read as "unchanged"
    delete blobs.now
    expect(await checkReviewedFiles(files, m('u-alice'), old, placeOf, reads)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_UNCHECKED' } })
  })

  it('a file the approver cannot open is said before a changed one (owner decision 2: only that sentence)', async () => {
    const placeOf = (p: string) => ({ repo: { kind: 'company' } as const, path: p })
    blobs.now = 'e'.repeat(40)
    driveNow = () => ({ kind: 'cannot-open' })
    const both = [{ link: 'files', path: PATH, commit: COMMIT, blob: BLOB }, { link: 'files', kind: 'drive' as const, fileId: FILE_ID, revisionId: 'rev-1', sha256: SHA }]
    expect(await checkReviewedFiles(files, m('u-alice'), both, placeOf, () => true)).toMatchObject({ ok: false, body: { code: 'REVIEWED_FILE_CANNOT_OPEN' } })
  })
})

describe('reading many Drive files at one press', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `1DriveFileNumber${String(i).padStart(6, '0')}`)
  const kept = ids.map(fileId => ({ kind: 'drive' as const, fileId, revisionId: 'rev-1', sha256: SHA }))
  const place = (path: string) => ({ repo: { kind: 'company' as const }, path })
  const answering = (ms: (fileId: string) => number) => {
    const now = { open: 0, most: 0, asked: 0 }
    const reading: HandedFileVersions = {
      blobAt: async () => null,
      driveNow: async (_m, fileId) => {
        now.asked += 1
        now.most = Math.max(now.most, ++now.open)
        await new Promise(done => setTimeout(done, ms(fileId)))
        now.open -= 1
        return { kind: 'opened', revisionId: 'rev-1', sha256: SHA }
      },
    }
    return { now, reading }
  }

  it('a few at a time, each once: every one is told in the time a few take', async () => {
    vi.useFakeTimers()
    try {
      const { now, reading } = answering(() => 1000)
      const told = compareVersions(reading, m('u-bob'), kept, place, () => true)
      await vi.advanceTimersByTimeAsync(4000)
      expect(await told).toBe('same')
      expect(now).toEqual({ open: 0, most: 5, asked: 20 })
    } finally { vi.useRealTimers() }
  })

  it('one that never answers holds nobody past the time an app waits: not checked, and nothing more is asked', async () => {
    vi.useFakeTimers()
    try {
      const { now, reading } = answering(() => 60_000)
      const told = compareVersions(reading, m('u-bob'), kept, place, () => true)
      const fixed = fixVersions(answering(id => (id === ids[0] ? 60_000 : 10)).reading, m('u-bob'), ids.map(id => `drive:${id}`), place, () => true)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await told).toBe('unchecked')
      expect((await fixed).map(f => ('kind' in f ? f.fileId : ''))).toEqual(ids.slice(1))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(now.asked).toBe(5)
    } finally { vi.useRealTimers() }
  })
})
