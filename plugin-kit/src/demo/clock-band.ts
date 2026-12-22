/**
 * A demo step started by a time (`clock:` in the script, script.ts): what it says above its recorded output. Pure (the
 * player runs in the exported page): an example of the step that starts at that time, never "it is now 08:00" — the
 * demo's own clock does not move and nothing is scheduled.
 */
export interface DemoClock { at: string; step: string; label: string }

/** The band's text for a step, or null for a step that is not a `clock` one (the band is then hidden). */
export function clockBandText(step: { clock?: DemoClock }): string | null {
  return step.clock ? `${step.clock.at} に動く手順「${step.clock.label}」の、AI の実行の例です` : null
}
