// The AI's browser operation's switch as main hands it to each 6b entry (agent-browser.md "The operator and the
// preview", "This PC's registration"): asked on the first line of the preview, the operator's start and the runner, and
// — folded into the context by wire.ts — at every step of a run up to the last check before the request leaves; off =
// return at once. The composition passes `createRegisteredPcSwitch` (this PC's enabled registration); an entry handed
// no switch uses `buildAiSwitch` (the build constant, off); tests pass their own.
import { BROWSER_AI_BUILD_SWITCH } from '../../../shared/browser-ai'

export type BrowserAiSwitch = () => boolean

export const buildAiSwitch: BrowserAiSwitch = () => BROWSER_AI_BUILD_SWITCH

/**
 * The switch main composes (agent-browser.md "This PC's registration"; design memo v2 §8-2; since D5 the only way on):
 * on only while the server last said this PC is `enabled` for the signed-in member on this server (device.ts
 * `enabledHere`, synchronous), read on every ask, so a stop or another sign-in turns it off at once — also in the middle
 * of a run. Nothing on this PC turns it on by itself (the hand-placed opt-in file of the transition is gone and never
 * read). A throw is off. The server still decides every gated step (its PC check, the grant, the setting): this only says
 * where the app offers the tools and runs at all.
 */
export function createRegisteredPcSwitch(deps: { registered: () => boolean }): BrowserAiSwitch {
  return () => {
    try { return deps.registered() === true } catch { return false }
  }
}
