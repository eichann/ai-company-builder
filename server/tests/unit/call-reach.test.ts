/**
 * `via` read as 「どこから」 and 「上限」 (shared/core/record-types.ts `VIA_READING`, design 組み直し 12/20 §3-4, step 3):
 * for every `via` a type or a plugin's use can write and every caller there is today, the reading lets exactly the
 * calls the old rule let (`via` includes the caller's word: plugin when the door marked the call, run for an AI bound
 * to a run, else screen). The one call it answers differently is one no caller makes today — an AI through a plugin's
 * screen — and it is refused: a place opens to the AI only where the YAML already lets the AI in.
 */
import { describe, expect, it } from 'vitest'
import { ACTION_VIA, callOf, reaches, type ActionVia } from '../../shared/core/record-types'

/** Every `via` that parses (non-empty, no repeats), and the default (absent). */
const subsets = (xs: readonly ActionVia[]): ActionVia[][] => xs.reduce<ActionVia[][]>((acc, x) => acc.concat(acc.map(s => [...s, x])), [[]]).filter(s => s.length > 0)
const VIAS: Array<{ via?: ActionVia[] }> = [{}, ...subsets(ACTION_VIA).map(via => ({ via }))]

/** The callers there are today (record-engine ActorInput): who and how each comes. */
const CALLERS = {
  'a person on the core screens': { kind: 'human' as const },
  'a person through a plugin screen': { kind: 'human' as const, via: { plugin: 'p', version: '1.0.0' } },
  'the member\'s consultation AI': { kind: 'ai' as const, runId: null },
  'an AI bound to a run': { kind: 'ai' as const, runId: 'run-1' },
}
/** The default as it was (no `via` written): the core's screens and runs. */
const OLD_DEFAULT: readonly ActionVia[] = ['screen', 'run']
/** The old rule, as the engine had it before the reading (record-engine/types.ts `callVia`). */
const oldWord = (a: { kind: 'human' | 'ai'; runId?: string | null; via?: unknown }): ActionVia =>
  a.via ? 'plugin' : a.kind === 'ai' && a.runId ? 'run' : 'screen'

describe('via を「どこから」と「上限」に読み分けても、今の YAML の意味は変わらない', () => {
  it('書ける via のどれでも、今ある呼び手のどれでも、通すか断るかは前と同じ', () => {
    const differ: string[] = []
    for (const a of VIAS) for (const [who, actor] of Object.entries(CALLERS)) {
      if (reaches(a, callOf(actor)) !== (a.via ?? OLD_DEFAULT).includes(oldWord(actor))) differ.push(`${JSON.stringify(a.via ?? 'default')} × ${who}`)
    }
    expect(differ).toEqual([])
  })

  it('今は無い「プラグインの画面から来た AI」は、via に plugin があっても断る（画面は人だけが上限）', () => {
    const aiOnScreen = { kind: 'ai' as const, via: { plugin: 'p', version: '1.0.0' } }
    expect(callOf(aiOnScreen)).toEqual({ from: 'plugin', by: 'ai' })
    expect(reaches({ via: ['screen', 'plugin', 'run'] }, callOf(aiOnScreen))).toBe(false)
    // The person on that screen still may.
    expect(reaches({ via: ['plugin'] }, callOf(CALLERS['a person through a plugin screen']))).toBe(true)
  })
})
