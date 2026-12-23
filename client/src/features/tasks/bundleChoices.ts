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

/**
 * The same, in the order shown: before anything is typed, the ones the server finds likely for this meeting come first under
 * their own heading (each once); a name typed searches them too. No likely ones: one list without a heading.
 */
export function bundleSections(listed: readonly BundleChoice[], likely: readonly BundleChoice[], typed: string, found: readonly BundleChoice[], word: string): Array<{ heading: string | null; bundles: BundleChoice[] }> {
  const rest = listed.filter(b => !likely.some(l => l.id === b.id))
  if (typed.trim() || likely.length === 0) return [{ heading: null, bundles: shownBundles([...likely, ...rest], typed, found) }]
  return [{ heading: 'この会議に近いもの', bundles: [...likely] }, ...(rest.length > 0 ? [{ heading: `ほかの${word}`, bundles: rest }] : [])]
}

/** 「案件は、名前で探すと出ます」 while nothing is typed and some kind is not listed whole; else null. */
export function foundByNameHint(choices: BundleChoicesResult | null, typed: string, likelyShown = false): string | null {
  if (!choices?.success || !choices.byName?.length || typed.trim()) return null
  return `${likelyShown ? 'ほかの' : ''}${choices.byName.join('・')}は、名前で探すと出ます`
}
