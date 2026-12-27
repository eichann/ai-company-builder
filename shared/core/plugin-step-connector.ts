/**
 * What a business plugin's step may ask of the outside: its plugin's operations and calls, the core connectors' roles. One
 * rule for the server's gate, the AI's tool list and the kit. Apart from plugin-step-runs.ts, which sync loads for the
 * deliverable folder: these read the whole declaration.
 *
 * Pure (server/tests/unit/core-purity.test.ts).
 */
import { asksFirst, type PluginManifest, type PluginStep } from './plugin-declaration'

/** May a step call this operation of its own plugin: the plugin declared it, the step has `plugin_operations` (and `approvals` when it asks first). */
export function stepAllowsOperation(step: Pick<PluginStep, 'tools'>, manifest: Pick<PluginManifest, 'operations'>, operation: string): boolean {
  const op = Object.prototype.hasOwnProperty.call(manifest.operations, operation) ? manifest.operations[operation] : undefined
  if (!op || !step.tools.includes('plugin_operations')) return false
  return !asksFirst(op) || step.tools.includes('approvals')
}

/**
 * May a step read through this contract-3 call: only a step a person started
 * (`start: person`, "AI 単独では読めません"), with `plugin_operations`, and a call its
 * plugin declared. The gate and the tool list both ask this.
 */
export function stepAllowsCall(step: Pick<PluginStep, 'tools' | 'start'>, manifest: Pick<PluginManifest, 'calls'>, call: string): boolean {
  return step.start === 'person' && step.tools.includes('plugin_operations') && Object.prototype.hasOwnProperty.call(manifest.calls ?? {}, call)
}

/** May a step use a connector role (`mail.send`): declared as is, or the bare role (`mail`) for all its operations. */
export function stepAllowsConnectorRole(step: Pick<PluginStep, 'connectorRoles'>, role: string): boolean {
  const bare = role.split('.')[0]
  return step.connectorRoles.some(r => r === role || r === bare)
}
