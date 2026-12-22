/**
 * The runs tools of the door (door.ts): a business plugin's `start: person` steps as runs its screen starts and follows
 * (design 「係 B：AI の動きを画面に」 12/22; run contract shared/core/run-events.ts `RUN_OPS`). The run itself is the
 * person's consultation on their own PC, which their app holds; the door decides only
 * - that the step is the screen's own plugin's and starts by a person (`start: person`), on a record the screen is
 *   handed and the person reads now, at the step's state (the steps service's `startPerson`, the core button's rule);
 * - whose runs a screen sees: the person's own consultations of that plugin's steps on that record, no one else's;
 * - that only a screen written for an app that holds runs calls them (`ui.app` ≥ RUNS_NEED_UI_APP): an older app
 *   hands a server answer to the screen as it is, and would hand it the start's answer.
 * After the start's await the grant, the membership and the record are asked again (`stillNow`), as for every write.
 */
import { RUNS_NEED_UI_APP } from '../../../shared/types/plugin-bridge'
import { RUN_OPS } from '../../../shared/core/run-events'
import type { PluginStepStartView } from '../../../shared/types/plugins'
import { ok, refused, type Outcome, type RunReadTools, type RunStartTools } from './operation'

/** Whoever the call runs as (the door's member; generic so this file needs nothing of the access area). */
type Person = { companyId: string; userId: string }

export interface RunsDeps<Member extends Person = Person> {
  steps: {
    /** A person's start of a `start: person` step (services/plugins/plugin-steps.ts `startPerson`): readable, at its state; pins the work. */
    start(member: Member, recordId: string, pluginId: string, step: string): Promise<Outcome<PluginStepStartView>>
    /** The member's own consultations bound to `pluginId`'s steps on the record, newest first (`personRunsOn`). */
    runsOn(member: Member, recordId: string, pluginId: string, limit: number): Array<{ conversationId: string; step: string }>
  }
}

/** What the records grant gives the runs tools (records-tools.ts builds it, as it does the 業務の関数's). */
export interface RunsScope<Member extends Person> {
  member: Member
  plugin: { id: string; manifest: { ui: { app: number | null } | null } }
  /** A record of the scope (a handed type) the person reads now. */
  inScope(recordId: string): boolean
  /** After an await: the grant, the membership and the record asked again; null: no longer there. */
  stillNow(recordId: string): Promise<unknown>
}

/** Most runs a screen is told of one record: the run contract's list (shared/core/run-events.ts `RUN_OPS`). */
const RUNS_LISTED = RUN_OPS['runs.list'].answer.runs.max

export function createRunsTools<Member extends Person>(deps: RunsDeps<Member>, scope: RunsScope<Member>): { read: RunReadTools; 'declared-action': RunStartTools } | null {
  // A screen an older app may show: no runs at all (the one refusal).
  if ((scope.plugin.manifest.ui?.app ?? 1) < RUNS_NEED_UI_APP) return null
  const { member, plugin } = scope
  return {
    read: {
      list(recordId) {
        if (!scope.inScope(recordId)) return refused()
        return ok({ runs: deps.steps.runsOn(member, recordId, plugin.id, RUNS_LISTED) })
      },
    },
    'declared-action': {
      async start(recordId, step) {
        if (!scope.inScope(recordId)) return refused()
        const r = await deps.steps.start(member, recordId, plugin.id, step)
        // Not the plugin's person step, not at its state, its Skill missing…: one refusal (the screen learns nothing apart).
        if (!r.ok) return refused()
        if (!(await scope.stillNow(recordId))) return refused()
        const v = r.value
        return ok({
          step: { name: v.step, label: v.label, procedure: v.procedure, connectorRoles: v.connectorRoles, ...(v.deliverableFolder ? { deliverableFolder: v.deliverableFolder } : {}) },
          pin: v.pin,
        })
      },
    },
  }
}
