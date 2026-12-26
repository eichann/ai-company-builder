/**
 * What of a demo script today's app does not do yet (not-yet.ts), said to the FDE: by `check` from the script alone, and
 * by `export-demo` from the trial, which knows the step of each.
 */
import { existsSync } from 'node:fs'
import type { Finding } from '../checker'
import { loadPlugin } from '../load'
import { slotsOf } from '../slots'
import { demoScriptFor } from './export'
import { NOT_YET_MARK, notYetInScript, type NotYetAt } from './not-yet'
import { readDemoScript, type DemoStep } from './script'

const HOW = `お客さんには、できると約束しないでください。デモの案内には、その手順だけに「${NOT_YET_MARK}」と出ます`
const nameOf = (steps: readonly DemoStep[], i: number) => `手順 ${i + 1}「${steps[i]?.title ?? ''}」`

/** `check`: one line per stretch of a run. None without a demo script, or with one that cannot be read (export-demo says why). */
export function demoNotYetFindings(dir: string, data: string | null, script = demoScriptFor(dir, existsSync)): Finding[] {
  if (!data || !script) return []
  let read: ReturnType<typeof readDemoScript>
  try { const loaded = loadPlugin(dir, data); read = readDemoScript(script, loaded, slotsOf(loaded)) } catch { return [] }
  if (!read.ok) return []
  const { runs, steps } = read.script
  return [
    ...byPlace(notYetInScript(runs, steps), steps).map(([where, what]): Finding => ({
      rule: 'demo-not-yet', severity: 'info', where: `デモの台本: ${where}`, message: `${[...what].join('・')}は、今のアプリではまだ動きません。${HOW}`,
    })),
    ...steps.flatMap((s, i): Finding[] => (s.already ? [{ rule: 'demo-not-yet', severity: 'info', where: `デモの台本: ${nameOf(steps, i)}`, message: `「${NOT_YET_MARK}」の印を外しています。理由: ${s.already}` }] : [])),
  ]
}

/** One line a step, in the script's order; then one a run for what no step names. */
function byPlace(found: readonly NotYetAt[], steps: readonly DemoStep[]): Array<[string, Set<string>]> {
  const at = new Map<string, Set<string>>()
  const add = (where: string, what: readonly string[]) => at.set(where, new Set([...at.get(where) ?? [], ...what]))
  steps.forEach((_, i) => { for (const n of found) if (n.steps.includes(i + 1)) add(nameOf(steps, i), n.what) })
  for (const n of found) if (n.steps.length === 0) add(`runs の ${n.run}（どの手順かは、export-demo が台本を通した時に言います）`, n.what)
  return [...at]
}

/** `export-demo`: the steps the trial marked. */
export function notYetLines(bySteps: readonly string[][], opts: { dir: string; data: string; script: string }): string[] {
  if (!bySteps.some(w => w.length > 0)) return []
  const loaded = loadPlugin(opts.dir, opts.data)
  const read = readDemoScript(opts.script, loaded, slotsOf(loaded))
  const steps = read.ok ? read.script.steps : []
  return [
    '今のアプリではまだ動かない所が、デモに入っています。' + HOW,
    ...bySteps.flatMap((what, i) => (what.length === 0 ? [] : [`- ${nameOf(steps, i)}: ${what.join('・')}${steps[i]?.already ? `（印は外しています。理由: ${steps[i].already}）` : ''}`])),
  ]
}
