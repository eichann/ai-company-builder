/**
 * The AI runs a plugin's demo script holds (`runs:`), for the preview and the screen tests: a screen that follows runs
 * (acb.runs) meets the same scripted runs there as in the demo, instead of the app's "not yet" (UNKNOWN_OP).
 */
import { existsSync, readFileSync } from 'node:fs'
import { parseYamlLite } from '../contract'
import type { Loaded } from '../load'
import type { RunScript } from '../run-player'
import { demoScriptFor } from './export'
import { worldOf } from './script'
import type { AssumedSeed } from './assumed-ops'
import { readRunScripts } from './run-script'

// TODO(stream B, the real run engine): once a test company (`preview --real`) runs steps, add
// `acb-kit runs capture --as <person> --record <id> --step <step>` that reads its `runs.events` (core reader, version
// RUN_EVENTS_VERSION) and writes demo/runs/<step>.yaml in run-script.ts's form: the runner's events as they are,
// `answered` / `confirmed` / `cancelled` turned into the `then` branch taken, record changes into `act`. The captured
// file is then checked and played exactly like a hand-written one (README: 「テスト会社で動かした実行から写す」).

/** The demo script's `world:` (the assumed ops play from it), so a screen written for them opens in the preview too. */
export function demoWorldFor(dir: string, loaded: Loaded, script: string | null = demoScriptFor(dir, existsSync)): AssumedSeed | null {
  if (!script) return null
  const parsed = parseYamlLite(readFileSync(script, 'utf8'))
  const rel = parsed.ok && typeof parsed.value === 'object' && parsed.value !== null ? (parsed.value as Record<string, unknown>).world : undefined
  if (rel === undefined) return null
  const out: string[] = []
  const world = worldOf(script, rel, loaded, out, [])
  if (out.length > 0) throw new Error(['デモの台本の world が読めません:', ...out].join('\n'))
  return world
}

/** The runs of the demo script beside `dir` (none when there is no script or it has no `runs:`); throws on a broken one. */
export function demoRunsFor(dir: string, loaded: Loaded, script: string | null = demoScriptFor(dir, existsSync)): RunScript[] {
  if (!script) return []
  const parsed = parseYamlLite(readFileSync(script, 'utf8'))
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null || Array.isArray(parsed.value)) return []
  const read = readRunScripts(parsed.value as Record<string, unknown>, script, loaded, [], demoWorldFor(dir, loaded, script))
  if (read.problems.length > 0) throw new Error(['デモの台本の runs が読めません:', ...read.problems].join('\n'))
  return read.runs
}
