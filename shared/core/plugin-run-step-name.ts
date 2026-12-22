/**
 * The name a business plugin's step runs under (pure; shared/core). Kept apart from
 * `plugin-step-runs.ts`, which the sync harness loads, so that file's imports stay small.
 */
import { AI_RUN_STEP_MAX, AI_RUN_STEP_RE } from './ai-runs'
import { PLUGIN_ID_RE } from './plugin-declaration'
import { ONTOLOGY_NAME_RE } from './record-types'

/**
 * A step's run is named `<pluginId>__<step>` (a plugin id has no `_`, so the first `__` splits it) and
 * is a run step, so at most `AI_RUN_STEP_MAX` characters. The one copy of that rule: the app and the
 * server build the name here, and installing a version whose step would not fit is refused
 * (`stepRunNameProblems`) instead of the step being left out later without a word.
 */
export const PLUGIN_RUN_STEP_SEPARATOR = '__'

/** `<pluginId>__<step>`, or null when the id or the step is not a name or the whole would not be a run step. */
export function pluginRunStepName(pluginId: string, step: string): string | null {
  const name = `${pluginId}${PLUGIN_RUN_STEP_SEPARATOR}${step}`
  return PLUGIN_ID_RE.test(pluginId) && ONTOLOGY_NAME_RE.test(step) && AI_RUN_STEP_RE.test(name) ? name : null
}

/** For each declared step whose run name would be too long: what to tell the person installing it (plain Japanese). */
export function stepRunNameProblems(manifest: { id: string; steps?: Readonly<Record<string, unknown>> }): string[] {
  const out: string[] = []
  for (const step of Object.keys(manifest.steps ?? {})) {
    const length = manifest.id.length + PLUGIN_RUN_STEP_SEPARATOR.length + step.length
    if (length > AI_RUN_STEP_MAX) {
      out.push(`手順「${step}」の名前が長すぎます（プラグインの名前と合わせて ${length} 文字。${AI_RUN_STEP_MAX} 文字までです）`)
    }
  }
  return out
}
