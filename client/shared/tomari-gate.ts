/**
 * Who sees とまり in stage 1 (とまり design §8-2: 「とまりを画面に出すときも、まずオーナー本人だけにします（「気づきを出す」が
 * オンの人のうち、オーナー本人。段2で全員に）」). Pure; main asks it through `electron/features/tomari/gate.ts`, every とまり
 * part asks main (`tomari:shown`, and `tomari:open` refuses otherwise).
 *
 * Invariant: only a member whose role in the company is `owner` and whose 「気づき」 switch is on; an admin, a member, an
 * unknown role or the switch off — nothing of とまり.
 */
export type TomariGateRole = 'owner' | 'admin' | 'member'

export function tomariShownTo(facts: { role: TomariGateRole | null; insightsOn: boolean }): boolean {
  return facts.role === 'owner' && facts.insightsOn === true
}
