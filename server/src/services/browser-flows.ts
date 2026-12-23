/**
 * A browser flow's approval (design 「送らない試しと何サイトもまたぐ」 12-23 §3-2, B2a): an owner / admin approves one
 * version of a flow (`flow.yaml`, shared/core/browser-flow.ts) **over exactly the Skill approvals its steps have now**.
 * **The server decides**:
 *
 * - **What is approved is what the server reads**: the flow's `flow.yaml` from the company's own copy (never an app's),
 *   compare-and-set on its hash, and each step's Skill compare-and-set on its approved `browser.yaml` hash **and** that
 *   approval's number (a same-hash re-approval is another approval: the approver saw the one they pinned). The wiring
 *   must fit the steps' approved declarations (`browserFlowChildProblem`). The flow's text is kept with the approval: a run
 *   follows the version approved, never a later file.
 * - **In force** (`inForce`, what a flow run asks — B2b): the flow's latest approval, not revoked; its file still hashing
 *   the same; every step's Skill approval still exactly the pinned one (`stillApproved`: latest, in force, same hash). Any
 *   step's re-approval, revocation or change drops the flow's approval: it is approved again, never silently carried over.
 * - **No mode of its own**: a flow adds no write. Each step is its own Skill's run, with that Skill's card as its approval
 *   says (a flow never skips a step's card).
 * - **Who**: approving, revoking and reading the approval page are owner / admin only. A member asks `inForce` only for a
 *   flow whose place they read now (a department's flow is that department's), and only over Skills they may use.
 */
import {
  BROWSER_FLOW_CHILD_PROBLEM_WORDS, BROWSER_FLOW_LIMITS, BROWSER_FLOW_PROBLEM_WORDS, browserFlowChildOf, browserFlowChildProblem, parseBrowserFlow,
  type BrowserFlow, type BrowserFlowChild,
} from '../../shared/core/browser-flow'
import type { BrowserFlowStepView, BrowserFlowView } from '../../shared/types/browser-flows'
import type { BrowserFlowApprovalRepository, BrowserFlowPinnedChild, BrowserSkillSource } from '../ports/browser-skills'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import { hasFullAccess, type Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'

export interface BrowserFlowDeps {
  companyData: CompanyDataSource
  clock: Clock
  source: Pick<BrowserSkillSource, 'flow' | 'read'>
  /** The Skill approvals' own questions (services/browser-skills.ts, which builds this service with them). */
  skills: {
    approvedFrames(member: Member, skill: string): Promise<Outcome<{ skill: string; declarationHash: string; approval: number }>>
    stillApproved(member: Member, skill: string, declarationHash: string, approval: number): boolean
    readsSkill(member: Member, skill: string): Outcome<string>
  }
  /** A Skill path's place, as the Skill approvals read one (`browserSkillPlaceOf`). */
  placeOf(ref: unknown): { path: string } | null
  sha256(text: string): string
}

export const BROWSER_FLOW_WORDS = Object.freeze({
  forbidden: '流れの承認は、持ち主か管理者だけができます',
  notFound: 'その流れが見つかりません',
  badBody: '頼み方の形が正しくありません',
  changed: '流れか、その手順の Skill の承認が変わりました。今の内容を読み直してから承認してください',
  stepNotApproved: '流れの手順に、まだ承認されていない Skill があります。先にその Skill を承認してください',
  notApproved: 'この流れは承認されていないか、手順の Skill が直されたため、もう一度の承認が要ります',
  notRevocable: 'この流れは承認されていません',
  tooLarge: '流れのファイル（flow.yaml）が大きすぎます',
})
const W = BROWSER_FLOW_WORDS

/** A flow as `inForce` answers it: the approval it rests on, the flow as approved, and each step's pinned Skill approval. */
export interface BrowserFlowInForce {
  flowPath: string
  approval: number
  flow: BrowserFlow
  children: readonly BrowserFlowPinnedChild[]
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(o, k))
const HASH_RE = /^sha256:[0-9a-f]{64}$/

export function createBrowserFlowService(deps: BrowserFlowDeps) {
  const repo = (companyId: string): BrowserFlowApprovalRepository => deps.companyData.forCompany(companyId).browserFlows
  const forbidden = (): Refusal => refuse('forbidden', W.forbidden, { code: 'BROWSER_FLOW_FORBIDDEN' })
  const notFound = (): Refusal => refuse('not-found', W.notFound, { code: 'BROWSER_FLOW_NOT_FOUND' })
  const bad = (): Refusal => refuse('bad-request', W.badBody, { code: 'BROWSER_FLOW_BAD_REQUEST' })
  const hashOf = (text: string) => `sha256:${deps.sha256(text)}`

  /** The flow as the server reads it now: its path as stored, text and hash, and the parsed flow (or why it cannot be). */
  async function readFlow(member: Member, flowRef: unknown) {
    const place = deps.placeOf(flowRef)
    if (!place || !deps.skills.readsSkill(member, place.path).ok) return null
    const read = await deps.source.flow(member.companyId, place.path)
    // Asked again of the path as the server's copy spells it (the place the approval and the read rules name).
    if (!read || !deps.skills.readsSkill(member, read.path).ok) return null
    // The limit on the text as stored (bytes that are not UTF-8 decode longer than they were).
    if (read.text === 'too-large' || new TextEncoder().encode(read.text).length > BROWSER_FLOW_LIMITS.bytes) return { path: read.path, hash: null, text: null, parsed: null, problem: W.tooLarge }
    const parsed = parseBrowserFlow(read.text, read.path)
    return {
      path: read.path, hash: hashOf(read.text), text: read.text,
      parsed: parsed.ok ? parsed.flow : null, problem: parsed.ok ? null : BROWSER_FLOW_PROBLEM_WORDS[parsed.problem],
    }
  }

  /** Each step's Skill as approved now (its declaration read and hashed by the server), or null for a step not approved. */
  async function stepsNow(member: Member, flow: BrowserFlow): Promise<Array<{ pin: BrowserFlowPinnedChild; child: BrowserFlowChild | null } | null>> {
    const out: Array<{ pin: BrowserFlowPinnedChild; child: BrowserFlowChild | null } | null> = []
    for (const step of flow.steps) {
      const approved = await deps.skills.approvedFrames(member, step.skill)
      if (!approved.ok) { out.push(null); continue }
      const content = await deps.source.read(member.companyId, approved.value.skill)
      const text = content && content.declaration !== 'too-large' && hashOf(content.declaration) === approved.value.declarationHash ? content.declaration : null
      out.push({
        pin: { skill: approved.value.skill, declarationHash: approved.value.declarationHash, approval: approved.value.approval },
        child: text === null ? null : browserFlowChildOf(text),
      })
    }
    return out
  }

  /** Is this approval row the flow's latest, not revoked, for this file hash, with every step's pin still the Skill's approval? */
  function pinsHold(member: Member, children: readonly BrowserFlowPinnedChild[]): boolean {
    return children.every(c => deps.skills.stillApproved(member, c.skill, c.declarationHash, c.approval))
  }

  /**
   * The synchronous second look (no git read): approval `seq` is still the flow's latest, not revoked, and every step's
   * pinned Skill approval is still that Skill's latest in force. Asked after the awaits, and by a caller inside its transaction.
   */
  function stillInForce(member: Member, flowPath: string, seq: number): boolean {
    const latest = repo(member.companyId).latest(flowPath)
    return latest !== null && latest.seq === seq && latest.revokedAt === null && pinsHold(member, latest.children)
  }

  /** Each pinned step as the server reads it now (its file, its approval, this member's use of it): exactly the pinned one. */
  async function pinsNow(member: Member, children: readonly BrowserFlowPinnedChild[]): Promise<boolean> {
    for (const c of children) {
      const now = await deps.skills.approvedFrames(member, c.skill)
      if (!now.ok || now.value.skill !== c.skill || now.value.declarationHash !== c.declarationHash || now.value.approval !== c.approval) return false
    }
    return true
  }

  return {
    stillInForce,

    /** GET /browser-skill-approvals?flow= (owner / admin): the flow as the server reads it now, its steps' approvals and its own. */
    async view(member: Member, flowRef: unknown): Promise<Outcome<BrowserFlowView>> {
      if (!hasFullAccess(member.role)) return forbidden()
      const f = await readFlow(member, flowRef)
      if (!f) return notFound()
      const latest = repo(member.companyId).latest(f.path)
      const now = f.parsed ? await stepsNow(member, f.parsed) : []
      const steps: BrowserFlowStepView[] = (f.parsed?.steps ?? []).map((s, i) => ({
        skill: now[i]?.pin.skill ?? s.skill, declarationHash: now[i]?.pin.declarationHash ?? null, approval: now[i]?.pin.approval ?? null,
      }))
      const wiring = f.parsed && now.every(n => n?.child) ? browserFlowChildProblem(f.parsed, now.map(n => n!.child!)) : null
      const problem = f.problem ?? (now.some(n => n === null) ? W.stepNotApproved : wiring ? BROWSER_FLOW_CHILD_PROBLEM_WORDS[wiring] : null)
      const approved = latest !== null && latest.revokedAt === null && latest.flowHash === f.hash && await pinsNow(member, latest.children)
        && stillInForce(member, latest.flowPath, latest.seq)
      return ok({ flow: f.path, flowHash: f.hash, steps, problem, approved, approvedAt: approved ? latest.approvedAt : null })
    },

    /** POST /browser-skill-approvals { flow, flowHash, children: [{ skill, declarationHash, approval }] } (owner / admin). */
    async approve(member: Member, body: unknown): Promise<Outcome<BrowserFlowView>> {
      if (!hasFullAccess(member.role)) return forbidden()
      if (!isMap(body) || !exactKeys(body, ['flow', 'flowHash', 'children']) || typeof body.flowHash !== 'string' || !HASH_RE.test(body.flowHash)) return bad()
      // As the page showed it: a step not approved shows null (refused below with that reason, not as a bad body).
      const seen = body.children
      if (!Array.isArray(seen) || !seen.every(c => isMap(c) && exactKeys(c, ['skill', 'declarationHash', 'approval'])
        && typeof c.skill === 'string' && (c.declarationHash === null || typeof c.declarationHash === 'string')
        && (c.approval === null || Number.isSafeInteger(c.approval)))) return bad()
      const f = await readFlow(member, body.flow)
      if (!f) return notFound()
      if (f.hash !== body.flowHash) return refuse('conflict', W.changed, { code: 'BROWSER_FLOW_CHANGED' })
      if (!f.parsed || f.text === null) return refuse('conflict', f.problem ?? W.badBody, { code: 'BROWSER_FLOW_BAD' })
      const now = await stepsNow(member, f.parsed)
      if (now.some(n => n === null)) return refuse('conflict', W.stepNotApproved, { code: 'BROWSER_FLOW_STEP_NOT_APPROVED' })
      const pins = now.map(n => n!.pin)
      // Exactly the steps' approvals the approver saw: the same Skill, hash and approval number, in order.
      const same = seen.length === pins.length && pins.every((p, i) => {
        const c = seen[i] as Record<string, unknown>
        return c.skill === p.skill && c.declarationHash === p.declarationHash && c.approval === p.approval
      })
      if (!same) return refuse('conflict', W.changed, { code: 'BROWSER_FLOW_CHANGED' })
      if (now.some(n => n!.child === null)) return refuse('conflict', W.changed, { code: 'BROWSER_FLOW_CHANGED' })
      const wiring = browserFlowChildProblem(f.parsed, now.map(n => n!.child!))
      if (wiring) return refuse('conflict', BROWSER_FLOW_CHILD_PROBLEM_WORDS[wiring], { code: 'BROWSER_FLOW_BAD' })
      // The pins read before this write: still each Skill's approval at the moment the row goes in (no await between).
      if (!pinsHold(member, pins)) return refuse('conflict', W.changed, { code: 'BROWSER_FLOW_CHANGED' })
      const at = deps.clock.now()
      repo(member.companyId).insert({ flowPath: f.path, flowHash: f.hash as string, flowText: f.text, children: pins, approvedBy: member.userId, approvedAt: at })
      return ok({ flow: f.path, flowHash: f.hash, steps: pins.map(p => ({ ...p })), problem: null, approved: true, approvedAt: at })
    },

    /** POST /browser-skill-approvals/revoke { flow } (owner / admin): take the flow's latest approval back. */
    revoke(member: Member, body: unknown): Outcome<{ revoked: true }> {
      if (!hasFullAccess(member.role)) return forbidden()
      const place = isMap(body) && exactKeys(body, ['flow']) ? deps.placeOf(body.flow) : null
      if (!place) return bad()
      const r = repo(member.companyId)
      const latest = r.latest(place.path)
      if (!latest || latest.revokedAt !== null || !r.revoke(latest.seq, deps.clock.now(), member.userId)) {
        return refuse('conflict', W.notRevocable, { code: 'BROWSER_FLOW_NOT_APPROVED' })
      }
      return ok({ revoked: true })
    },

    /**
     * What a flow run rests on (B2b): the flow's approval in force for this member now — or why not. Re-reads the flow's
     * file (its hash must be the approved one) and checks every step's pinned Skill approval; answers the flow as approved.
     */
    async inForce(member: Member, flowRef: unknown): Promise<Outcome<BrowserFlowInForce>> {
      const f = await readFlow(member, flowRef)
      if (!f) return notFound()
      const latest = repo(member.companyId).latest(f.path)
      const notApproved = () => refuse('conflict', W.notApproved, { code: 'BROWSER_FLOW_NOT_APPROVED' })
      if (!latest || latest.revokedAt !== null || latest.flowHash !== f.hash || !await pinsNow(member, latest.children)) return notApproved()
      // Read again after the awaits: the same approval, still the latest and not revoked, every pin still its Skill's.
      if (!stillInForce(member, latest.flowPath, latest.seq)) return notApproved()
      const parsed = parseBrowserFlow(latest.flowText, latest.flowPath)
      if (!parsed.ok) return refuse('conflict', W.notApproved, { code: 'BROWSER_FLOW_NOT_APPROVED' })
      return ok({ flowPath: latest.flowPath, approval: latest.seq, flow: parsed.flow, children: latest.children })
    },
  }
}

export type BrowserFlowService = ReturnType<typeof createBrowserFlowService>
