/**
 * The AI runs a plugin's demo script holds (`runs:`), for the preview and the screen tests: a screen that follows runs
 * (acb.runs) meets the same scripted runs there as in the demo, instead of the app's "not yet" (UNKNOWN_OP).
 */
import { existsSync, readFileSync } from 'node:fs'
import { parseYamlLite } from '../contract'
import type { Loaded } from '../load'
import type { RunScript } from '../run-player'
import { demoScriptFor } from './export'
import { readRunScripts } from './run-script'

/** The runs of the demo script beside `dir` (none when there is no script or it has no `runs:`); throws on a broken one. */
export function demoRunsFor(dir: string, loaded: Loaded, script: string | null = demoScriptFor(dir, existsSync)): RunScript[] {
  if (!script) return []
  const parsed = parseYamlLite(readFileSync(script, 'utf8'))
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null || Array.isArray(parsed.value)) return []
  const read = readRunScripts(parsed.value as Record<string, unknown>, script, loaded, [])
  if (read.problems.length > 0) throw new Error(['デモの台本の runs が読めません:', ...read.problems].join('\n'))
  return read.runs
}
