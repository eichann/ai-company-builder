// A business plugin's step's procedure on this PC (plan C5, .claude/rules/plugin-steps.md): the
// text the automatic run's first message carries, read from what the work is pinned to —
//   - the plugin's: `steps/<name>.md` of the package's trusted copy (P4, `plugins/gate.ts`: kept for
//     this company now, its bytes equal to the policy's fingerprint, and — when signatures are
//     required — in the company's signed, fresh list); never read from the disk here;
//   - a company Skill's: SKILL.md of the pinned tree in the member's company folder (the tree
//     id the server pinned: the same on every clone with that content). Read from git objects,
//     so a later change of the Skill on disk does not change the procedure of pinned work.
// Not here (not fetched / synced yet, a lazy object) → null: the run is given back for later.

import { isValidSkillName } from '../../../../shared/core/names'
import { STEP_FILE_RE } from '../../../../shared/core/plugin-flow-declaration'
import type { PluginStepProcedurePin } from '../../../shared/ai-turn-steps/plugin'

/** The longest procedure handed to the AI (a procedure is a page of instructions, not a document store). */
const PROCEDURE_MAX_BYTES = 200_000
const TREE_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

export interface ProcedureReaderDeps {
  /** A file of the package's trusted copy for this company (the gate), or null when the gate refuses it. */
  packageFile: (companyId: string, pluginId: string, version: string, file: string) => Promise<Uint8Array | null>
  /** git in the company folder (no lazy fetch: a missing object is "not here", never a download). */
  git: (root: string, args: string[]) => Promise<string>
}

export function createProcedureReader(deps: ProcedureReaderDeps) {
  return async function readProcedure(companyId: string, pin: PluginStepProcedurePin, file: string, companyRoot: string | null): Promise<string | null> {
    if (pin.source === 'plugin') {
      if (!STEP_FILE_RE.test(file)) return null
      const bytes = await deps.packageFile(companyId, pin.pluginId, pin.version, file)
      return bytes && bytes.length <= PROCEDURE_MAX_BYTES ? new TextDecoder().decode(bytes) : null
    }
    if (!companyRoot || !isValidSkillName(pin.skill) || !TREE_RE.test(pin.fingerprint)) return null
    const text = await deps.git(companyRoot, ['cat-file', 'blob', `${pin.fingerprint}:SKILL.md`]).catch(() => null)
    return text !== null && Buffer.byteLength(text) <= PROCEDURE_MAX_BYTES ? text : null
  }
}
