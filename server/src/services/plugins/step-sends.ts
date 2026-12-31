/**
 * What a business plugin's steps say about **sending on a site** (owner decisions 2027-01-01), for the permit and the start
 * of the frames runs (services/browser-frames.ts `BrowserSendRules`). Which step a consultation is for is this server's own
 * record (`plugin_step_consultations`, bound once and for good), never the AI's word.
 *
 * 1. For one record, one step and one destination (domain × method, path and query), one work sends. Another work's write
 *    that went in, may have, or was turned down and not read again closes it — whoever's — until a person moves the record
 *    back to the step's state after it, or answers that it was not done. A step declaring `many_sends` is left out.
 * 2. A company Skill that a step names (`browser_skills`) sends only from a consultation of a step naming it.
 */
import { isStateStep, type PluginStep } from '../../../shared/core/plugin-declaration'
import { PLUGIN_CONTRACT_V2 } from '../../../shared/core/plugins'
import { parseBrowserSkillPath } from '../../../shared/core/browser-skill'
import type { BrowserSendRules } from '../../ports/browser-frames'
import type { CompanyDataSource } from '../../ports/company-data'
import type { PluginShelf } from './plugin-shelf'

export function createStepSends(deps: { companyData: CompanyDataSource; shelf: Pick<PluginShelf, 'find'> }): BrowserSendRules {
  /** Every step of the company's enabled business plugins, as installed now, with its plugin and name. */
  function installedSteps(companyId: string): Array<{ pluginId: string; name: string; step: PluginStep }> {
    return deps.companyData.forCompany(companyId).plugins.installs().flatMap((i) => {
      const found = i.enabled ? deps.shelf.find(companyId, i.pluginId, i.version) : null
      const m = found?.pkg.manifest
      if (!found || !m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2 || found.fingerprint !== i.fingerprint) return []
      return Object.entries(m.steps).map(([name, step]) => ({ pluginId: i.pluginId, name, step }))
    })
  }
  /** The step the member's consultation was started from, with the record it works for; null: an ordinary consultation. */
  function stepOfConsultation(member: { companyId: string; userId: string }, conversationId: string | null) {
    if (conversationId === null) return null
    const bound = deps.companyData.forCompany(member.companyId).pluginSteps.consultationStep(member.userId, conversationId)
    const step = bound && installedSteps(member.companyId).find(s => s.pluginId === bound.pluginId && s.name === bound.step)?.step
    return bound && step ? { bound, step } : null
  }

  return {
    onlyFromItsStep(member, conversationId, skill) {
      const name = parseBrowserSkillPath(skill)?.name
      if (name === undefined) return false
      const names = (step: PluginStep) => step.browserSkills?.includes(name) === true
      const from = stepOfConsultation(member, conversationId)
      return !(from && names(from.step)) && installedSteps(member.companyId).some(s => names(s.step))
    },

    sentBefore(member, run, target) {
      const from = stepOfConsultation(member, run.conversationId)
      if (!from || !isStateStep(from.step) || from.step.manySends) return false
      const { bound, step } = from
      const { browserFrames, records } = deps.companyData.forCompany(member.companyId)
      const sent = browserFrames.lastSendForStep(bound, run.host, target, run.id)
      if (sent === null) return false
      // A person's own move back to the step's state after that send: never an AI's, and never the server's move from a
      // work's result (`siteRunId`).
      return !records.ledger(bound.recordId).some(e => e.actorKind === 'human' && !e.siteRunId && e.fromState !== e.toState
        && e.toState === step.for.state && e.at > sent)
    },
  }
}
