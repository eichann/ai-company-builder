/**
 * What a business plugin's steps say about **sending on a site** (owner decisions 2027-01-01), for the frames runs
 * (services/browser-frames.ts). Which step a consultation is for is this server's own record
 * (`plugin_step_consultations`, bound once and for good), never the AI's word.
 *
 * 1. For one record, one step and one destination (domain × method, path and query), one work sends. Another work's write
 *    that went in, may have, or was turned down and not read again closes it — whoever's — until a person moves the record
 *    back to the step's state after it, or answers that it was not done. A step declaring `many_sends` is left out. Rows of
 *    one list (applications the member pressed, of one list) are one work: the requests service sends each row once.
 * 2. A company Skill that a step names (`browser_skills`), and where it writes, is sent only from that step's consultation.
 */
import { isStateStep, type PluginStep } from '../../../shared/core/plugin-declaration'
import { PLUGIN_CONTRACT_V2 } from '../../../shared/core/plugins'
import { BROWSER_PLAN_TIMES } from '../../../shared/core/browser-plans'
import { logError, logId } from '../../lib/error-log'
import type { BrowserSendRules } from '../../ports/browser-frames'
import type { CompanyDataSource } from '../../ports/company-data'
import type { PluginShelf } from './plugin-shelf'

/** How long after its permit a write nobody reported may still be leaving. */
const ON_ITS_WAY_MS = BROWSER_PLAN_TIMES.permit + BROWSER_PLAN_TIMES.grace

export function createStepSends(deps: { companyData: CompanyDataSource; shelf: Pick<PluginShelf, 'find'> }): BrowserSendRules {
  /**
   * The steps of the company's enabled business plugins. `verified`: the files on the shelf are the ones installed — only
   * then does a step's declaration open anything; unverified files still name the Skills their steps use.
   */
  function installedSteps(companyId: string): Array<{ pluginId: string; name: string; step: PluginStep; verified: boolean }> {
    return deps.companyData.forCompany(companyId).plugins.installs().flatMap((i) => {
      const found = i.enabled ? deps.shelf.find(companyId, i.pluginId, i.version) : null
      const m = found?.pkg.manifest
      if (!found || !m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2) return []
      return Object.entries(m.steps).map(([name, step]) => ({ pluginId: i.pluginId, name, step, verified: found.fingerprint === i.fingerprint }))
    })
  }
  /** The record and step the member's consultation was started from; null: an ordinary consultation. */
  const boundOf = (member: { companyId: string; userId: string }, conversationId: string | null) =>
    conversationId === null ? null : deps.companyData.forCompany(member.companyId).pluginSteps.consultationStep(member.userId, conversationId)

  return {
    stepSkills(member, conversationId) {
      const bound = boundOf(member, conversationId)
      const steps = installedSteps(member.companyId)
      const own = new Set(steps.filter(s => bound && s.pluginId === bound.pluginId && s.name === bound.step).flatMap(s => s.step.browserSkills ?? []))
      return { own: [...own], others: [...new Set(steps.flatMap(s => s.step.browserSkills ?? []))].filter(n => !own.has(n)) }
    },

    sentBefore(member, run, target, listRow) {
      const bound = boundOf(member, run.conversationId)
      const { browserFrames, records, plugins } = deps.companyData.forCompany(member.companyId)
      if (!bound || !plugins.installs().some(i => i.pluginId === bound.pluginId && i.enabled)) return null
      const step = installedSteps(member.companyId).find(s => s.verified && s.pluginId === bound.pluginId && s.name === bound.step)?.step
      if (step && (!isStateStep(step) || step.manySends)) return null
      const sends = browserFrames.sendsForStep(bound, run.host, target, run.id, listRow === null ? null : { userId: member.userId, applicationId: listRow })
      if (sends.length === 0) return null
      // What the person is told, in the order they were made: this run's own sends too ('' leaves no run out).
      const all = browserFrames.sendsForStep(bound, run.host, target, '', listRow === null ? null : { userId: member.userId, applicationId: listRow })
      const done = all.filter(s => s.done).at(-1)
      const last = all[all.length - 1]
      const shown = done ?? last
      const closed = { at: shown.permittedAt, userId: shown.userId, unsure: !done, later: shown !== last, count: all.length, last: `${last.runId}:${last.seq}` }
      // The step cannot be read (its files are gone or changed, or a new version dropped it): nothing says it may send again.
      if (!step) {
        logError('plugins', 'a send was refused: the step it came from cannot be read', undefined, { companyId: logId(member.companyId) })
        return closed
      }
      // When the last of them was over: a move made while a write may still be leaving says nothing of it. A report says
      // when. Without one it is the permit plus the time a write has, and no later: the run is closed long after that.
      const over = Math.max(...sends.map(s => {
        if (s.settledAt !== null && !s.unanswered) return Date.parse(s.settledAt)
        return Math.min(Date.parse(s.permittedAt) + ON_ITS_WAY_MS, s.settledAt === null ? Infinity : Date.parse(s.settledAt))
      }))
      // A person's own move back to the step's state after that: never an AI's, and never the server's move from a work's
      // result (`siteRunId`).
      const reopened = records.ledger(bound.recordId).some(e => e.actorKind === 'human' && !e.siteRunId && e.fromState !== e.toState
        && e.toState === step.for.state && Date.parse(e.at) > over)
      return reopened ? null : closed
    },
  }
}
