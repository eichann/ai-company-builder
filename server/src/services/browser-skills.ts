/**
 * 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval"; redesign step ⑥, design memo §3 I3–I5,
 * §5, §6-3, §10, §11; owner decisions 2026-11-25). A company Skill may carry `browser.yaml` (shared/core/browser-skill.ts);
 * the AI may write only within an **approved** version of it, and **the server decides**:
 *
 * - **The server reads the Skill itself** (`BrowserSkillSource`: the company repository's shared branch, or the Skill
 *   shelf for a company without the shared folder) — never content an app sent. The approval key is `sha256:` of
 *   `browser.yaml`; the whole folder's fingerprint (`git:<tree>` / `shelf:<version>`) tells a change of the other files.
 * - **Approving**: an owner / admin approves exactly the declaration they saw (`declarationHash`, compare-and-set against
 *   what the server reads now), `per_run` (each run's card) or `pre_approved` (no card). Only a skill's latest approval
 *   counts, and only for its hash. **Revoking** any time (owner / admin).
 * - **A changed declaration needs approving again** — unless an owner / admin made the change (the pusher as git-http
 *   authenticated it and the push checker accepted it, or the shelf's publisher): that counts as approving it (`edited`,
 *   who is kept). A change by anyone else (「Skill を直せる人」) waits, and owners / admins are told. An approval taken back
 *   stays taken back whoever edits next.
 * - **Only the other files changed** (the steps' text, site notes): nothing is blocked. Owners / admins are told
 *   「手順が直りました」 once per version (`textChanged`: the folder moved since the approval itself, `approved_files`, so a
 *   change before the first run is told too) and see it in the list until someone approves again; the admin page shows
 *   today's steps, who changed them when, and the steps the approval saw (`steps`). A run of a pre-approved Skill shows
 *   its card for the text alone **only** when the text moved since the approval and the version holds somebody else's
 *   text (owner decision 2026-12-23, review of #1653): whose text a version holds is kept at the sync and carried from the
 *   version before it (`textOfAfter`), so a change stays known under a later one; owners / admins' text alone and the
 *   member's own count as theirs, anything else — an unknown version too — as somebody else's. Then once **per member**
 *   and version (`textSeen`): one person's press never speaks for the others. Anything else runs with no card. The card still comes once after an approval
 *   nobody has seen run yet (`filesSeen` null), and on every run of a `per_run` Skill.
 * - **The frames** (`approvedFrames`, for step ⑤'s permit): built by the server from the approved declaration it read,
 *   re-checked on every call (a few git reads): the declaration valid, its domain registered by the company now, the
 *   approval in force for this very hash. Anything else is a refusal with a fixed code.
 * - **Which Skill** ("Department Skills"): a Skill is its path — the company's `.claude/skills/<name>` or a department's
 *   `<department>/.claude/skills/<name>` (two departments may each have one name) — and every approval row, run and
 *   notice keys on it. A bare name means the company's (rows written before department Skills, an older admin page).
 *   The AI may name a Skill by its name: `resolve` takes it only when exactly one Skill of that name is there for the
 *   member, else refuses (`BROWSER_SKILL_AMBIGUOUS`) — never a guess. A department's Skill is used only by a member who
 *   reads that place now (`readsPath`, the core's read rules), asked at every permit.
 */
import {
  browserSendMarkable, BROWSER_SKILL_PATH_MAX, BROWSER_SKILL_PROBLEM_WORDS, browserSkillDomainProblem, browserSkillFrames, browserSkillPathOf, browserSkillPlaceWords, browserSkillWriteLine,
  browserConfirmDropped, parseBrowserSkillDeclaration, parseBrowserSkillPath,
  type BrowserSkillDeclaration, type BrowserSkillFrames, type BrowserSkillPlace, type BrowserSkillProblem, type BrowserSkillWrite } from '../../shared/core/browser-skill'
import { CONTENT_HASH_RE } from '../../shared/core/fixed-content'
import { browserSkillStepsSeal, browserSkillStepsText, type BrowserSkillStepFile, type BrowserSkillStepsSeal } from '../../shared/core/browser-skill-steps'
import { isValidFolderName, isValidSkillName } from '../../shared/core/names'
import {
  BROWSER_SKILL_APPROVAL_MODES, type BrowserSkillApprovalMode, type BrowserSkillStatus, type BrowserSkillStepsView, type BrowserSkillsView, type BrowserSkillView,
} from '../../shared/types/browser-skills'
import type { AccountDirectory } from '../ports/accounts'
import type { BrowserSkillApprovalRepository, BrowserSkillApprovalRow, BrowserSkillContent, BrowserSkillLanded, BrowserSkillSource, BrowserSkillTextOf } from '../ports/browser-skills'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import { logError, logId, type Fixed } from '../lib/error-log'
import { hasFullAccess, type Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'

/** True when the declaration before (text) had a write the person sends that `after` no longer asks them for; unreadable before: false. */
const confirmDroppedBy = (before: string, after: BrowserSkillDeclaration): boolean => {
  const b = parseBrowserSkillDeclaration(before)
  return b.ok && browserConfirmDropped(b.declaration, after)
}

export interface BrowserSkillDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  memberships: Pick<MembershipRepository, 'listByCompany'>
  accounts: Pick<AccountDirectory, 'byIds'>
  /** The company's own copy of its Skills (adapters/browser-skill-source.ts). */
  source: BrowserSkillSource
  /** The domains the company registered for 「ブラウザ操作」 now (its setting's sites). */
  registeredHosts(companyId: string): string[]
  /** sha256 (hex) of a text's UTF-8. */
  sha256(text: string): string
  /** Does the member read this company path now (shared/core/permissions.ts `resolveAccess`)? A department Skill's use. */
  readsPath(member: Member, path: string): boolean
  /** Tell these members' apps to read their notices again (the push channel). */
  noticesChanged?(companyId: string, userIds: string[]): void
}

/**
 * The notices ride the existing admin-only browser kind (shared/types/notifications.ts `browser_shape_changed`: recordless,
 * text built when read, shown only to owners / admins): a new kind would grow every app's bundle and settings list. The
 * dedupe key's prefix tells them apart (composition.ts hands `browser_skill:` keys here).
 */
export const BROWSER_SKILL_NOTICE_KIND = 'browser_shape_changed'
export const BROWSER_SKILL_NOTICE_PREFIX = 'browser_skill:'
const NOTICE_RE = /^browser_skill:(waiting|text):(?:([^:/]+)\/)?([a-z0-9][a-z0-9_-]*):[0-9a-f]{16}$/

export const BROWSER_SKILL_WORDS = Object.freeze({
  manageForbidden: 'Skill の承認は、オーナーと管理者だけができます。',
  notFound: 'その Skill は見つかりません（ブラウザ操作の宣言がないか、名前が違います）。',
  badBody: '頼み方の形が正しくありません。',
  notApproved: 'この Skill のいまの宣言は、まだ承認されていません。',
  changed: 'この Skill の宣言が、見ている間に変わりました。読み込み直してから、もう一度確かめてください。',
  notMarkable: 'この送信は、まとめて押す形にできません（人が押して送る、添付のない、消す物でない送信だけです）。',
  markMoved: 'まとめて押してよいかの設定が、見ている間に変わりました。読み込み直してから、もう一度確かめてください。',
  notRevocable: 'この Skill には、取り消せる承認がありません。',
  ambiguous: 'その名前の Skill が、全社と部署（または複数の部署）にあります。どれを使うか決められないので、動かしていません。Skill のパス（全社のものは .claude/skills/<名前>、部署のものは <部署のフォルダ>/.claude/skills/<名前>）で頼み直してください。',
})
/** How long a Skill a run names may be (a name or a path). */
export const BROWSER_SKILL_REF_MAX = BROWSER_SKILL_PATH_MAX
const W = BROWSER_SKILL_WORDS

/**
 * The Skill a request names: a Skill path, or a bare name meaning the company's `.claude/skills/<name>` (what approval rows,
 * runs and an older admin page said before department Skills). Null: neither.
 */
export function browserSkillPlaceOf(skill: unknown): BrowserSkillPlace | null {
  if (typeof skill !== 'string' || skill.length > BROWSER_SKILL_REF_MAX) return null
  return isValidSkillName(skill) ? parseBrowserSkillPath(browserSkillPathOf(null, skill)) : parseBrowserSkillPath(skill.normalize('NFC'))
}
// eslint-disable-next-line no-control-regex
const HIDDEN_RE = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(o, k))

/** What the server makes of one Skill as it reads it now. */
interface Judged {
  place: BrowserSkillPlace
  content: BrowserSkillContent
  hash: string
  declaration: BrowserSkillDeclaration | null
  problem: BrowserSkillProblem | null
}

/** What step ⑤ gets for a Skill whose declaration is approved. */
export interface BrowserSkillApproved {
  /** The Skill's path as the server's copy spells it (what the run keeps and hands back). */
  skill: string
  declarationHash: string
  /** The whole folder's fingerprint read now (hand it back to `runCardShown`). */
  files: string
  frames: BrowserSkillFrames
  mode: BrowserSkillApprovalMode
  /** The approval row this answer rests on (hand it to `stillApproved` inside the caller's transaction). */
  approval: number
  /** The Skill's other files changed since the approval (owners / admins are told). */
  textChanged: boolean
  /**
   * The run must show the per-run card: `per_run`; an approval no run has shown yet; or, for this member, a text somebody
   * else changed on a Skill that leaves values open, not yet pressed by them.
   */
  needsRunCard: boolean
}

export function createBrowserSkillService(deps: BrowserSkillDeps) {
  const repo = (companyId: string): BrowserSkillApprovalRepository => deps.companyData.forCompany(companyId).browserSkills
  const forbidden = (): Refusal => refuse('forbidden', W.manageForbidden, { code: 'BROWSER_SKILL_FORBIDDEN' })
  const notFound = (): Refusal => refuse('not-found', W.notFound, { code: 'BROWSER_SKILL_NOT_FOUND' })
  const bad = (): Refusal => refuse('bad-request', W.badBody, { code: 'BROWSER_SKILL_BAD_REQUEST' })

  /** The Skill as the server read it, judged — null when what the source handed is no Skill path (never trusted). */
  function judge(companyId: string, content: BrowserSkillContent): Judged | null {
    const place = parseBrowserSkillPath(content.path)
    if (!place) return null
    if (content.declaration === 'too-large') {
      // Never read whole, so nothing to hash: the folder's fingerprint keeps the key unique and never approvable.
      return { place, content, hash: `sha256:${deps.sha256(`too-large\0${content.files}`)}`, declaration: null, problem: 'too-large' }
    }
    const hash = `sha256:${deps.sha256(content.declaration)}`
    const parsed = parseBrowserSkillDeclaration(content.declaration)
    if (!parsed.ok) return { place, content, hash, declaration: null, problem: parsed.problem }
    return { place, content, hash, declaration: parsed.declaration, problem: browserSkillDomainProblem(parsed.declaration, deps.registeredHosts(companyId)) }
  }
  /** Read a Skill at its place and judge it (null: not there). */
  async function readJudged(companyId: string, place: BrowserSkillPlace): Promise<Judged | null> {
    const content = await deps.source.read(companyId, place.path)
    return content ? judge(companyId, content) : null
  }
  /** May the member use this Skill? The company's: as before; a department's: only while they read its place. */
  const mayUse = (member: Member, place: BrowserSkillPlace) => place.department === null || deps.readsPath(member, place.path)

  /**
   * Whose text a version holds after `userId` landed it on top of `prior` (the version before: `approved` when it was the
   * approved text, or a new Skill): an owner / admin on top of the approved text or of owners / admins' → `admins`; on
   * top of one member's → still that member's (their change is still in it); a member on top of the approved text,
   * owners / admins' or their own → theirs; anything else holds several people's → `mixed`.
   */
  const textOfAfter = (prior: BrowserSkillTextOf | 'approved', userId: string, byAdmin: boolean): BrowserSkillTextOf => {
    if (prior === 'mixed') return 'mixed'
    if (byAdmin) return prior === 'approved' ? 'admins' : prior
    return prior === 'approved' || prior === 'admins' || prior === `user:${userId}` ? `user:${userId}` : 'mixed'
  }
  /** The folder version the approval itself saw (a row made before `approved_files`: what `files_seen` kept). */
  const approvedFilesOf = (a: BrowserSkillApprovalRow): string | null => a.approvedFiles ?? a.filesSeen
  /** The folder moved since the approval itself. */
  const movedSinceApproval = (a: BrowserSkillApprovalRow, files: string): boolean => {
    const at = approvedFilesOf(a)
    return at !== null && at !== files
  }
  /** The step files of a folder version, or null (cannot be read now; never a reason to stop what called it). */
  async function stepFilesOf(companyId: string, content: Pick<BrowserSkillContent, 'path' | 'files'>): Promise<BrowserSkillStepFile[] | null> {
    try {
      return await deps.source.stepFiles(companyId, content)
    } catch (err) {
      logError('browser-skills', 'Reading a Skill\'s steps failed', err, { company: logId(companyId) })
      return null
    }
  }

  /** The approval in force for this hash: the skill's latest row, this hash, not revoked. */
  const inForce = (latest: BrowserSkillApprovalRow | null, hash: string): BrowserSkillApprovalRow | null =>
    latest && latest.declarationHash === hash && latest.revokedAt === null ? latest : null

  function statusOf(j: Judged, latest: BrowserSkillApprovalRow | null): BrowserSkillStatus {
    if (j.problem) return 'invalid'
    if (!latest || latest.declarationHash !== j.hash) return 'waiting'
    if (latest.revokedAt !== null) return 'revoked'
    if (movedSinceApproval(latest, j.content.files)) return 'text_changed'
    return latest.mode === 'pre_approved' ? 'pre_approved' : 'approved'
  }

  const markable = (d: BrowserSkillDeclaration, write: number): boolean => {
    const w = d.writes[write - 1]
    return w !== undefined && browserSendMarkable(w)
  }

  function viewOf(companyId: string, j: Judged): BrowserSkillView {
    const r = repo(companyId)
    const latest = r.latest(j.place.path)
    const approval = latest && latest.declarationHash === j.hash ? latest : null
    const d = j.declaration
    const now = d && !j.problem ? inForce(latest, j.hash) : null
    const sends = d && now ? d.writes.flatMap((w, i) => (markable(d, i + 1) ? [{ write: i + 1, line: browserSkillWriteLine(w), mark: r.sendMark(now.seq, i + 1) }] : [])) : []
    const names = deps.accounts.byIds([...new Set([...(approval ? [approval.approvedBy] : []), ...sends.flatMap(s => (s.mark ? [s.mark.markedBy] : []))])])
    return {
      name: j.place.name,
      path: j.place.path,
      department: j.place.department,
      declarationHash: j.hash,
      files: j.content.files,
      status: statusOf(j, latest),
      problem: j.problem ? BROWSER_SKILL_PROBLEM_WORDS[j.problem] : null,
      domain: d?.domain ?? null,
      writes: d ? d.writes.map(browserSkillWriteLine) : [],
      neverRead: d ? [...d.neverRead] : [],
      afterRead: d ? [...d.afterRead] : [],
      accountMarker: d?.accountMarker?.meta ?? null,
      approval: approval && approval.revokedAt === null
        ? {
            mode: approval.mode, how: approval.how, approvedBy: approval.approvedBy,
            approvedByName: names.get(approval.approvedBy)?.name ?? null, approvedAt: approval.approvedAt,
          }
        : null,
      sends: sends.map(({ mark, ...s }) => ({ ...s, mark: mark ? { undoWords: mark.undoWords, byName: names.get(mark.markedBy)?.name ?? null, at: mark.markedAt } : null })),
    }
  }

  /** Tell the company's owners / admins (but `except`), once per key. */
  function tell(companyId: string, key: string, except: string | null): void {
    try {
      const admins = deps.memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role) && m.user_id !== except).map(m => m.user_id)
      if (admins.length === 0) return
      const now = deps.clock.now()
      const written = deps.companyData.forCompany(companyId).notifications.insert(admins.map(userId => ({
        id: deps.ids.newId(), userId, kind: BROWSER_SKILL_NOTICE_KIND, recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: key, createdAt: now, readAt: null,
      })))
      if (written.length > 0) deps.noticesChanged?.(companyId, admins)
    } catch (err) {
      logError('browser-skills', 'Telling owners and admins failed', err, { company: logId(companyId) })
    }
  }
  const short = (s: string) => deps.sha256(s).slice(0, 16)
  /** A notice key's version part: the company's Skill as before; a department's also by its path (two may share a name). */
  const keyPart = (place: BrowserSkillPlace, of: string) => short(place.department === null ? of : `${place.path}\0${of}`)
  /** A notice key's Skill: its name, after its department folder for a department's (`営業/order-copy`; the text says it). */
  const keyName = (place: BrowserSkillPlace) => (place.department === null ? place.name : `${place.department}/${place.name}`)

  /** 「手順が直りました」 once per folder version (the notice's dedupe key), when an approval in force has not seen this version. */
  function noticeTextChanged(companyId: string, j: Judged, except: string | null): void {
    const approval = inForce(repo(companyId).latest(j.place.path), j.hash)
    if (!approval || !movedSinceApproval(approval, j.content.files)) return
    tell(companyId, `${BROWSER_SKILL_NOTICE_PREFIX}text:${keyName(j.place)}:${keyPart(j.place, j.content.files)}`, except)
  }

  /**
   * A Skill someone landed (a push the checker accepted, read at the pushed commit; or the shelf's version they published).
   * `by`: who, with their role at that time. `current`: the Skill as the server reads it now — a landing that is no longer
   * what is there (a later push or publish, read in another order) changes nothing: the later one is judged on its own.
   */
  function landed(companyId: string, by: { userId: string; role: string }, content: BrowserSkillLanded, current: BrowserSkillContent | null, steps: BrowserSkillStepFile[] | null): void {
    if (!current || current.files !== content.files || current.path !== content.path) return
    const j = judge(companyId, content)
    if (!j) return
    const r = repo(companyId)
    const path = j.place.path
    const latest = r.latest(path)
    // Who landed this folder version, with their role then, and whose text it holds — carried from the version before it,
    // so somebody else's change stays known under a later one (review of #1653). The first landing of a version is kept.
    const prior: BrowserSkillTextOf | 'approved' = content.previousFiles === null
      || (latest !== null && latest.revokedAt === null && approvedFilesOf(latest) === content.previousFiles)
      ? 'approved'
      : r.textEditor(path, content.previousFiles)?.textOf ?? 'mixed'
    const textOf = textOfAfter(prior, by.userId, hasFullAccess(by.role))
    r.noteTextEditor(path, content.files, { userId: by.userId, byAdmin: hasFullAccess(by.role), at: deps.clock.now(), textOf })
    if (latest && latest.declarationHash === j.hash) {
      // The declaration is the approved one (or the revoked one): only the other files may have moved.
      if (latest.revokedAt === null) noticeTextChanged(companyId, j, by.userId)
      return
    }
    // A declaration that cannot be read is nothing to approve: 「Skill の承認」 shows its problem.
    if (!j.declaration || j.problem === 'too-large') return
    // Only a change of the declaration itself counts as its approval: an owner / admin who changed only the text of a
    // Skill whose declaration someone else changed approves nothing by that (Codex review).
    if (!content.declarationChanged) return
    // An owner / admin's change approves only on top of what was approved: the declaration right before it was the
    // approved one (in force), or there was none and nothing was ever approved (a new Skill). Anything else — a skill
    // editor's pending declaration carried along by a pull --rebase, a revoked one — waits (independent review M1).
    const before = content.previousDeclaration
    const onApproved = before === null
      ? latest === null && newPathApprovable(r, j.hash, content.sameElsewhere)
      : before !== 'too-large' && latest !== null && latest.revokedAt === null && latest.declarationHash === `sha256:${deps.sha256(before)}`
    // A change that stops asking the person before a write is sent (`confirm: person` removed) waits for 「Skill の承認」
    // like anyone else's change: never approved by the editor's own push. Every owner / admin is told, the editor too (a
    // sole owner approves it there, as a separate press).
    const dropsPerson = before !== null && before !== 'too-large' && confirmDroppedBy(before, j.declaration)
    if (dropsPerson) { noticeWaiting(companyId, j, null); return }
    if (hasFullAccess(by.role) && onApproved) {
      r.insert({
        skillPath: path, declarationHash: j.hash, mode: latest?.mode ?? 'per_run', how: 'edited',
        // Not counted as seen: the first run of a declaration changed this way shows the card once, also when pre-approved
        // (the change may have been written by the admin's AI; independent review).
        approvedBy: by.userId, approvedAt: deps.clock.now(), filesSeen: null,
        // The admin approves the declaration they changed, never somebody else's step text in the same version (independent
        // review of #1653): unless the text is owners / admins' alone, the files and steps the approval saw stay those of the
        // approval before it, so the text still counts as changed and each member gets the card once.
        ...(textOf === 'admins' || latest === null
          ? { approvedFiles: content.files, steps }
          // An approval an older server kept has no files: the folder before this change stands in, so a member's text in
          // it still counts as changed (review of #1652).
          : { approvedFiles: approvedFilesOf(latest) ?? content.previousFiles, steps: r.approvedSteps(latest.seq) }),
      })
      return
    }
    noticeWaiting(companyId, j, by.userId)
  }

  /**
   * A declaration new at its path (a new Skill — or one moved or copied from another path) counts as the owner / admin's
   * approval only when it is no declaration someone is still waiting on or took back: every other path that held exactly
   * it right before or after the change has it approved and in force (a move or copy of an approved Skill), every place
   * could be looked into, and no approval of it was ever revoked anywhere in the company. Else it waits (coordinator's
   * review of #879: moving or copying a pending or revoked declaration must not approve it).
   */
  function newPathApprovable(r: BrowserSkillApprovalRepository, hash: string, elsewhere: BrowserSkillLanded['sameElsewhere']): boolean {
    if (!elsewhere.complete || r.everRevoked(hash)) return false
    return elsewhere.paths.every(p => inForce(r.latest(p), hash) !== null)
  }

  /** 「宣言が直されました…承認してください」 once per declaration version (the notice's dedupe key). */
  function noticeWaiting(companyId: string, j: Judged, except: string | null): void {
    tell(companyId, `${BROWSER_SKILL_NOTICE_PREFIX}waiting:${keyName(j.place)}:${keyPart(j.place, j.hash)}`, except)
  }

  const later = <W extends string>(what: Fixed<W>, companyId: string, work: () => Promise<void>) => {
    setImmediate(() => {
      work().catch(err => logError('browser-skills', what, err, { company: logId(companyId) }))
    })
  }

  /**
   * A text-only change shows this member the run's card (owner decision 2026-12-23, review of #1653): the version holds
   * somebody else's text — anything but owners / admins' alone or this member's own (a version not known counts as
   * somebody else's) — and this member has not pressed a card for this version yet.
   */
  function textCardFor(member: Pick<Member, 'userId'>, r: BrowserSkillApprovalRepository, path: string, files: string): boolean {
    const textOf = r.textEditor(path, files)?.textOf ?? 'mixed'
    return textOf !== 'admins' && textOf !== `user:${member.userId}` && !r.textSeen(path, files, member.userId)
  }

  return {
    /** GET /browser-skill-approvals (owner/admin): every company and department Skill with `browser.yaml`, as read now. */
    async list(member: Member): Promise<Outcome<BrowserSkillsView>> {
      if (!hasFullAccess(member.role)) return forbidden()
      const items: BrowserSkillView[] = []
      const listed = await deps.source.list(member.companyId)
      for (const path of listed.paths) {
        const place = parseBrowserSkillPath(path)
        const j = place ? await readJudged(member.companyId, place) : null
        if (!j) continue
        noticeTextChanged(member.companyId, j, null)
        const view = viewOf(member.companyId, j)
        // A waiting declaration whose notice a landing could not send (read in another order, past the push's limit, a
        // server-made commit): told now, once per version by its key (independent review L4).
        if (view.status === 'waiting') noticeWaiting(member.companyId, j, null)
        items.push(view)
      }
      // The page says plainly when not every place could be looked into (a Skill may be missing from it).
      return ok({ items, complete: listed.complete })
    },

    /** POST /browser-skill-approvals { skill, declarationHash, files, mode } (owner/admin): approve exactly what was seen. */
    async approve(member: Member, body: unknown): Promise<Outcome<BrowserSkillView>> {
      if (!hasFullAccess(member.role)) return forbidden()
      if (!isMap(body) || !exactKeys(body, ['skill', 'declarationHash', 'files', 'mode'])) return bad()
      const { skill, declarationHash, files, mode } = body
      const place = browserSkillPlaceOf(skill)
      if (!place) return bad()
      if (typeof declarationHash !== 'string' || !CONTENT_HASH_RE.test(declarationHash)) return bad()
      if (typeof files !== 'string' || files.length > 200) return bad()
      if (!(BROWSER_SKILL_APPROVAL_MODES as readonly unknown[]).includes(mode)) return bad()
      const j = await readJudged(member.companyId, place)
      if (!j) return notFound()
      const content = j.content
      if (j.problem) return refuse('conflict', BROWSER_SKILL_PROBLEM_WORDS[j.problem], { code: j.problem === 'not-registered' ? 'BROWSER_SKILL_DOMAIN_NOT_REGISTERED' : 'BROWSER_SKILL_BAD_DECLARATION' })
      if (j.hash !== declarationHash || content.files !== files) return refuse('conflict', W.changed, { code: 'BROWSER_SKILL_CHANGED' })
      // Approving is approving the version as a whole, as the page showed it: its files count as seen, and its steps are kept.
      const steps = await stepFilesOf(member.companyId, content)
      repo(member.companyId).insert({
        skillPath: j.place.path, declarationHash: j.hash, mode: mode as BrowserSkillApprovalMode, how: 'approved',
        approvedBy: member.userId, approvedAt: deps.clock.now(), filesSeen: content.files, approvedFiles: content.files, steps,
      })
      return ok(viewOf(member.companyId, j))
    },

    /**
     * 「会社で使えるようにする」 (services/browser-skill-requests.ts): an owner / admin approves the Skill the server itself just
     * wrote from a request whose `browser.yaml` they pressed for — exactly that text, as the server reads the Skill now
     * (another declaration there since: refused). Answers the approval's insert, which the caller runs inside its own
     * transaction (with its own compare-and-set). Its files count as not seen yet (`filesSeen` null): the first run shows
     * its card once, also when pre-approved, as for an owner / admin's own change.
     */
    async approvalOfWritten(member: Member, skillPath: string, declaration: string): Promise<Outcome<(mode: BrowserSkillApprovalMode) => void>> {
      if (!hasFullAccess(member.role)) return forbidden()
      const place = browserSkillPlaceOf(skillPath)
      if (!place) return bad()
      const j = await readJudged(member.companyId, place)
      if (!j) return notFound()
      if (j.problem) return refuse('conflict', BROWSER_SKILL_PROBLEM_WORDS[j.problem], { code: j.problem === 'not-registered' ? 'BROWSER_SKILL_DOMAIN_NOT_REGISTERED' : 'BROWSER_SKILL_BAD_DECLARATION' })
      if (j.hash !== `sha256:${deps.sha256(declaration)}`) return refuse('conflict', W.changed, { code: 'BROWSER_SKILL_CHANGED' })
      const steps = await stepFilesOf(member.companyId, j.content)
      return ok((mode: BrowserSkillApprovalMode) => {
        repo(member.companyId).insert({
          skillPath: j.place.path, declarationHash: j.hash, mode, how: 'approved', approvedBy: member.userId, approvedAt: deps.clock.now(), filesSeen: null,
          approvedFiles: j.content.files, steps,
        })
      })
    },

    /** POST /browser-skill-approvals/revoke { skill } (owner/admin): take the latest approval back (`skill`: its path). */
    revoke(member: Member, body: unknown): Outcome<{ revoked: true }> {
      if (!hasFullAccess(member.role)) return forbidden()
      const place = isMap(body) && exactKeys(body, ['skill']) ? browserSkillPlaceOf(body.skill) : null
      if (!place) return bad()
      const r = repo(member.companyId)
      const latest = r.latest(place.path)
      if (!latest || latest.revokedAt !== null || !r.revoke(latest.seq, deps.clock.now(), member.userId)) {
        return refuse('conflict', W.notRevocable, { code: 'BROWSER_SKILL_NOT_APPROVED' })
      }
      return ok({ revoked: true })
    },

    /**
     * POST /browser-skill-approvals/marks { skill, declarationHash, write, undoWords, inHouse } (owner/admin): 「表で見て、まとめて押して
     * よい」 for one write a person sends, under the approval in force; `undoWords` null takes it off, at once for the lists
     * going now (their next permit asks). Whether it reaches someone outside or is a contract is the admin's to
     * judge, and a mark needs their word that it is neither (`inHouse`), kept with it.
     */
    async markSend(member: Member, body: unknown): Promise<Outcome<BrowserSkillView>> {
      if (!hasFullAccess(member.role)) return forbidden()
      if (!isMap(body) || !exactKeys(body, ['skill', 'declarationHash', 'write', 'undoWords', ...(body.undoWords === null ? [] : ['inHouse'])])) return bad()
      const { declarationHash, write, undoWords } = body
      if (undoWords !== null && body.inHouse !== true) return bad()
      const place = browserSkillPlaceOf(body.skill)
      const words = typeof undoWords === 'string' ? undoWords.normalize('NFC').trim() : null
      if (!place || !Number.isSafeInteger(write) || (undoWords !== null && (!words || words.length > 200 || HIDDEN_RE.test(words)))) return bad()
      const j = await readJudged(member.companyId, place)
      if (!j) return notFound()
      if (j.hash !== declarationHash) return refuse('conflict', W.changed, { code: 'BROWSER_SKILL_CHANGED' })
      const r = repo(member.companyId)
      const approval = inForce(r.latest(j.place.path), j.hash)
      if (!approval || !j.declaration || j.problem) return refuse('conflict', W.notApproved, { code: 'BROWSER_SKILL_NOT_APPROVED' })
      if (!markable(j.declaration, write as number)) return refuse('conflict', W.notMarkable, { code: 'BROWSER_SKILL_NOT_MARKABLE' })
      const at = deps.clock.now()
      const moved = words === null
        ? r.endSendMark(approval.seq, write as number, at, member.userId)
        : r.insertSendMark({ approvalSeq: approval.seq, frameIdx: write as number, undoWords: words, markedBy: member.userId, markedAt: at })
      return moved ? ok(viewOf(member.companyId, j)) : refuse('conflict', W.markMoved, { code: 'BROWSER_SKILL_MARK_MOVED' })
    },

    /** Is this write of this approval marked now? (Whether the approval is still in force is asked beside it: `stillApproved`.) */
    sendMarked(companyId: string, approval: number, write: number): boolean {
      return repo(companyId).sendMark(approval, write) !== null
    },

    /**
     * Which Skill a run's start means: a path as it is; a bare name only when exactly one Skill with `browser.yaml` of that
     * name is there for this member (the company's, or a department's they read) — more than one →
     * `BROWSER_SKILL_AMBIGUOUS`, never a guess; none → the not-found answer. Answers the Skill's path.
     */
    async resolve(member: Member, skill: string): Promise<Outcome<string>> {
      if (skill.length > BROWSER_SKILL_REF_MAX) return notFound()
      if (!isValidSkillName(skill)) {
        const place = parseBrowserSkillPath(skill.normalize('NFC'))
        return place ? ok(place.path) : notFound()
      }
      // Every Skill of that name, not the bounded list (a second one past its bound would be guessed away: Codex review).
      const found = await deps.source.withName(member.companyId, skill)
      const matches = found.paths
        .map(parseBrowserSkillPath)
        .filter((p): p is BrowserSkillPlace => p !== null && p.name === skill && mayUse(member, p))
      if (matches.length === 0) return notFound()
      // Two — or one, when some place could not be looked into (another may stand there) — is never a guess: give the path.
      if (matches.length > 1 || !found.complete) return refuse('conflict', W.ambiguous, { code: 'BROWSER_SKILL_AMBIGUOUS' })
      return ok(matches[0].path)
    },

    /** The Skill's path if the member reads its place now, else the same answer as a missing Skill: what may be said about it. */
    readsSkill(member: Member, skill: string): Outcome<string> {
      const place = browserSkillPlaceOf(skill)
      return place !== null && mayUse(member, place) ? ok(place.path) : notFound()
    },

    /**
     * Where the company's Skills of these names say they write — as they stand now, and as last approved where that
     * differs (a broken or edited `browser.yaml` does not move where the company's procedure sends) — whoever may use
     * them: asked only to refuse a send, and never answered to a caller. Null when that cannot be known now.
     */
    async declaredWrites(companyId: string, names: readonly string[]): Promise<Array<{ domain: string; writes: readonly BrowserSkillWrite[] }> | null> {
      const declared: Array<{ domain: string; writes: readonly BrowserSkillWrite[] }> = []
      for (const name of names) {
        const found = await deps.source.withName(companyId, name)
        if (!found.complete) return null
        for (const path of found.paths) {
          const place = parseBrowserSkillPath(path)
          if (place?.name !== name) continue
          const now = await readJudged(companyId, place)
          if (now?.declaration) declared.push({ domain: now.declaration.domain, writes: now.declaration.writes })
          const approval = repo(companyId).latest(place.path)
          if (!approval || approval.declarationHash === now?.hash) continue
          const files = approvedFilesOf(approval)
          const text = files === null ? null : await deps.source.declarationAt(companyId, { path: place.path, files })
          if (text === null || `sha256:${deps.sha256(text)}` !== approval.declarationHash) return null
          const approved = parseBrowserSkillDeclaration(text)
          if (!approved.ok) return null
          declared.push({ domain: approved.declaration.domain, writes: approved.declaration.writes })
        }
      }
      return declared
    },

    /**
     * Step ⑤'s question, asked at every permit: the frames the server builds from the approved declaration of this
     * Skill (its path; a bare name = the company's), read now from the company's own copy — or why not. A department's
     * Skill only for a member who reads its place now (else the same answer as a missing one). Never trusts anything the
     * app holds.
     */
    async approvedFrames(member: Member, skill: string): Promise<Outcome<BrowserSkillApproved>> {
      const place = browserSkillPlaceOf(skill)
      if (!place || !mayUse(member, place)) return notFound()
      const j = await readJudged(member.companyId, place)
      // Asked again of the path as the server's copy spells it: that is the place the approval and the read rules name.
      if (!j || !mayUse(member, j.place)) return notFound()
      const content = j.content
      if (j.problem || !j.declaration) {
        const problem = j.problem ?? 'not-object'
        return refuse('conflict', BROWSER_SKILL_PROBLEM_WORDS[problem], { code: problem === 'not-registered' ? 'BROWSER_SKILL_DOMAIN_NOT_REGISTERED' : 'BROWSER_SKILL_BAD_DECLARATION' })
      }
      const r = repo(member.companyId)
      const approval = inForce(r.latest(j.place.path), j.hash)
      if (!approval) return refuse('conflict', W.notApproved, { code: 'BROWSER_SKILL_NOT_APPROVED' })
      const textChanged = movedSinceApproval(approval, content.files)
      if (textChanged) noticeTextChanged(member.companyId, j, null)
      return ok({
        skill: j.place.path, declarationHash: j.hash, files: content.files, frames: browserSkillFrames(j.declaration), mode: approval.mode, approval: approval.seq,
        textChanged,
        // `filesSeen` null: an approval no run has shown yet (an owner / admin's own change, a request approved) — the card once.
        needsRunCard: approval.mode === 'per_run' || approval.filesSeen === null
          || (textChanged && textCardFor(member, r, j.place.path, content.files)),
      })
    },

    /**
     * Step ⑤'s second look inside its transaction (synchronous: no git read): the approval `approvedFrames` answered
     * (`approval`, its row) is still the skill's latest, in force, for exactly this declaration hash. `approvedFrames`
     * read before the transaction; this catches an approval revoked, superseded or given another mode in between (a
     * `pre_approved` replaced by `per_run` is a new row: Codex review of ⑤a), and a department's Skill whose place the
     * member no longer reads.
     */
    stillApproved(member: Member, skill: string, declarationHash: string, approval: number): boolean {
      const place = browserSkillPlaceOf(skill)
      if (!place || !mayUse(member, place)) return false
      return inForce(repo(member.companyId).latest(place.path), declarationHash)?.seq === approval
    },

    /** How this very approval (`stillApproved`'s question) was given, or null when it is no longer in force. */
    approvalMode(member: Member, skill: string, declarationHash: string, approval: number): BrowserSkillApprovalMode | null {
      const place = browserSkillPlaceOf(skill)
      if (!place || !mayUse(member, place)) return null
      const now = inForce(repo(member.companyId).latest(place.path), declarationHash)
      return now?.seq === approval ? now.mode : null
    },

    /**
     * The seal of a Skill's steps at exactly the folder version `approvedFrames` answered (`skill` its path, `files` its
     * fingerprint): what the frames run's start hands the app, which starts the operator only with steps of that very
     * text (agent-browser.md "The operator works from the approved steps"). Null when that version cannot be read.
     */
    async stepsSeal(member: Pick<Member, 'companyId'>, skill: string, files: string): Promise<BrowserSkillStepsSeal | null> {
      const read = await deps.source.stepFiles(member.companyId, { path: skill, files })
      return read === null ? null : browserSkillStepsSeal(browserSkillStepsText(read), deps.sha256)
    },

    /**
     * Step ⑤: this member pressed the per-run card for this version (`files` as `approvedFrames` gave it); false when the
     * approval moved. The first card after an approval counts for the approval (`filesSeen`); the version counts as seen
     * for this member alone (`textSeen`): the others still get their own card when theirs is due.
     */
    runCardShown(member: Pick<Member, 'companyId' | 'userId'>, skill: string, declarationHash: string, files: string): boolean {
      const place = browserSkillPlaceOf(skill)
      if (!place) return false
      const r = repo(member.companyId)
      const approval = inForce(r.latest(place.path), declarationHash)
      if (!approval) return false
      if (approval.filesSeen === null) r.setFilesSeen(approval.seq, files)
      r.markTextSeen(place.path, files, member.userId, deps.clock.now())
      return true
    },

    /**
     * GET /browser-skill-approvals?steps=<skill path> (owner/admin): the Skill's steps as the server reads them now, who
     * landed this version and when, and the steps the approval in force saw (null: not kept — approved before they were).
     */
    async steps(member: Member, skill: unknown): Promise<Outcome<BrowserSkillStepsView>> {
      if (!hasFullAccess(member.role)) return forbidden()
      const place = browserSkillPlaceOf(skill)
      if (!place) return bad()
      const j = await readJudged(member.companyId, place)
      if (!j) return notFound()
      const r = repo(member.companyId)
      const editor = r.textEditor(j.place.path, j.content.files)
      const approval = inForce(r.latest(j.place.path), j.hash)
      const names = deps.accounts.byIds([...(editor ? [editor.userId] : []), ...(approval ? [approval.approvedBy] : [])])
      const shown = (files: BrowserSkillStepFile[] | null) => files === null ? null
        : files.map(f => ({ name: f.name, text: 'text' in f ? f.text : null }))
      return ok({
        skill: j.place.path,
        files: j.content.files,
        now: shown(await stepFilesOf(member.companyId, j.content)),
        editedBy: editor ? { name: names.get(editor.userId)?.name ?? null, wasAdmin: editor.byAdmin } : null,
        editedAt: editor?.at ?? null,
        textChanged: approval !== null && movedSinceApproval(approval, j.content.files),
        atApproval: approval ? { steps: shown(r.approvedSteps(approval.seq)), approvedAt: approval.approvedAt, approvedByName: names.get(approval.approvedBy)?.name ?? null } : null,
      })
    },

    /**
     * After a push the checker accepted (git-http): `refUpdates` = the `<old> <new> <ref>` lines it checked, `role` = the
     * pusher's role as git-http authenticated them. Off the request, never throws.
     */
    afterPush(companyId: string, by: { userId: string; role: string }, refUpdates: string): void {
      later('Reading a push for browser Skills failed', companyId, async () => {
        for (const content of await deps.source.pushed(companyId, refUpdates)) {
          const steps = await stepFilesOf(companyId, content)
          const current = await deps.source.read(companyId, content.path)
          // Synchronous from here: no other landing or approval runs between this read and the write.
          landed(companyId, by, content, current, steps)
        }
      })
    },

    /** After the shelf published or put back a version (services/plugins/skill-shelf.ts): the publisher and their role. */
    shelfChanged(
      member: Member, item: { kind: string; departmentId: string | null; name: string },
      versions: { before: string | null; written: string; how: 'publish' | 'restore' | 'request' },
    ): void {
      if (item.kind !== 'skill') return
      // Only the publisher's own upload counts as their change. Putting an earlier version back or publishing a member's
      // request lands a declaration nobody reviewed on 「Skill の承認」: it waits (independent review M2).
      const by = versions.how === 'publish' ? member : { userId: member.userId, role: 'member' }
      // Judged at exactly the version this member wrote, and only while it is still the current one (as a push).
      later('Reading a shelf Skill for browser Skills failed', member.companyId, async () => {
        const content = await deps.source.shelfLanded(member.companyId, { departmentId: item.departmentId, name: item.name }, versions)
        if (!content) return
        const steps = await stepFilesOf(member.companyId, content)
        const current = await deps.source.read(member.companyId, content.path)
        landed(member.companyId, by, content, current, steps)
      })
    },

    /** The inbox's text of a `browser_skill:` notice, built when read (owner / admin only; else not shown). */
    noticeText(member: Member, dedupeKey: string | null): string | null {
      if (!hasFullAccess(member.role) || !dedupeKey) return null
      const m = NOTICE_RE.exec(dedupeKey)
      if (!m) return null
      const department = m[2] ?? null
      if (department !== null && !isValidFolderName(department)) return null
      // Which Skill: its place too (two departments may each have one of this name).
      const skill = `${browserSkillPlaceWords(department)}の Skill「${m[3]}」`
      return m[1] === 'waiting'
        ? `ブラウザ操作：${skill}の宣言（書き込み先など）が直されました。管理画面の「Skill の承認」で確かめて承認するまで、この Skill では書き込めません`
        : `ブラウザ操作：${skill}の手順が直りました。書いてよい送り先と回数は変わらないので、止めずに動きます。直した中身を一度確かめてください`
    },
  }
}

export type BrowserSkillService = ReturnType<typeof createBrowserSkillService>
