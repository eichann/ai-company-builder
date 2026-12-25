// これを外すと起きる事故：会社が認めていない送信や、本人が許していない形の送信が、だれも見ないまま会社の名前で出ていく
/**
 * 慣れた仕事は、押さずに任せる, for a browser send (shared/core/browser-familiar.ts is the one rule; tables:
 * db/schema/browser-familiar.ts). An owner or admin marks one send of an approved Skill; the person who pressed that same
 * send often enough lets the next ones leave; one that is refused, not known to have arrived, or said to be wrong takes it
 * back. The site's answer is all this server knows: that a send went in as meant is the person's to say (`wrong`). This service keeps the three and answers one question, `press`, to the frames' permit: it opens no other guard.
 *
 * - **Marks and answers are people's**: none of it is reachable with the AI's pass (not in `AI_ROUTES`), and a yes is
 *   taken only when this server's own rows say it is time to ask, from the very PC that sent (its key, as for a press).
 * - `press` sees neither a site taken off, the AI stop nor an approval taken back: it stands in the permit's place of the
 *   press and nowhere else, behind the guards that do.
 * - **Pressed one by one** is what counts: a send whose press covered several is `together`, and `record` comes after the
 *   permit's `pagePermitted`, whose row says so (the table refuses the wrong word). A list's rows are recorded too: else the same send asked again
 *   would not be known as sent before.
 */
import {
  BROWSER_FAMILIAR_DECLINE_DAYS, BROWSER_FAMILIAR_UNUSED_DAYS, browserFamiliarCount, browserFamiliarMarkRefusal, browserFamiliarPress,
  type BrowserFamiliarPress, type BrowserFamiliarSample, type BrowserFamiliarTold,
} from '../../shared/core/browser-familiar'
import type { BrowserFreeSendAsk, BrowserFreeSendMark, BrowserFreeSendPermission } from '../../shared/types/browser-familiar'
import type { FreeSendMarkRow, FreeSendPermissionRow, SendShapeKey, SendShapeRow } from '../ports/browser-familiar'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { Transactions } from '../ports/transactions'
import { hasFullAccess, type Member } from './access'
import type { BrowserDeviceGate } from './browser-devices'
import type { BrowserSkillService } from './browser-skills'
import { ok, refuse, type Outcome, type Refusal } from './outcome'

const W = {
  forbidden: '押さずに送ってよい物を決められるのは、管理者だけです',
  notFound: '見つかりません',
  bad: '送られた内容を読めませんでした',
  changed: '手順の承認が新しくなっています。開き直して、もう一度確かめてください',
  notMarkable: 'この送信は、毎回本人が押して送ります（お金・添付・消す操作・欄を決めていない送信は対象になりません）',
  already: 'この送信は、もう決めてあります。変える時は、いまの決めを外してください',
  otherPc: '送った PC の ACB で答えてください',
  notYet: 'まだ決められません。同じ形の送信がもう少し続いてから、お聞きします',
} as const

const DAY_MS = 86_400_000
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every(k => keys.includes(k))
const isPlace = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1
/** One clean line of an admin's words. */
// eslint-disable-next-line no-control-regex
const isLine = (v: unknown, max: number): v is string => typeof v === 'string' && v === v.trim() && v.length >= 1 && v.length <= max && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v)

export interface BrowserFamiliarDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  skills: Pick<BrowserSkillService, 'approvedFrames' | 'stillApproved'>
  devices: Pick<BrowserDeviceGate, 'check'>
}

/** A send about to be permitted, as the permit knows it (`sent`: the names of the fields it carries). */
export interface FamiliarSend { runId: string; key: SendShapeKey; wholeMark: string; askId: string; sent: readonly string[]; told: BrowserFamiliarTold }

export function createBrowserFamiliarService(deps: BrowserFamiliarDeps) {
  const repo = (companyId: string) => deps.companyData.forCompany(companyId).browserFamiliar
  const iso = () => new Date(deps.clock.nowMs()).toISOString()
  const bad = (): Refusal => refuse('bad-request', W.bad, { code: 'BROWSER_FREE_SEND_BAD_REQUEST' })
  const missing = (): Refusal => refuse('not-found', W.notFound, { code: 'BROWSER_FREE_SEND_NOT_FOUND' })
  const markView = (m: FreeSendMarkRow): BrowserFreeSendMark => ({ approval: m.approvalSeq, frame: m.frameIdx, changing: m.changing, undoWords: m.undoWords, markedAt: m.markedAt })

  /** The member's own send as recorded, or null: another's is not there. */
  function ownSend(member: Member, run: unknown, write: unknown): SendShapeRow | null {
    if (typeof run !== 'string' || !isPlace(write)) return null
    const s = repo(member.companyId).shape(run, write)
    return s && s.userId === member.userId ? s : null
  }

  /** A permission not used for long: it lets nothing leave until the person was asked again. */
  function isUnused(companyId: string, p: FreeSendPermissionRow): boolean {
    const last = repo(companyId).lastFree(p)
    return deps.clock.nowMs() - Math.max(Date.parse(p.grantedAt), last === null ? 0 : Date.parse(last)) >= BROWSER_FAMILIAR_UNUSED_DAYS * DAY_MS
  }

  /** Whether to ask about sends of this shape now: marked, not allowed yet, not declined lately, and enough of them. */
  function askOf(companyId: string, key: SendShapeKey): BrowserFreeSendAsk {
    const r = repo(companyId)
    if (!r.mark(key.approvalSeq, key.frameIdx)) return { ask: false, count: 0, again: false }
    const live = r.permission(key)
    if (live) return { ask: isUnused(companyId, live), count: 0, again: true }
    const past = r.permissionsOf(key)
    const samples = r.pressedSends(key).map((s): BrowserFamiliarSample => ({
      at: s.at, went: s.state === 'done' || s.state === 'verified' ? (s.how === 'pressed' ? 'taken' : 'none') : s.state === 'refused' || s.state === 'unknown' ? 'bad' : 'none',
    }))
    // Neither 「今のままにする」 nor a long rest says anything against what was counted.
    const over = [r.lastWrong(key), ...past.filter(p => p.endReason !== 'declined' && p.endReason !== 'unused').map(p => p.endedAt)].filter((at): at is string => at !== null).sort()
    const { count, ready } = browserFamiliarCount(samples, over[over.length - 1] ?? null, iso())
    const declined = past.some(p => p.endReason === 'declined' && deps.clock.nowMs() - Date.parse(p.grantedAt) < BROWSER_FAMILIAR_DECLINE_DAYS * DAY_MS)
    return { ask: ready && !declined, count, again: false }
  }

  return {
    /** GET /browser-send-free-marks?skill= — the marks on the Skill's approval in force (owners / admins). */
    async marks(member: Member, skill: unknown): Promise<Outcome<BrowserFreeSendMark[]>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', W.forbidden, { code: 'BROWSER_FREE_SEND_FORBIDDEN' })
      if (typeof skill !== 'string') return bad()
      const a = await deps.skills.approvedFrames(member, skill)
      if (!a.ok) return a
      return ok(a.value.frames.writes.flatMap((_w, i) => { const m = repo(member.companyId).mark(a.value.approval, i + 1); return m ? [markView(m)] : [] }))
    },

    /** POST /browser-send-free-marks — on exactly the approval the admin saw, for a send the rule lets be marked. */
    async mark(member: Member, body: unknown): Promise<Outcome<BrowserFreeSendMark>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', W.forbidden, { code: 'BROWSER_FREE_SEND_FORBIDDEN' })
      if (!isMap(body) || !onlyKeys(body, ['skill', 'approval', 'frame', 'changing', 'undoWords', 'inHouse', 'noMoney'])) return bad()
      const { skill, approval, frame, changing, undoWords } = body
      if (typeof skill !== 'string' || !isPlace(approval) || !isPlace(frame) || !isLine(undoWords, 200) || body.inHouse !== true || body.noMoney !== true) return bad()
      if (!Array.isArray(changing) || !changing.every((f): f is string => typeof f === 'string')) return bad()
      const a = await deps.skills.approvedFrames(member, skill)
      if (!a.ok) return a
      const send = a.value.frames.writes[frame - 1]
      if (!send) return refuse('conflict', W.changed, { code: 'BROWSER_FREE_SEND_APPROVAL_CHANGED' })
      const why = browserFamiliarMarkRefusal(send, changing)
      if (why) return refuse('conflict', W.notMarkable, { code: 'BROWSER_FREE_SEND_NOT_MARKABLE', reason: why.why, ...(why.field === null ? {} : { field: why.field }) })
      return deps.transactions.run((): Outcome<BrowserFreeSendMark> => {
        // Exactly the approval the admin saw, still in force now (the Skill was read before the transaction).
        if (!deps.skills.stillApproved(member, a.value.skill, a.value.declarationHash, approval)) return refuse('conflict', W.changed, { code: 'BROWSER_FREE_SEND_APPROVAL_CHANGED' })
        const r = repo(member.companyId)
        if (r.mark(approval, frame)) return refuse('conflict', W.already, { code: 'BROWSER_FREE_SEND_MARKED' })
        const row: FreeSendMarkRow = { approvalSeq: approval, frameIdx: frame, changing, undoWords, markedBy: member.userId, markedAt: iso() }
        r.insertMark(row)
        return ok(markView(row))
      })
    },

    /** POST /browser-send-free-marks/end — every send of it is pressed again, at once, whoever had been let. */
    endMark(member: Member, body: unknown): Outcome<{ ended: true }> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', W.forbidden, { code: 'BROWSER_FREE_SEND_FORBIDDEN' })
      if (!isMap(body) || !onlyKeys(body, ['approval', 'frame']) || !isPlace(body.approval) || !isPlace(body.frame)) return bad()
      return repo(member.companyId).endMark(body.approval, body.frame, member.userId, iso()) ? ok({ ended: true }) : missing()
    },

    /** GET /browser-send-free-permissions/ask?run=&write= — after a send of the member's own. */
    ask(member: Member, run: unknown, write: unknown): Outcome<BrowserFreeSendAsk> {
      const s = ownSend(member, run, write)
      return s ? ok(askOf(member.companyId, s)) : missing()
    },

    /** GET /browser-send-free-permissions — the member's own, in force. */
    permissions(member: Member): Outcome<BrowserFreeSendPermission[]> {
      const r = repo(member.companyId)
      return ok(r.livePermissionsOf(member.userId).map(p => ({ id: p.id, approval: p.approvalSeq, frame: p.frameIdx, undoWords: r.mark(p.approvalSeq, p.frameIdx)?.undoWords ?? '', grantedAt: p.grantedAt, unused: isUnused(member.companyId, p) })))
    },

    /** POST /browser-send-free-permissions — the person's ［はい］ or ［今のままにする］, only while it is time to ask. */
    answer(member: Member, body: unknown, deviceKey?: string): Outcome<{ free: boolean }> {
      if (!isMap(body) || !onlyKeys(body, ['run', 'write', 'answer']) || (body.answer !== 'free' && body.answer !== 'press')) return bad()
      const free = body.answer === 'free'
      return deps.transactions.run((): Outcome<{ free: boolean }> => {
        const s = ownSend(member, body.run, body.write)
        if (!s) return missing()
        const r = repo(member.companyId)
        // A yes weighs as much as the presses it stands for: this PC's key, and the PC that sent.
        if (free) {
          const pc = deps.devices.check(member, deviceKey, null)
          if (!pc.ok) return pc
          if (pc.value.deviceId !== s.deviceId) return refuse('conflict', W.otherPc, { code: 'BROWSER_DEVICE_ELSEWHERE' })
        }
        const live = r.permission(s)
        // Pressed twice: the same answer.
        if (free && live && !isUnused(member.companyId, live)) return ok({ free })
        const mark = r.mark(s.approvalSeq, s.frameIdx)
        if (!mark || !askOf(member.companyId, s).ask) return refuse('conflict', W.notYet, { code: 'BROWSER_FREE_SEND_NOT_YET' })
        if (live) r.endPermission(live.id, iso(), 'unused')
        r.insertPermission({
          id: deps.ids.newId(), userId: s.userId, deviceId: s.deviceId, approvalSeq: s.approvalSeq, frameIdx: s.frameIdx, sameMark: s.sameMark, markedAt: mark.markedAt, grantedAt: iso(),
        }, !free)
        return ok({ free })
      })
    },

    /** POST /browser-send-free-permissions/end { id } — the person takes theirs back; asked again, the same answer. */
    endPermission(member: Member, body: unknown): Outcome<{ ended: true }> {
      if (!isMap(body) || !onlyKeys(body, ['id']) || typeof body.id !== 'string') return bad()
      const id = body.id
      const p = repo(member.companyId).permissionById(id)
      if (!p || p.userId !== member.userId) return missing()
      repo(member.companyId).endPermission(id, iso(), 'person')
      return ok({ ended: true })
    },

    /**
     * POST /browser-send-wrongs { run, write, said } — 「間違っていた」, or that it went in as something else: about any send of
     * theirs, pressed or not, from before the mark too. From any PC: it only takes back.
     */
    wrong(member: Member, body: unknown): Outcome<{ said: true }> {
      if (!isMap(body) || !onlyKeys(body, ['run', 'write', 'said']) || (body.said !== 'differs' && body.said !== 'wrong')) return bad()
      const { run, write } = body
      if (typeof run !== 'string' || !isPlace(write) || repo(member.companyId).sender(run, write) !== member.userId) return missing()
      repo(member.companyId).insertWrong({ runId: run, seq: write, said: body.said, saidBy: member.userId, saidAt: iso() })
      return ok({ said: true })
    },

    /**
     * May this send leave without the person's press? Asked inside the permit's transaction, in the place of the press alone:
     * every other guard of the permit still stands. Anything but a permission id is a press, with why.
     */
    press(companyId: string, send: FamiliarSend): { free: string } | { press: BrowserFamiliarPress } {
      const r = repo(companyId)
      const mark = r.mark(send.key.approvalSeq, send.key.frameIdx)
      const permission = r.permission(send.key)
      const why = browserFamiliarPress({
        mark, permitted: permission !== null, unused: permission !== null && isUnused(companyId, permission), sent: send.sent, told: send.told,
        sentBefore: r.sentWhole(send.key.userId, send.key.deviceId, send.wholeMark), requestUsed: r.requestUsed(send.key.userId, send.askId, send.runId),
        today: r.freeSince(send.key.userId, new Date(deps.clock.nowMs() - DAY_MS).toISOString()),
      })
      if (why) return { press: why }
      return permission ? { free: permission.id } : { press: 'no-permission' }
    },

    /** Keep a send's shape, in its permit's transaction: pressed on its own card, on a press that covered several, or left under `free`. Nothing without a mark. */
    record(companyId: string, at: { runId: string; seq: number }, send: Pick<FamiliarSend, 'key' | 'wholeMark'>, how: 'pressed' | 'together' | { free: string; askId: string }): void {
      const r = repo(companyId)
      if (!r.mark(send.key.approvalSeq, send.key.frameIdx)) return
      const free = typeof how === 'string' ? null : how
      r.insertShape({ ...send.key, ...at, wholeMark: send.wholeMark, how: typeof how === 'string' ? how : 'free', permissionId: free?.free ?? null, askId: free?.askId ?? null, recordedAt: iso() })
    },
  }
}
export type BrowserFamiliarService = ReturnType<typeof createBrowserFamiliarService>
