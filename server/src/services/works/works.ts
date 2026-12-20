/**
 * 「任せた仕事」 (shared/core/works.ts): the one record a task cut out of a consultation lives in. The member's own session
 * only (routes/works.ts): the AI proposes a work as the app's card, and only the member's press hands it over.
 *
 * - **Who sees it**: its requester (everything) and its checker (what it is for and its state — never the folders it reads
 *   nor the conversation it came from). Anyone else, another company included: the one 404. Read with the membership as it
 *   is now (the guard), and the folders filtered by what the requester reads now.
 * - **What it may read**: folders the requester reads when it is handed (one answer for a folder they do not read and one
 *   that is private: never which). The run reads them as the requester, so it never reads more than they do.
 * - **Moves**: `WORK_MOVES` only, compare-and-set on the version the press saw (a stop on the version read now: a stop
 *   always wins over a progress report). A finished work never changes (a database trigger).
 * - Logs carry ids and codes only — never a title, a goal or a folder.
 */
import { aiStopCovers, type AiStopPolicyLike } from '../../../shared/core/agent-stop'
import {
  WORK_MOVES, WORK_OPEN_PER_MEMBER, WORK_PLACES, isWorkId, newWorkId, parseWorkInput, workCloudReason, workLine, workMoveAllowed,
  type WorkCloudReason, type WorkMove, type WorkPlace,
} from '../../../shared/core/works'
import type { WorkView } from '../../../shared/types/works'
import type { SafeLog } from '../../lib/error-log'
import { logCode, logId } from '../../lib/error-log'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { MembershipRepository } from '../../ports/memberships'
import type { WorkRepository, WorkRow } from '../../ports/works'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { recordReader } from '../record-access'

const NOT_FOUND = () => refuse('not-found', '任せた仕事が見つかりません。', { code: 'WORK_NOT_FOUND' })
const BAD_INPUT = (problems: string[]) => refuse('bad-request', '任せる仕事の内容に正しくないところがあります。', { code: 'BAD_WORK', problems })
/** One answer for a folder that is not the member's to read and one that is private: never which. */
const PLACE_REFUSED = () => refuse('conflict', '読めないフォルダが入っています。あなたが読めるフォルダだけにしてください。', { code: 'WORK_PLACE' })
const CHECKER_REFUSED = () => refuse('conflict', '確かめる人が、この会社のメンバーにいません。', { code: 'WORK_CHECKER' })
const TOO_MANY = () => refuse('conflict', `まだ終わっていない任せた仕事が${WORK_OPEN_PER_MEMBER}件あります。どれかを終えるか止めてから、もう一度任せてください。`, { code: 'WORK_LIMIT' })
const CHANGED = () => refuse('conflict', 'この仕事は、表示のあとに変わりました。読み直してから、もう一度押してください。', { code: 'WORK_CHANGED' })
const NOT_NOW = (move: WorkMove) => refuse('conflict', move === 'stop' ? 'この仕事はもう終わっています。' : 'この仕事は、もう任せたあとです。', { code: 'WORK_STATE' })
const NOT_YOURS = () => refuse('forbidden', 'これは、仕事を任せた本人だけができます。', { code: 'WORK_NOT_REQUESTER' })

/** How many works a list answers. */
export const WORKS_LISTED = 100

export interface WorkServiceDeps {
  works: WorkRepository
  memberships: Pick<MembershipRepository, 'roleOf'>
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  /** The stop in force for a member (agentStops.policyFor): a stopped member's work never goes to the cloud. */
  aiStops: (member: Pick<Member, 'companyId' | 'userId'>) => AiStopPolicyLike
  /**
   * The cloud, as far as works are concerned: whether this server hands works to it at all, and whether the member
   * connected their own subscription. Absent: not offered (a work then runs on the PC only).
   */
  cloud?: { offered: () => boolean; connected: (companyId: string, userId: string) => boolean }
  log: SafeLog
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const versionOf = (body: unknown): number | null => (isObject(body) && Number.isInteger(body.version) && (body.version as number) >= 1 ? body.version as number : null)

export function createWorkService(deps: WorkServiceDeps) {
  const { works, clock } = deps

  function readerOf(member: Member) {
    return recordReader(member, deps.companyData.forCompany(member.companyId).scopes.listWithRules())
  }

  function cloudOf(row: WorkRow): WorkCloudReason | null {
    const owner = { companyId: row.companyId, userId: row.userId }
    return workCloudReason({
      place: row.place, kind: row.kind,
      offered: deps.cloud?.offered() ?? false,
      connected: deps.cloud?.connected(row.companyId, row.userId) ?? false,
      stopped: aiStopCovers(deps.aiStops(owner), 'unattended-run'),
    })
  }

  function view(row: WorkRow, viewer: Member): WorkView {
    const own = row.userId === viewer.userId
    const reads = own ? readerOf(viewer) : null
    const inputs = reads ? row.inputs.filter(p => reads.file(p)) : []
    const cloud = cloudOf(row)
    const progress = row.progressDone === null || row.progressUnit === null ? null
      : { done: row.progressDone, total: row.progressTotal, unit: row.progressUnit, step: row.progressStep }
    return {
      id: row.id, title: row.title, goal: row.goal, inputs, inputsHidden: own ? row.inputs.length - inputs.length : 0, doneWhen: row.doneWhen, due: row.due,
      requesterId: row.userId, checkerId: row.checkerId, place: row.place, kind: row.kind, source: row.source,
      conversationId: own ? row.conversationId : null, state: row.state, runner: row.runner, progress, cloud,
      line: workLine({ state: row.state, place: row.place, kind: row.kind, runner: row.runner, progress, cloud, readerChecks: !own && row.checkerId === viewer.userId }),
      can: {
        confirm: own && workMoveAllowed('confirm', row.state),
        drop: own && workMoveAllowed('drop', row.state),
        stop: own && workMoveAllowed('stop', row.state),
      },
      version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt,
    }
  }

  /** The work if `viewer` may see it: its requester, or its checker once it was handed. Anyone else: null (the one 404). */
  function visible(viewer: Member, workId: unknown): WorkRow | null {
    if (!isWorkId(workId)) return null
    const row = works.byId(viewer.companyId, workId)
    if (!row) return null
    if (row.userId === viewer.userId) return row
    return row.checkerId === viewer.userId && row.state !== 'draft' ? row : null
  }

  /** A requester's move, compare-and-set at `version` (null: the version read now). */
  function moveOwn(member: Member, workId: string, move: WorkMove, version: number | null, place?: WorkPlace): Outcome<WorkView> {
    const row = visible(member, workId)
    if (!row) return NOT_FOUND()
    if (row.userId !== member.userId) return NOT_YOURS()
    if (version !== null && version !== row.version) return CHANGED()
    if (!workMoveAllowed(move, row.state)) return NOT_NOW(move)
    const rule = WORK_MOVES[move]
    const moved = works.move(member.companyId, row.id, row.version, rule.from, {
      state: rule.to,
      ...(place ? { place } : {}),
      // A stopped work holds nothing: the PC's or the cloud's lease ends with it.
      ...(move === 'stop' ? { runner: null, leaseUntil: null } : {}),
    }, clock.now())
    if (!moved) return CHANGED()
    deps.log.info('works', 'A work moved', { work: logId(row.id), move: logCode(move) })
    return ok(view(works.byId(member.companyId, row.id)!, member))
  }

  return {
    /** The member's works (`mine`), or those they check (`check`). */
    list(member: Member, viewName: unknown): Outcome<{ works: WorkView[] }> {
      const rows = viewName === 'check' ? works.ofChecker(member.companyId, member.userId, WORKS_LISTED) : works.ofUser(member.companyId, member.userId, WORKS_LISTED)
      return ok({ works: rows.map(r => view(r, member)) })
    },

    get(member: Member, workId: unknown): Outcome<WorkView> {
      const row = visible(member, workId)
      return row ? ok(view(row, member)) : NOT_FOUND()
    },

    /** Hand a work over (`confirm: true`, the chat card's press) or keep it as a draft to confirm (a phone request). */
    create(member: Member, raw: unknown): Outcome<WorkView> {
      const parsed = parseWorkInput(raw)
      if (!parsed.ok) return BAD_INPUT(parsed.problems)
      const { input, confirm } = parsed
      const checker = input.checker ?? member.userId
      if (checker !== member.userId && deps.memberships.roleOf(member.companyId, checker) === null) return CHECKER_REFUSED()
      const reads = readerOf(member)
      if (!input.inputs.every(p => reads.file(p))) return PLACE_REFUSED()
      if (works.openCount(member.companyId, member.userId) >= WORK_OPEN_PER_MEMBER) return TOO_MANY()
      const at = clock.now()
      const row: WorkRow = {
        companyId: member.companyId, id: newWorkId(deps.ids.newId().replace(/-/g, '').toLowerCase()),
        userId: member.userId, title: input.title, goal: input.goal, inputs: input.inputs, doneWhen: input.doneWhen, due: input.due, checkerId: checker,
        place: input.place, kind: input.kind, source: input.source, conversationId: input.conversationId,
        state: confirm ? 'waiting' : 'draft', runner: null, leaseUntil: null,
        progressDone: null, progressTotal: null, progressUnit: null, progressStep: null, version: 1, createdAt: at, updatedAt: at,
      }
      works.insert(row)
      deps.log.info('works', 'A work was made', { work: logId(row.id), source: logCode(input.source), state: logCode(row.state) })
      return ok(view(row, member))
    },

    /** ［任せる］ on a draft, at the version shown; the place may be chosen again on the same press. */
    confirm(member: Member, workId: string, body: unknown): Outcome<WorkView> {
      const version = versionOf(body)
      if (version === null) return BAD_INPUT(['version'])
      const place = isObject(body) ? body.place : undefined
      if (place !== undefined && !(WORK_PLACES as readonly unknown[]).includes(place)) return BAD_INPUT(['place'])
      return moveOwn(member, workId, 'confirm', version, place as WorkPlace | undefined)
    },

    drop(member: Member, workId: string, body: unknown): Outcome<WorkView> {
      const version = versionOf(body)
      if (version === null) return BAD_INPUT(['version'])
      return moveOwn(member, workId, 'drop', version)
    },

    /** ［止める］: from any unfinished state, on the version read now (a few tries when a report moves it meanwhile). */
    stop(member: Member, workId: string): Outcome<WorkView> {
      let last: Outcome<WorkView> = NOT_FOUND()
      for (let i = 0; i < 3; i++) {
        last = moveOwn(member, workId, 'stop', null)
        if (last.ok || last.body.code !== 'WORK_CHANGED') return last
      }
      return last
    },
  }
}

export type WorkService = ReturnType<typeof createWorkService>
