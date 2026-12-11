// What a まとまり chooser shows for what was typed (pure): the list read when it opened, narrowed by
// name, plus what the server found by that name (a business plugin's many 案件 are only found, `byName`).
import type { BundleChoice, BundleChoicesResult } from '../../../shared/tasks'

const fold = (s: string) => s.normalize('NFKC').toLowerCase()

export function shownBundles(listed: readonly BundleChoice[], typed: string, found: readonly BundleChoice[]): BundleChoice[] {
  const q = fold(typed.trim())
  if (!q) return [...listed]
  const near = listed.filter(b => fold(b.title).includes(q))
  return [...near, ...found.filter(f => !near.some(b => b.id === f.id))]
}

/** 「案件は、名前で探すと出ます」 while nothing is typed and some kind is not listed whole; else null. */
export function foundByNameHint(choices: BundleChoicesResult | null, typed: string): string | null {
  if (!choices?.success || !choices.byName?.length || typed.trim()) return null
  return `${choices.byName.join('・')}は、名前で探すと出ます`
}
