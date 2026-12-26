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
    ...byPlace(notYetInScript(runs, steps), steps).map(({ where, what, already }): Finding => ({
      rule: 'demo-not-yet', severity: 'info', where: `デモの台本: ${where}`,
      message: [
        ...(what.size ? [`${[...what].join('・')}は、今のアプリではまだ動きません`] : []),
        already ? `「${NOT_YET_MARK}」の印は、外しています。理由: ${already}` : HOW,
      ].join('。'),
    })),
  ]
}

/** One line a step, in the script's order; then one a run for what no step names. A step whose mark is taken off is said with its reason, never left out. */
function byPlace(found: readonly NotYetAt[], steps: readonly DemoStep[]): Array<{ where: string; what: Set<string>; already?: string }> {
  const runs = [...new Set(found.filter(n => n.steps.length === 0).map(n => n.run))]
  return [
    ...steps.map((s, i) => ({ where: nameOf(steps, i), what: new Set(found.filter(n => n.steps.includes(i + 1)).flatMap(n => n.what)), ...(s.already ? { already: s.already } : {}) }))
      .filter(p => p.what.size > 0 || p.already),
    ...runs.map(run => ({ where: `runs の ${run}（どの手順かは、export-demo が台本を通した時に言います）`, what: new Set(found.filter(n => n.run === run && n.steps.length === 0).flatMap(n => n.what)) })),
  ]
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
