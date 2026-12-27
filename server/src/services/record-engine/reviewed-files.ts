// これを外すと起きる事故：「見てもらう」で添えたファイルがあとで直されても OK が通り、誰も見ていない版が「OK 済み」になる（#1308）
/**
 * The OK of 「見てもらう」 bound to the versions handed over (design 12-18 §2-5, owner decisions 2026-12-19).
 *
 * A hand-over (`REVIEW_OKS`' `handedBy`, task: 終わったので見てもらう) keeps in its ledger entry the version of each file it
 * attached: a company file at a commit and its git blob id, a Drive file at its revision and the sha256 of its content.
 * Its OK (task: 完了にする from 確かめ中) is checked here, right before it is written:
 *
 * - every attached file is still that version — a company file's blob on the shared branch now is the one handed over;
 *   a Drive file, opened now with the **approver's own** Google permission, has the same revision and content (a Google
 *   document by its content alone: its `version:<n>` moves with changes nobody sees, google-drive.md) — else nothing is
 *   written: 409 `REVIEWED_FILE_CHANGED` (sending back stays possible, it is another action);
 * - a Drive file the approver cannot open through ACB → 403 `REVIEWED_FILE_CANNOT_OPEN` (nobody approves what they could
 *   not see);
 * - what cannot be told now (Google busy, git failing, the checker not wired) → 503 `REVIEWED_FILE_UNCHECKED`: never an
 *   OK on a guess;
 * - a hand-over with no file attached is not stopped (owner decision 4: the card says so in one line).
 *
 * What passed is the only `ReviewedAttachments` there is: the OK's entry copies those versions, so the ledger says which
 * versions the OK was for.
 *
 * An OK asked from a business screen (services/approvals.ts, `RecordActionApprovalPayload.files`) keeps the versions the
 * same way and is compared by the same rule (`compareVersions`), through the engine's `linkedFiles`. It is asked of whoever a rule names, so both looks are
 * the asker's own: the approver needs no Google connection of theirs, and is never told of a file they do not see.
 */
import type { LedgerAttachment, LedgerEntry } from '../../../shared/core/record-ledger'
import { handOverInForce, reviewHandOverOf } from '../../../shared/core/core-types'
import type { FixedFile } from '../../../shared/core/approvals'
import { findPrivateScope } from '../../../shared/core/permissions'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { driveLinkFileId, fileLinkKind, isOwnOnlyLinkTarget } from '../../../shared/core/records'
import type { RecordFileRepo } from '../../ports/record-files'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import type { EngineContext } from './context'

/** A Drive file as the member opens it now through ACB (their own Google permission). */
export type DriveVersionNow =
  | { kind: 'opened'; revisionId: string | null; sha256: string | null }
  | { kind: 'cannot-open' }
  | { kind: 'busy' }

/** How the engine reads a handed-over file's version now (composition: git and the Google connector). */
export interface HandedFileVersions {
  /**
   * The git blob id of `path` (inside `repo`) at `at` — a commit, or `'now'`: the shared branch's tip. Null when no file
   * is there (deleted, moved). Throws when git cannot tell.
   */
  blobAt(companyId: string, repo: RecordFileRepo, path: string, at: string): Promise<string | null>
  /** A Drive file opened now with `member`'s own permission (a live pick, their own put, or their own link of it). */
  driveNow(member: Member, fileId: string): Promise<DriveVersionNow>
}

export const REVIEWED_FILE_CHANGED = {
  error: '見てもらった後で、ファイルが変わりました。新しい版を見てもらうため、担当の人にもう一度「終わったので見てもらう」をしてもらってください（差し戻すこともできます）。',
  code: 'REVIEWED_FILE_CHANGED',
} as const
export const REVIEWED_FILE_CANNOT_OPEN = { error: 'ファイルを開けないので、共有を頼んでください', code: 'REVIEWED_FILE_CANNOT_OPEN' } as const
export const REVIEWED_FILE_UNCHECKED = {
  error: '添えたファイルを今は確かめられませんでした。少し待ってから、もう一度押してください。',
  code: 'REVIEWED_FILE_UNCHECKED',
} as const

declare const reviewedMark: unique symbol
/** The versions an OK was checked against, made only by `checkReviewedFiles`. */
export type ReviewedAttachments = ReadonlyArray<LedgerAttachment> & { readonly [reviewedMark]: true }

/**
 * The files the hand-over attached, when `action` is an OK of a hand-over (`REVIEW_OKS`) run from the state the hand-over
 * moves to: the hand-over in force (`handOverInForce`: the newest one no undo took back — an undone 差し戻す brings the
 * same review back, an undone hand-over is out). Null when the action is no such OK, or no hand-over is in force.
 */
export function handedFilesOf(type: string, action: string, def: TypeDefinition, state: string | null, ledger: () => LedgerEntry[]): LedgerAttachment[] | null {
  const handedBy = reviewHandOverOf(type, action)
  if (!handedBy) return null
  const handOver = Object.prototype.hasOwnProperty.call(def.actions, handedBy) ? def.actions[handedBy] : undefined
  if (!handOver?.to || state !== handOver.to) return null
  return handOverInForce(ledger(), handedBy)?.attachments ?? null
}

/** A company file's place: the repository it is in and its path there (a private folder's own repository inside it). */
export type FilePlace = (companyPath: string) => { repo: RecordFileRepo; path: string }

/** Where a company file is kept: a private folder's own repository for a path inside one, else the company's. */
export function filePlace(scopes: Parameters<typeof findPrivateScope>[0]): FilePlace {
  return path => {
    const priv = findPrivateScope(scopes, path)
    return priv?.repoId
      ? { repo: { kind: 'scope', repoId: priv.repoId }, path: path.slice(priv.path.length + 1) }
      : { repo: { kind: 'company' }, path }
  }
}

/**
 * The OK's check (see the file's head). `handed` is `handedFilesOf`'s answer; an empty list passes with nothing to copy.
 * `reads(path)`: the approver reads that company file now (one they cannot read is one they could not have looked at).
 * Drive files are asked first and company files last (git answers in milliseconds), so what is checked last is checked
 * closest to the write.
 */
export async function checkReviewedFiles(files: HandedFileVersions | undefined, member: Member, handed: readonly LedgerAttachment[], placeOf: FilePlace, reads: (companyPath: string) => boolean): Promise<Outcome<ReviewedAttachments>> {
  if (handed.length === 0) return ok([] as unknown as ReviewedAttachments)
  switch (await compareVersions(files, member, handed, placeOf, reads)) {
    case 'cannot-open': return refuse('forbidden', REVIEWED_FILE_CANNOT_OPEN.error, { code: REVIEWED_FILE_CANNOT_OPEN.code })
    case 'changed': return refuse('conflict', REVIEWED_FILE_CHANGED.error, { code: REVIEWED_FILE_CHANGED.code })
    case 'unchecked': return refuse('unavailable', REVIEWED_FILE_UNCHECKED.error, { code: REVIEWED_FILE_UNCHECKED.code })
    case 'same': return ok(handed.map(a => ({ ...a })) as unknown as ReviewedAttachments)
  }
}

/** `cannot-open`: `member` opens one no longer; `unchecked`: one could not be told now (Google busy, git failing). */
export type VersionsNow = 'same' | 'changed' | 'cannot-open' | 'unchecked'

/** Drive files are read this many at a time (each up to 10 MB in memory), all of them within this long: the app waits 30 s for a press. */
const DRIVE_AT_ONCE = 5
const DRIVE_WAIT_MS = 12_000

/** Each Drive file as `member` opens it now; one not answered within `DRIVE_WAIT_MS` is `busy` (it cannot be told now). */
async function openDrive(files: HandedFileVersions, member: Member, fileIds: readonly string[]): Promise<(fileId: string) => DriveVersionNow> {
  const left = [...new Set(fileIds)]
  const answers = new Map<string, DriveVersionNow>()
  let late = false
  const read = async () => {
    for (let id = left.shift(); id !== undefined && !late; id = left.shift()) answers.set(id, await files.driveNow(member, id))
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(DRIVE_AT_ONCE, left.length) }, read)),
      new Promise(done => { timer = setTimeout(done, DRIVE_WAIT_MS) }),
    ])
  } finally {
    late = true
    clearTimeout(timer)
  }
  const told = new Map(answers)
  return id => told.get(id) ?? { kind: 'busy' }
}

/**
 * Whether a revision says by itself which content it is: a binary file's `headRevisionId` (new bytes, new revision; a
 * rename or a move keeps it), never a Google document's `version:<n>`, which moves with changes nobody sees (google-drive.md).
 */
const revisionTells = (revisionId: string) => !revisionId.startsWith('version:')
/** Kept in place of a Google document's `version:<n>`: the number moves by itself, and the same request must stay the same one. */
const NO_REVISION = 'version:*'

/**
 * Whether every file is still the version kept, looked at now with `member`'s own permission: the one comparison. A file
 * kept without its content's sha256 (Excel, Word, an image: ACB reads no text of it) is compared by its revision.
 * `linkedNow`: the files the record links now — a company file kept that is no longer there passes when the record's
 * link followed it to another place with the same content (record-index.ts `followRenames`).
 */
export async function compareVersions(files: HandedFileVersions | undefined, member: Member, kept: ReadonlyArray<LedgerAttachment | FixedFile>, placeOf: FilePlace, reads: (companyPath: string) => boolean, linkedNow: readonly string[] = []): Promise<VersionsNow> {
  if (kept.length === 0) return 'same'
  if (!files) return 'unchecked'
  let changed = false
  let cannotOpen = false
  let unchecked = false
  const driveNow = await openDrive(files, member, kept.flatMap(a => ('kind' in a ? [a.fileId] : [])))
  for (const a of kept) {
    if (!('kind' in a)) continue
    const now = driveNow(a.fileId)
    if (now.kind === 'cannot-open') { cannotOpen = true; continue }
    if (now.kind === 'busy') { unchecked = true; continue }
    if (revisionTells(a.revisionId) && now.revisionId !== a.revisionId) { changed = true; continue }
    if (a.sha256 === null) continue
    if (now.sha256 === null) { unchecked = true; continue }
    if (now.sha256 !== a.sha256) changed = true
  }
  const blobNow = (companyPath: string) => { const { repo, path } = placeOf(companyPath); return files.blobAt(member.companyId, repo, path, 'now') }
  const keptPaths = new Set(kept.flatMap(a => ('kind' in a ? [] : [a.path])))
  const followed = linkedNow.filter(t => driveLinkFileId(t) === null && !keptPaths.has(t) && reads(t))
  // Each new place stands for one file kept: of two with the same content, one deleted is not the other one moved.
  const movedWith = async (blob: string) => {
    for (const [i, t] of followed.entries()) if (await blobNow(t) === blob) { followed.splice(i, 1); return true }
    return false
  }
  for (const a of kept) {
    if ('kind' in a) continue
    if (!reads(a.path)) { cannotOpen = true; continue }
    const { repo, path } = placeOf(a.path)
    try {
      const was = 'commit' in a ? a.blob ?? await files.blobAt(member.companyId, repo, path, a.commit) : a.blob
      const is = await blobNow(a.path)
      if (was === null || (is !== was && !(is === null && await movedWith(was)))) changed = true
    } catch {
      unchecked = true
    }
  }
  // A file the approver cannot open is said first (owner decision 2: only that sentence); then a changed version; then
  // what could not be told.
  return cannotOpen ? 'cannot-open' : changed ? 'changed' : unchecked ? 'unchecked' : 'same'
}

/** Most files whose version one OK request keeps (a Drive file is read for it); more are said on the card. */
const FIXED_FILES_MAX = 20

/** The files a record links that others than the linker may see at all: never one of a single person's own PC. */
function sharedFileTargets(links: ReadonlyArray<{ targetPath: string | null }>): string[] {
  return [...new Set(links.flatMap(l => (l.targetPath !== null && !isOwnOnlyLinkTarget(l.targetPath) ? [l.targetPath] : [])))]
}

const targetOf = (f: FixedFile): string => ('kind' in f ? `drive:${f.fileId}` : f.path)

/** The targets whose version `fixed` does not keep. */
function notFixed(targets: readonly string[], fixed: readonly FixedFile[] | undefined): string[] {
  const kept = new Set((fixed ?? []).map(targetOf))
  return targets.filter(t => !kept.has(t))
}

/**
 * Each target at the version `member` opens now. What cannot be told (not theirs to open, Google busy, a folder, not on
 * the server yet) is left out: asking for an OK never stops for it, and the card says it was not checked (`notFixed`).
 */
export async function fixVersions(files: HandedFileVersions | undefined, member: Member, targets: readonly string[], placeOf: FilePlace, reads: (companyPath: string) => boolean): Promise<FixedFile[]> {
  const fixed: FixedFile[] = []
  if (!files) return fixed
  const looked = targets.slice(0, FIXED_FILES_MAX)
  const driveNow = await openDrive(files, member, looked.flatMap(t => driveLinkFileId(t) ?? []))
  for (const target of looked) {
    const fileId = driveLinkFileId(target)
    if (fileId !== null) {
      const now = driveNow(fileId)
      if (now.kind !== 'opened' || !now.revisionId) continue
      const tells = revisionTells(now.revisionId)
      if (tells || now.sha256) fixed.push({ kind: 'drive', fileId, revisionId: tells ? now.revisionId : NO_REVISION, sha256: now.sha256 })
      continue
    }
    if (!reads(target)) continue
    const { repo, path } = placeOf(target)
    const blob = await files.blobAt(member.companyId, repo, path, 'now').catch(() => null)
    if (blob) fixed.push({ path: target, blob })
  }
  return fixed
}

/** The OK's own attachments: exactly the versions checked (a body naming files of its own is refused before). */
export function okAttachments(reviewed: ReviewedAttachments): LedgerAttachment[] {
  return reviewed.map(a => ({ ...a }))
}

/** A company file handed over, with its blob at the commit kept beside it (null: git could not tell; kept without). */
export async function withBlob(files: HandedFileVersions | undefined, companyId: string, a: { link: string; path: string; commit: string }, place: { repo: RecordFileRepo; path: string }): Promise<LedgerAttachment> {
  if (!files) return a
  try {
    const blob = await files.blobAt(companyId, place.repo, place.path, a.commit)
    return blob ? { ...a, blob } : a
  } catch {
    return a
  }
}

/**
 * The versions of the files a record links, for who keeps them with something of their own (an OK request, approvals.ts):
 * which files, where they are and who reads them are looked up here, as they are at the call. While the company's
 * records are off there are none to keep, and what was kept cannot be told.
 */
export function linkedFileVersions({ deps, companyData, open }: EngineContext) {
  const at = (member: Member, recordId: string) => {
    const o = open(member)
    return o && {
      targets: sharedFileTargets(o.records.linksFrom([recordId])), reads: o.reader.file,
      placeOf: filePlace(companyData.forCompany(member.companyId).scopes.listWithRules()),
    }
  }
  return {
    /** Each file at the version `member` opens now; what cannot be told is left out (`notKept` says so). */
    async keep(member: Member, recordId: string): Promise<FixedFile[]> {
      const now = at(member, recordId)
      return now ? fixVersions(deps.handedFiles, member, now.targets, now.placeOf, now.reads) : []
    },
    /** Whether every file kept is still that version, looked at now with `member`'s own permission. */
    async compare(member: Member, recordId: string, kept: readonly FixedFile[]): Promise<VersionsNow> {
      const now = at(member, recordId)
      return now ? compareVersions(deps.handedFiles, member, kept, now.placeOf, now.reads, now.targets) : 'unchecked'
    },
    /**
     * Whether a file `viewer` sees on the record has no version in `kept`. One they may not read is not there for them; a
     * Drive file's row is every reader's, without its name.
     */
    notKept(viewer: Member, recordId: string, kept: readonly FixedFile[] | undefined): boolean {
      const now = at(viewer, recordId)
      return !!now && notFixed(now.targets.filter(t => fileLinkKind(t) === 'drive' || now.reads(t)), kept).length > 0
    },
  }
}
