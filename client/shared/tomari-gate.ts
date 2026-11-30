/**
 * Who sees とまり (owner decision 2026-11-30, stage 2: every member of the company — owner, admin and member — with their
 * own 「とまりを使う」 on; 「気づきを出す」 controls only 気づき's cards). Pure; main asks it through
 * `electron/features/tomari/gate.ts`, every とまり part asks main (`tomari:shown`, and `tomari:open` refuses otherwise).
 *
 * Invariant: only a member whose role in the company the server answered now (any role: it says they belong to the
 * company and are signed in) and whose 「とまりを使う」 is on; an unknown role (offline, not signed in, not in the
 * company) or the switch off — nothing of とまり.
 */
export type TomariGateRole = 'owner' | 'admin' | 'member'

export function tomariShownTo(facts: { role: TomariGateRole | null; tomariOn: boolean }): boolean {
  return facts.role !== null && facts.tomariOn === true
}
