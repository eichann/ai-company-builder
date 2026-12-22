/**
 * 「ブラウザ操作」's 準備の1枚 (UX check 12-23): `GET /browser-readiness?host=…&skill=…` with this PC's key header — can the
 * member have the AI write on that site from this PC now (with that company Skill, when named), and if not, the one next
 * thing to do (shared/core/browser-readiness.ts). It reads **the same facts the write gate reads** (services/browser-frames.ts
 * `gate` and `framesOf`): the PC check, the member's policy (company mode with their override, the site and its level), the
 * AI stop, the person's level, and the Skill's approved declaration. A diagnosis only: it decides nothing, and every
 * start and permit still asks the gate itself.
 *
 * The member's own answer: what it names is theirs to see (their PC, their level, a Skill they may use — a department
 * Skill they cannot read is "not found", as everywhere).
 */
import { browserAiStopped, levelAllows, normalizeBrowserHost, type BrowserOperationSettings } from '../../shared/core/browser-operation'
import { browserWriteReadiness, type BrowserReadinessFacts } from '../../shared/core/browser-readiness'
import type { BrowserReadinessView } from '../../shared/types/browser-readiness'
import type { Clock } from '../ports/clock'
import type { Member } from './access'
import type { BrowserDeviceGate } from './browser-devices'
import type { BrowserSiteGrants } from './browser-site-grants'
import type { BrowserSkillService } from './browser-skills'
import { ok, refuse, type Outcome } from './outcome'

export interface BrowserReadinessDeps {
  clock: Pick<Clock, 'now'>
  browserPolicy: (member: Member) => BrowserOperationSettings
  aiStops: (member: Member) => { all: boolean; tools: readonly string[] }
  devices: Pick<BrowserDeviceGate, 'check'>
  siteGrants: Pick<BrowserSiteGrants, 'allows'>
  skills: Pick<BrowserSkillService, 'resolve' | 'approvedFrames'>
}

export const BROWSER_READINESS_REF_MAX = 600
const BAD = '頼み方の形が正しくありません。'

/** The PC check's refusal as the fact (`check` with no plan: `ELSEWHERE` cannot happen; anything unknown is "not registered"). */
const pcFact = (code: unknown): BrowserReadinessFacts['pc'] =>
  code === 'BROWSER_DEVICE_PENDING' ? 'pending' : code === 'BROWSER_DEVICE_REVOKED' ? 'revoked' : 'none'

/** A Skill refusal's code as the fact (`resolve`, then `approvedFrames`). */
const skillFact = (code: unknown): Exclude<BrowserReadinessFacts['skill'], null | 'ok'> =>
  code === 'BROWSER_SKILL_AMBIGUOUS' ? 'ambiguous'
    : code === 'BROWSER_SKILL_DOMAIN_NOT_REGISTERED' ? 'site-not-registered'
      : code === 'BROWSER_SKILL_BAD_DECLARATION' ? 'unreadable'
        : code === 'BROWSER_SKILL_NOT_APPROVED' ? 'not-approved'
          : 'not-found'

export function createBrowserReadinessService(deps: BrowserReadinessDeps) {
  return {
    /**
     * `host`: the site (a registered domain's spelling); `skill`: a company Skill's name or path. One of them at least;
     * with a Skill, the site is its declaration's domain (a different `host` is a bad request: two questions in one).
     */
    async check(member: Member, query: { host?: string; skill?: string }, deviceKey?: string): Promise<Outcome<BrowserReadinessView>> {
      const { host: askedHost, skill } = query
      if (askedHost === undefined && skill === undefined) return refuse('bad-request', BAD, { code: 'BROWSER_READINESS_BAD_REQUEST' })
      if (skill !== undefined && (skill.length === 0 || skill.length > BROWSER_READINESS_REF_MAX)) return refuse('bad-request', BAD, { code: 'BROWSER_READINESS_BAD_REQUEST' })
      const named = askedHost === undefined ? undefined : normalizeBrowserHost(askedHost)
      if (askedHost !== undefined && (!named || named !== askedHost)) return refuse('bad-request', BAD, { code: 'BROWSER_READINESS_BAD_REQUEST' })

      let skillState: BrowserReadinessFacts['skill'] = null
      let host = named
      if (skill !== undefined) {
        const which = await deps.skills.resolve(member, skill)
        const approved = which.ok ? await deps.skills.approvedFrames(member, which.value) : which
        if (approved.ok) {
          if (host !== undefined && host !== approved.value.frames.domain) return refuse('bad-request', BAD, { code: 'BROWSER_READINESS_BAD_REQUEST' })
          host = approved.value.frames.domain
          skillState = 'ok'
        } else {
          skillState = skillFact(approved.body.code)
        }
      }

      const pc = deps.devices.check(member, deviceKey, null)
      const policy = deps.browserPolicy(member)
      const site = host === undefined ? undefined : policy.sites.find(s => s.host === host)
      const facts: BrowserReadinessFacts = {
        pc: pc.ok ? 'enabled' : pcFact(pc.body.code),
        companyOn: policy.mode === 'on',
        // A Skill not read (so no site known): its own condition is told; the site is not judged on top of it.
        site: host === undefined ? 'write' : !site ? 'none' : levelAllows(site.level, 'write') ? 'write' : 'read',
        aiStopped: browserAiStopped(deps.aiStops(member)),
        personWrites: host === undefined ? true : deps.siteGrants.allows(member, host, 'write'),
        skill: skillState,
      }
      return ok(browserWriteReadiness(facts, deps.clock.now()))
    },
  }
}

export type BrowserReadinessService = ReturnType<typeof createBrowserReadinessService>
