/**
 * One application as one operation (shared/core/browser-request.ts; `model/browser-plan/RequestLife.tla`), on the server:
 * the app keeps the approved contents in its main process and hands the server digests only (the payload's and each page's
 * part); the person presses once for one or several applications of the same origin (owner 12-23: 「1回の押しでまとめて」), or
 * once for the rest of a list after its first rows were pressed one by one and done (`list`, owner 12-24);
 * a frames run of the same host is ADMITTED to send one within the press's time (10 minutes; a list's: 2 hours), once; then each page's permit (the
 * frames service's own permit, in its transaction) also asks `MayPermit` here, and each write's report moves its page.
 *
 * Built by the frames service only (services/browser-frames.ts): the admission and the page permit share its gate (this PC,
 * the mode and levels, the AI stop, the person's level, the Skill's approval) and its transaction. Nothing here names a
 * site or keeps a value; the routes are the member's session only (never in AI_ROUTES), so the AI never presses.
 */
import {
  BROWSER_REQUEST_HOLD_MS, BROWSER_REQUEST_LIST, BROWSER_REQUEST_MAX_PAGES, BROWSER_REQUEST_PRESSES, browserRequestAdmitRefusal, browserRequestListStopped,
  browserRequestPermitRefusal,
  type BrowserRequestPageState,
} from '../../shared/core/browser-request'
import type { BrowserSkillApprovalMode } from '../../shared/types/browser-skills'
import type { BrowserRequestPress, BrowserRequestPressRegistered, BrowserRequestView } from '../../shared/types/browser-requests'
import type { BrowserFrameRepository, BrowserRequestRow, FrameRow, FrameRunRow } from '../ports/browser-frames'
import type { Clock, IdGenerator, MonotonicClock } from '../ports/clock'
import type { TokenDigest } from '../ports/key-broker'
import type { Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import { mayHaveLeft, sendOutcomeOf } from '../../shared/core/send-outcome'

/** What a member reads when an application is refused (plain words; the code says which rule). */
export const BROWSER_REQUEST_WORDS = {
  badRequest: '申請の中身を読み取れませんでした。アプリを新しくしてからもう一度試してください',
  notFound: 'この申請は見つかりませんでした',
  taken: 'この申請は作れません。作業をはじめからやり直してください',
  sent: 'この申請は送り始めたか、もう終わっているので、中身を変えられません',
  shapeChanged: '申請の送り先か画面の数が変わりました。新しい申請として作り直してください',
  tooMany: '一度に押せる申請は 5 件までです。分けて確かめてください',
  listTooMany: '一覧で一度に任せられるのは 50 件までです。分けて確かめてください',
  listFirst: '一覧でまとめて任せられるのは、最初の 2 件を1件ずつ確かめて送り終えてからです',
  listNotAhead: 'この作業は、前もって承認された Skill ではないので、まとめて任せられません。1件ずつ確かめてください',
  listOneByOne: 'この作業は、人が1件ずつ確かめて送る決まりなので、まとめて任せられません',
  listOtherSkill: '一覧を確かめた後に、Skill か承認が変わりました（送っていません）。残りをもう一度確かめてください',
  listLate: '一覧を任せてから 2 時間が過ぎたので、残りは送りませんでした。残りをもう一度確かめてください',
  listStopped: 'サイトに 2 件続けて断られたので、残りを止めました。断られた行を確かめてください',
  notTogether: '一緒に押せるのは、同じ作業の申請だけです',
  versionChanged: '申請の中身が変わりました。カードからもう一度確かめてください',
  pressRefused: 'この押しは受け付けられません。カードからもう一度確かめてください',
  notPressed: 'まだ本人が［申請する］を押していません',
  pressLate: '押してから 10 分が過ぎたので送りませんでした。カードからもう一度確かめてください',
  restarted: 'ACB のサーバーが入れ替わったので送りませんでした。カードからもう一度確かめてください',
  inDoubt: '同じ作業の申請で、送れたか分からないものがあります。先にそれを確かめてください',
  otherHost: 'この作業では、この申請を送れません',
  part: '確かめた中身と、送ろうとしている中身が違います（送っていません）',
  readBack: '下書きを読み直して、確かめた中身と同じだった時だけ最後の画面を送ります',
  order: '申請の画面は順番に1回ずつ送ります',
  applicationRequired: 'この作業は申請を送っているので、申請の画面としてだけ書き込めます',
  notSettleable: 'この申請は、送れたか分からない状態ではありません',
  notSending: 'この申請は、いま送れる状態ではありません（送っていません）',
  cardLate: 'このカードは、出てから 10 分が過ぎました。カードからもう一度確かめてください',
} as const
const W = BROWSER_REQUEST_WORDS

const ID_RE = /^br_[0-9a-f]{32}$/
const KEY_RE = /^[A-Za-z0-9._:-]{1,80}$/
const HOST_RE = /^[a-z0-9.-]{1,253}$/
const DIGEST_RE = /^hmac:[0-9a-f]{64}$/
const TOKEN_RE = /^[0-9a-f]{64}$/

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const keysWithin = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).every(k => keys.includes(k))
const iso = (ms: number) => new Date(ms).toISOString()

export interface BrowserRequestDeps {
  repo: (companyId: string) => BrowserFrameRepository
  clock: Clock
  monotonic: MonotonicClock
  ids: IdGenerator
  tokenDigest: TokenDigest
  /** The frames' gate for this member, host and PC (no run: a press is not of a run). */
  gate: (member: Member, host: string, deviceKey: string | undefined) => Outcome<unknown>
  /** This PC's registration only (an answer about the past is recorded whatever the levels or the stop say now). */
  pc: (member: Member, deviceKey: string | undefined) => Outcome<unknown>
  /** How this very approval of the Skill was given (`pre_approved`: 「前もって承認」), or null when it is no longer in force. */
  /** The write goes only with its own press on its own card (browser-frames.ts, the one place that says it). */
  ownPressOnly: (companyId: string, run: FrameRunRow, frame: FrameRow) => boolean
  approvalMode: (member: Member, skill: string, declarationHash: string, approval: number) => BrowserSkillApprovalMode | null
}

const view = (row: BrowserRequestRow): BrowserRequestView => ({
  id: row.id, version: row.version, state: row.state, pages: row.pageStates, readBack: row.readBack,
  ...(row.pressedAt && row.state !== 'drafted' ? { pressedAt: row.pressedAt } : {}),
})

const PRESS_CLEARED = { pressTokenHash: null, pressedVersion: null, pressedBy: null, pressedAt: null, pressedMonoMs: null, pressedBoot: null, pressBatch: null }

export function createBrowserRequests(deps: BrowserRequestDeps) {
  const { repo, clock, monotonic, ids, tokenDigest } = deps
  const bad = (): Refusal => refuse('bad-request', W.badRequest, { code: 'BROWSER_REQUEST_BAD_REQUEST' })
  const missing = (): Refusal => refuse('not-found', W.notFound, { code: 'BROWSER_REQUEST_NOT_FOUND' })

  /** The member's own application (anyone else's: the same 404 as none). */
  function own(member: Member, id: unknown): BrowserRequestRow | null {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null
    const row = repo(member.companyId).request(id)
    return row && row.userId === member.userId ? fresh(member.companyId, row) : null
  }

  /**
   * `Lapse` / `Restart` (RequestLife.tla): a press not admitted within its time, or made before the server restarted, no
   * longer counts — the application goes back to `drafted` at the same version, its press cleared (pressed again on the card).
   */
  function fresh(companyId: string, row: BrowserRequestRow): BrowserRequestRow {
    if (row.state !== 'approved' && row.state !== 'sending') return row
    if (!pressPast(companyId, row)) return row
    const r = repo(companyId)
    if (row.state === 'approved') r.updateRequest(row.id, 'approved', row.version, { state: 'drafted', ...PRESS_CLEARED })
    // `SendingEnds` at the deadline (or after a restart): with no page in flight, nothing more of it is sent.
    else if (!row.pageStates.includes('permitted')) {
      r.updateRequest(row.id, 'sending', row.version, { state: row.pageStates.includes('done') ? 'partial' : 'not_sent', endReason: 'late', endedAt: iso(clock.nowMs()) })
    }
    return r.request(row.id) as BrowserRequestRow
  }

  /** The approval a row's list press is good for, or null: pressed (or registered) with a card of 1 to 5. */
  const listOf = (companyId: string, row: BrowserRequestRow): number | null =>
    (row.pressTokenHash === null ? null : repo(companyId).requestCard(row.pressTokenHash)?.listApprovalSeq ?? null)
  const holdOf = (companyId: string, row: BrowserRequestRow): number => BROWSER_REQUEST_PRESSES[listOf(companyId, row) === null ? 'each' : 'list'].holdMs

  /** The rows pressed together with this one. */
  const batchRows = (companyId: string, row: BrowserRequestRow) => repo(companyId).requestsOfOrigin(row.origin).filter(x => x.pressBatch === row.pressBatch)

  /** Past the press's time (10 minutes; a list's: 2 hours), or the press made by another start of the server. */
  function pressPast(companyId: string, row: BrowserRequestRow): boolean {
    const age = monotonic.monoMs() - (row.pressedMonoMs as number)
    return row.pressedBoot !== monotonic.bootId || !(age >= 0 && age < holdOf(companyId, row))
  }

  /** Why a press no longer counts, judged before it is cleared (the member reads the true reason). */
  function pressPastWhy(member: Member, id: string): 'press-late' | 'list-late' | 'restarted' | null {
    if (!ID_RE.test(id)) return null
    const raw = repo(member.companyId).request(id)
    if (!raw || raw.userId !== member.userId || raw.state !== 'approved' || !pressPast(member.companyId, raw)) return null
    return raw.pressedBoot !== monotonic.bootId ? 'restarted' : listOf(member.companyId, raw) === null ? 'press-late' : 'list-late'
  }

  /** `[{ id, version }]` of a press or its registration (1 to the batch's most, no repeats), or null. */
  function refsOf(v: unknown): Array<{ id: string; version: number }> | null {
    if (!Array.isArray(v) || v.length < 1) return null
    const refs = v.map(x => (isMap(x) && keysWithin(x, ['id', 'version']) && typeof x.id === 'string' && ID_RE.test(x.id) && Number.isSafeInteger(x.version) && (x.version as number) >= 1
      ? { id: x.id, version: x.version as number } : null))
    if (refs.some(x => x === null)) return null
    const out = refs as Array<{ id: string; version: number }>
    return new Set(out.map(x => x.id)).size === out.length ? out : null
  }

  /** The rows a press names: all the member's own, of one origin, each at the version the card showed. */
  function batchOf(member: Member, refs: Array<{ id: string; version: number }>, kind: keyof typeof BROWSER_REQUEST_PRESSES): Outcome<BrowserRequestRow[]> {
    if (refs.length > BROWSER_REQUEST_PRESSES[kind].max) return refuse('conflict', kind === 'list' ? W.listTooMany : W.tooMany, { code: 'BROWSER_REQUEST_BATCH_TOO_MANY' })
    const rows: BrowserRequestRow[] = []
    for (const ref of refs) {
      const row = own(member, ref.id)
      if (!row) return missing()
      if (row.version !== ref.version) return refuse('conflict', W.versionChanged, { code: 'BROWSER_REQUEST_VERSION_CHANGED' })
      rows.push(row)
    }
    if (new Set(rows.map(r => r.origin)).size !== 1) return refuse('conflict', W.notTogether, { code: 'BROWSER_REQUEST_NOT_TOGETHER' })
    return ok(rows)
  }

  /**
   * May these rows be pressed as one list, and for which Skill approval? Read from this server's own rows, never the app's
   * word: at least `firstDone` rows of the same list (origin, kind, site, pages) are done, each pressed on its own, by
   * runs of one approval that is still in force and approved ahead — and no write of that Skill is one the person sends
   * one by one (`ownPressOnly`: a `confirm: person` write the company did not mark for a list).
   */
  function listApproval(member: Member, rows: BrowserRequestRow[]): Outcome<number> {
    const r = repo(member.companyId)
    const { origin, capability, host, pages } = rows[0]
    if (rows.some(x => x.capability !== capability || x.host !== host || x.pages !== pages)) return refuse('conflict', W.notTogether, { code: 'BROWSER_REQUEST_NOT_TOGETHER' })
    const first = new Map<number, { run: FrameRunRow; presses: Set<string> }>()
    const all = r.requestsOfOrigin(origin)
    for (const row of all) {
      if (row.userId !== member.userId || row.state !== 'done' || row.capability !== capability || row.host !== host || row.pages !== pages) continue
      const run = row.sendingRunId === null ? null : r.run(row.sendingRunId)
      // Its own press: nothing else was pressed with it.
      if (!run || run.approvalSeq === null || row.pressBatch === null || all.some(x => x.id !== row.id && x.pressBatch === row.pressBatch)) continue
      const seen = first.get(run.approvalSeq) ?? { run, presses: new Set<string>() }
      seen.presses.add(row.pressBatch)
      first.set(run.approvalSeq, seen)
    }
    const latest = Math.max(...first.keys())
    const { run, presses } = first.get(latest) ?? { run: null, presses: new Set<string>() }
    const mode = run ? deps.approvalMode(member, run.skill as string, run.declarationHash as string, latest) : null
    if (!run || mode === null || presses.size < BROWSER_REQUEST_LIST.firstDone) return refuse('conflict', W.listFirst, { code: 'BROWSER_REQUEST_LIST_FIRST' })
    if (r.frames(run.id).some(f => deps.ownPressOnly(member.companyId, run, f))) return refuse('conflict', W.listOneByOne, { code: 'BROWSER_REQUEST_LIST_ONE_BY_ONE' })
    if (mode !== 'pre_approved') return refuse('conflict', W.listNotAhead, { code: 'BROWSER_REQUEST_LIST_NOT_AHEAD' })
    return ok(latest)
  }

  /** `DoubtBlocks`: an application of this member's, of the same origin, whose result is not known (`except` itself). */
  const doubtIn = (member: Member, origin: string, except?: string) => repo(member.companyId).requestsOfOrigin(origin)
    .some(x => x.userId === member.userId && x.id !== except && (x.state === 'unknown' || x.state === 'handed'))

  return {
    /**
     * `Draft` / `NewVersion` — POST /browser-requests { origin, capability, item, host, pages, payload, parts }: the app's
     * snapshot of one application, as digests. The same contents again answer the same version; other contents before
     * admission make the next version (back to drafted, the press of the old one gone). Once sent: refused.
     */
    draft(member: Member, body: unknown): Outcome<BrowserRequestView> {
      if (!isMap(body) || !keysWithin(body, ['origin', 'capability', 'item', 'host', 'pages', 'payload', 'parts'])) return bad()
      const { origin, capability, item, host, pages, payload, parts } = body
      if (typeof origin !== 'string' || !KEY_RE.test(origin) || typeof capability !== 'string' || !KEY_RE.test(capability) || typeof item !== 'string' || !KEY_RE.test(item)) return bad()
      if (typeof host !== 'string' || !HOST_RE.test(host) || !Number.isSafeInteger(pages) || (pages as number) < 1 || (pages as number) > BROWSER_REQUEST_MAX_PAGES) return bad()
      if (typeof payload !== 'string' || !DIGEST_RE.test(payload) || !Array.isArray(parts) || parts.length !== pages || !parts.every(p => typeof p === 'string' && DIGEST_RE.test(p))) return bad()
      const partList = parts as string[]
      const r = repo(member.companyId)
      const now = clock.nowMs()
      const found = r.requestAt(origin, capability, item)
      if (!found) {
        const id = `br_${ids.newToken().slice(0, 32)}`
        r.insertRequest({ id, userId: member.userId, origin, capability, item, host, pages: pages as number, payloadDigest: payload, parts: partList, createdAt: iso(now) })
        return ok(view(r.request(id) as BrowserRequestRow))
      }
      if (found.userId !== member.userId) return refuse('conflict', W.taken, { code: 'BROWSER_REQUEST_TAKEN' })
      if (found.host !== host || found.pages !== pages) return refuse('conflict', W.shapeChanged, { code: 'BROWSER_REQUEST_SHAPE_CHANGED' })
      const row = fresh(member.companyId, found)
      if (row.payloadDigest === payload && row.parts.join() === partList.join()) return ok(view(row))
      if (row.state !== 'drafted' && row.state !== 'approved') return refuse('conflict', W.sent, { code: 'BROWSER_REQUEST_SENT' })
      if (!r.updateRequest(row.id, row.state, row.version, { state: 'drafted', version: row.version + 1, payloadDigest: payload, parts: partList, ...PRESS_CLEARED })) {
        return refuse('conflict', W.versionChanged, { code: 'BROWSER_REQUEST_VERSION_CHANGED' })
      }
      return ok(view(r.request(row.id) as BrowserRequestRow))
    },

    /** GET /browser-requests/:id: the member's own (never the one-time value). */
    get(member: Member, id: string): Outcome<BrowserRequestView> {
      const row = own(member, id)
      return row ? ok(view(row)) : missing()
    },

    /**
     * `Register` — POST /browser-request-presses { requests: [{ id, version }], list? } with this PC's key: the card for one
     * press of 1 to 5 applications of one origin — or, with `list: true`, of up to 50 rows of a list (`listApproval` says
     * when) — each drafted at the version the card shows. Answers the one-time `pressToken`
     * (only here; each row keeps its sha256). A new card for the same applications retires the old value.
     */
    registerPress(member: Member, body: unknown, deviceKey?: string): Outcome<BrowserRequestPressRegistered> {
      if (!isMap(body) || !keysWithin(body, ['requests', 'list']) || (body.list !== undefined && body.list !== true)) return bad()
      const refs = refsOf(body.requests)
      if (!refs) return bad()
      const batch = batchOf(member, refs, body.list ? 'list' : 'each')
      if (!batch.ok) return batch
      const list = body.list ? listApproval(member, batch.value) : null
      if (list && !list.ok) return list
      for (const row of batch.value) {
        if (row.state !== 'drafted') return refuse('conflict', W.versionChanged, { code: 'BROWSER_REQUEST_NOT_DRAFTED' })
        const passed = deps.gate(member, row.host, deviceKey)
        if (!passed.ok) return passed
      }
      const pressToken = ids.newToken()
      const hash = tokenDigest.digest(pressToken)
      const r = repo(member.companyId)
      r.insertRequestCard({ tokenHash: hash, userId: member.userId, registeredMonoMs: monotonic.monoMs(), registeredBoot: monotonic.bootId, createdAt: iso(clock.nowMs()), listApprovalSeq: list ? list.value : null })
      for (const row of batch.value) {
        if (!r.updateRequest(row.id, 'drafted', row.version, { pressTokenHash: hash })) return refuse('conflict', W.versionChanged, { code: 'BROWSER_REQUEST_VERSION_CHANGED' })
      }
      return ok({ pressToken, expiresAt: iso(clock.nowMs() + BROWSER_REQUEST_HOLD_MS) })
    },

    /**
     * `PersonPresses` — POST /browser-request-presses/press { pressToken, requests: [{ id, version }] } with this PC's key: the
     * person's ［申請する］ for all of them at once, or none. Each must carry this card's one-time value and still be at
     * the version the card showed; the gate must still allow writing. Pressing again is the same answer.
     */
    press(member: Member, body: unknown, deviceKey?: string): Outcome<BrowserRequestPress> {
      if (!isMap(body) || !keysWithin(body, ['pressToken', 'requests']) || typeof body.pressToken !== 'string' || !TOKEN_RE.test(body.pressToken)) return bad()
      const refs = refsOf(body.requests)
      if (!refs) return bad()
      const hash = tokenDigest.digest(body.pressToken)
      const card = repo(member.companyId).requestCard(hash)
      const batch = batchOf(member, refs, card && card.listApprovalSeq !== null ? 'list' : 'each')
      if (!batch.ok) return batch
      if (batch.value.some(row => row.pressTokenHash !== hash)) return refuse('forbidden', W.pressRefused, { code: 'BROWSER_REQUEST_PRESS_REFUSED' })
      // Pressed already with this very card (its answer lost): the same answer.
      if (batch.value.every(row => row.state === 'approved')) {
        const batches = new Set(batch.value.map(row => row.pressBatch))
        if (batches.size === 1) return ok({ requests: batch.value.map(view) })
      }
      // The card is good for 10 minutes from its registration, in the process that registered it (an old card: register again).
      const cardAge = card ? monotonic.monoMs() - card.registeredMonoMs : -1
      if (!card || card.userId !== member.userId || card.registeredBoot !== monotonic.bootId || !(cardAge >= 0 && cardAge < BROWSER_REQUEST_HOLD_MS)) {
        return refuse('conflict', W.cardLate, { code: 'BROWSER_REQUEST_CARD_LATE' })
      }
      for (const row of batch.value) {
        if (row.state !== 'drafted') return refuse('conflict', W.versionChanged, { code: 'BROWSER_REQUEST_NOT_DRAFTED' })
        const passed = deps.gate(member, row.host, deviceKey)
        if (!passed.ok) return passed
      }
      const r = repo(member.companyId)
      const pressBatch = `pb_${ids.newToken().slice(0, 32)}`
      const at = { pressedBy: member.userId, pressedAt: iso(clock.nowMs()), pressedMonoMs: monotonic.monoMs(), pressedBoot: monotonic.bootId, pressBatch }
      for (const row of batch.value) {
        if (!r.updateRequest(row.id, 'drafted', row.version, { state: 'approved', pressedVersion: row.version, ...at })) {
          // Cannot happen inside the one synchronous transaction; if it did, the throw rolls every press of the card back.
          throw new Error('an application moved during its press')
        }
      }
      return ok({ requests: batch.value.map(row => view(r.request(row.id) as BrowserRequestRow)) })
    },

    /**
     * `Admit` (`MayAdmit`) — inside the frames service's transaction, for its open run: the application of the same member
     * and host moves approved → sending, named with this run, once. `gateOpen` is the frames' gate just asked.
     */
    admit(member: Member, run: FrameRunRow, id: string, gateOpen: boolean): Outcome<BrowserRequestView> {
      const past = pressPastWhy(member, id)
      const row = own(member, id)
      if (row && past) return admitRefusal(past)
      if (!row) return missing()
      if (row.host !== run.host) return refuse('conflict', W.otherHost, { code: 'BROWSER_REQUEST_OTHER_HOST' })
      if (row.state === 'sending' && row.sendingRunId === run.id) return ok(view(row))
      const why = browserRequestAdmitRefusal({
        state: row.state, pressedVersion: row.pressedVersion, version: row.version, pressedMonoMs: row.pressedMonoMs, pressedBoot: row.pressedBoot, holdMs: holdOf(member.companyId, row),
        nowMonoMs: monotonic.monoMs(), bootId: monotonic.bootId, gateOpen, doubtInOrigin: doubtIn(member, row.origin),
      })
      if (why) return admitRefusal(why)
      const r = repo(member.companyId)
      const list = listOf(member.companyId, row)
      if (list !== null) {
        // A list's press is for the runs of the approval its first rows went with, and ends with refusals in a row: the rows
        // not sent yet go back to `drafted` (the model's `Lapse`), to be seen and pressed again.
        const batch = batchRows(member.companyId, row)
        const stopped = browserRequestListStopped(batch)
        if (stopped || run.approvalSeq !== list) {
          for (const x of batch) if (x.state === 'approved') r.updateRequest(x.id, 'approved', x.version, { state: 'drafted', ...PRESS_CLEARED })
          return stopped ? refuse('conflict', W.listStopped, { code: 'BROWSER_REQUEST_LIST_STOPPED' }) : refuse('conflict', W.listOtherSkill, { code: 'BROWSER_REQUEST_LIST_OTHER_SKILL' })
        }
      }
      if (!r.updateRequest(row.id, 'approved', row.version, { state: 'sending', sendingRunId: run.id, admittedAt: iso(clock.nowMs()) })) {
        return refuse('conflict', W.versionChanged, { code: 'BROWSER_REQUEST_VERSION_CHANGED' })
      }
      return ok(view(r.request(row.id) as BrowserRequestRow))
    },

    /**
     * `MayPermit(k)` — inside the frames permit's transaction, before a unit is taken: page `page` of the application this
     * run sends, with the part the app holds now. Null when it may go; the caller then records it with `permitted`.
     * A run once admitted to send an application permits nothing but application pages for the rest of its life — also
     * after one was handed over or ended (Codex: else a plain permit would skip the read-back and the order).
     */
    pagePermitRefusal(companyId: string, run: FrameRunRow, application: { id: string; page: number; part: string } | null): Refusal | null {
      const r = repo(companyId)
      if (!application) {
        return r.requestsSentBy(run.id).length > 0 ? refuse('conflict', W.applicationRequired, { code: 'BROWSER_REQUEST_REQUIRED' }) : null
      }
      const row = r.request(application.id)
      if (!row || row.sendingRunId !== run.id || row.userId !== run.userId) return refuse('conflict', W.notPressed, { code: 'BROWSER_REQUEST_NOT_ADMITTED' })
      // Another application of the same origin whose result is not known: this one waits too (as a new admission would).
      if (r.requestsOfOrigin(row.origin).some(x => x.userId === row.userId && x.id !== row.id && (x.state === 'unknown' || x.state === 'handed'))) {
        return refuse('conflict', W.inDoubt, { code: 'BROWSER_REQUEST_IN_DOUBT' })
      }
      const why = browserRequestPermitRefusal({
        state: row.state, page: application.page, pages: row.pageStates, expectedPart: row.parts[application.page - 1] ?? '', heldPart: application.part,
        readBack: row.readBack, pressedMonoMs: row.pressedMonoMs as number, pressedBoot: row.pressedBoot as string, holdMs: holdOf(companyId, row),
        nowMonoMs: monotonic.monoMs(), bootId: monotonic.bootId, gateOpen: true,
      })
      if (!why) {
        // A row admitted before the list stopped does not start either; one whose first page went is let finish.
        const stopped = application.page === 1 && listOf(companyId, row) !== null && browserRequestListStopped(batchRows(companyId, row))
        return stopped ? refuse('conflict', W.listStopped, { code: 'BROWSER_REQUEST_LIST_STOPPED' }) : null
      }
      if (why === 'part') return refuse('conflict', W.part, { code: 'BROWSER_REQUEST_PART_MISMATCH' })
      if (why === 'read-back') return refuse('conflict', W.readBack, { code: 'BROWSER_REQUEST_READ_BACK' })
      if (why === 'late') return refuse('conflict', listOf(companyId, row) === null ? W.pressLate : W.listLate, { code: 'BROWSER_REQUEST_PRESS_LATE' })
      if (why === 'restarted') return refuse('conflict', W.restarted, { code: 'BROWSER_REQUEST_RESTARTED' })
      if (why === 'in-doubt') return refuse('conflict', W.inDoubt, { code: 'BROWSER_REQUEST_IN_DOUBT' })
      if (why === 'not-sending') return refuse('conflict', W.notSending, { code: 'BROWSER_REQUEST_NOT_SENDING' })
      return refuse('conflict', W.order, { code: 'BROWSER_REQUEST_ORDER', reason: why })
    },

    /** The page's permit taken (same transaction): the page is permitted and the write remembered as that page. */
    pagePermitted(companyId: string, runId: string, seq: number, application: { id: string; page: number }): void {
      const r = repo(companyId)
      const row = r.request(application.id) as BrowserRequestRow
      const pageStates = row.pageStates.map((p, i) => (i === application.page - 1 ? 'permitted' : p)) as BrowserRequestPageState[]
      if (!r.updateRequest(row.id, 'sending', row.version, { pageStates })) throw new Error('an application moved during its page permit')
      r.insertRequestWrite(runId, seq, row.id, application.page)
    },

    /**
     * The report of an application's page write (frames `report`, same transaction): done → the page done (the last page:
     * the application done); not sent, or refused by the site and read again unchanged (`checked`) → nothing more of it
     * (`not_sent` before any page went, `partial` after); unknown, or refused and not read again (the site's error is no
     * proof that nothing was saved, as the write ledger has it) → the page and the application unknown: nothing more of
     * its origin until it is settled.
     */
    pageReported(companyId: string, runId: string, seq: number, result: 'done' | 'not_sent' | 'unknown' | 'refused', checked = false): void {
      const r = repo(companyId)
      const link = r.requestWrite(runId, seq)
      if (!link) return
      const row = r.request(link.requestId) as BrowserRequestRow
      if (row.state !== 'sending' || row.pageStates[link.page - 1] !== 'permitted') return
      const now = iso(clock.nowMs())
      const at = (s: BrowserRequestPageState) => row.pageStates.map((p, i) => (i === link.page - 1 ? s : p)) as BrowserRequestPageState[]
      if (result === 'done') {
        const last = link.page === row.pages
        r.updateRequest(row.id, 'sending', row.version, { pageStates: at('done'), ...(last ? { state: 'done', endedAt: now } : {}) })
      } else if (mayHaveLeft(sendOutcomeOf({ ok: false, kind: result === 'not_sent' ? 'not-sent' : result === 'refused' && !checked ? 'unknown' : result }))) {
        // The page may have gone (send-outcome.ts judges the words): stopped here until a person settles it.
        r.updateRequest(row.id, 'sending', row.version, { pageStates: at('unknown'), state: 'unknown' })
      } else {
        const anyDone = row.pageStates.some(p => p === 'done')
        r.updateRequest(row.id, 'sending', row.version, { state: anyDone ? 'partial' : 'not_sent', endReason: result === 'refused' ? 'refused' : 'not-sent', endedAt: now })
      }
    },

    /**
     * `Reconcile` by the write itself (frames `report` / `confirm`, same transaction): the doubt about an application's page
     * write is over — the site's sure answer came late, or the person answered about the write — so the application's is
     * too, and nobody is asked twice. Only an `unknown` application moves; it ends there, never back to sending.
     */
    pageSettled(companyId: string, runId: string, seq: number, landed: boolean, by: 'person' | 'site'): void {
      const r = repo(companyId)
      const link = r.requestWrite(runId, seq)
      const row = link ? r.request(link.requestId) : null
      if (!link || !row || row.state !== 'unknown' || row.pageStates[link.page - 1] !== 'unknown') return
      const state = landed && link.page === row.pages ? 'done' : landed || row.pageStates.includes('done') ? 'partial' : 'not_sent'
      r.updateRequest(row.id, 'unknown', row.version, { state, endReason: by === 'site' && !landed ? 'refused' : by, endedAt: iso(clock.nowMs()) })
    },

    /**
     * A frames run ended (or a report came after it ended): each application it was sending with no page in flight ends —
     * `not_sent` when no page went, `partial` when an earlier one did (its draft is on the site). A page still in flight is
     * left to its report or time-out.
     */
    runEnded(companyId: string, runId: string): void {
      const r = repo(companyId)
      for (const row of r.requestsSentBy(runId)) {
        if (row.state !== 'sending' || row.pageStates.includes('permitted')) continue
        r.updateRequest(row.id, 'sending', row.version, { state: row.pageStates.includes('done') ? 'partial' : 'not_sent', endReason: 'run-ended', endedAt: iso(clock.nowMs()) })
      }
    },

    /**
     * `ReadBack` — POST /browser-frame-runs/:runId/requests/:id/read-back { result: same | differ } (inside the frames
     * service's transaction, its own run and PC): the draft read back after every page before the last was done. `differ`
     * hands the final page to the person on the site (nothing more is sent).
     */
    readBack(member: Member, run: FrameRunRow, id: string, body: unknown): Outcome<BrowserRequestView> {
      if (!isMap(body) || !keysWithin(body, ['result']) || (body.result !== 'same' && body.result !== 'differ')) return bad()
      const row = own(member, id)
      if (!row || row.sendingRunId !== run.id) return missing()
      if (row.readBack === body.result) return ok(view(row))
      // Only an application of several pages, every page before the last done, none in flight (the model's `HandOver`).
      if (row.state !== 'sending' || row.pages < 2 || row.readBack !== 'none' || row.pageStates.slice(0, -1).some(p => p !== 'done') || row.pageStates.includes('permitted')) {
        return refuse('conflict', W.order, { code: 'BROWSER_REQUEST_ORDER', reason: 'read-back' })
      }
      const r = repo(member.companyId)
      r.updateRequest(row.id, 'sending', row.version, { readBack: body.result, ...(body.result === 'differ' ? { state: 'handed' } : {}) })
      return ok(view(r.request(row.id) as BrowserRequestRow))
    },

    /**
     * `Reconcile` — POST /browser-requests/:id/settle { result: done | not_sent | partial } with this PC's key: the person's
     * answer about an application whose result is not known (or that was handed to them on the site). Once.
     */
    settle(member: Member, id: string, body: unknown, deviceKey?: string): Outcome<BrowserRequestView> {
      if (!isMap(body) || !keysWithin(body, ['result']) || !['done', 'not_sent', 'partial'].includes(body.result as string)) return bad()
      const row = own(member, id)
      if (!row) return missing()
      const result = body.result as 'done' | 'not_sent' | 'partial'
      if (row.state === result) return ok(view(row))
      if (row.state !== 'unknown' && row.state !== 'handed') return refuse('conflict', W.notSettleable, { code: 'BROWSER_REQUEST_NOT_SETTLEABLE' })
      const pc = deps.pc(member, deviceKey)
      if (!pc.ok) return pc
      const r = repo(member.companyId)
      r.updateRequest(row.id, row.state, row.version, { state: result, endReason: 'person', endedAt: iso(clock.nowMs()) })
      return ok(view(r.request(row.id) as BrowserRequestRow))
    },
  }

  function admitRefusal(why: NonNullable<ReturnType<typeof browserRequestAdmitRefusal>> | 'list-late'): Refusal {
    switch (why) {
      case 'in-doubt': return refuse('conflict', W.inDoubt, { code: 'BROWSER_REQUEST_IN_DOUBT' })
      case 'not-pressed': case 'not-approved': return refuse('conflict', W.notPressed, { code: 'BROWSER_REQUEST_NOT_PRESSED' })
      case 'stale-press': return refuse('conflict', W.versionChanged, { code: 'BROWSER_REQUEST_VERSION_CHANGED' })
      case 'list-late': return refuse('conflict', W.listLate, { code: 'BROWSER_REQUEST_PRESS_LATE' })
      case 'press-late': return refuse('conflict', W.pressLate, { code: 'BROWSER_REQUEST_PRESS_LATE' })
      case 'restarted': return refuse('conflict', W.restarted, { code: 'BROWSER_REQUEST_RESTARTED' })
      case 'gate': return refuse('conflict', W.notPressed, { code: 'BROWSER_REQUEST_GATE' })
    }
  }
}

export type BrowserRequests = ReturnType<typeof createBrowserRequests>
