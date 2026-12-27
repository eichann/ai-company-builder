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

/** How long a turn waits for that answer at most, and how often one company is asked at most. */
export const FRESH_BEFORE_TURN_BUDGET_MS = 2_000
export const FRESH_BEFORE_TURN_GAP_MS = 10_000

/**
 * Before a consultation turn decides its tools (the 12/23 run-through, gap 22): this PC has a key here but the switch is
 * off — a registration the server may have made usable meanwhile — so the server is asked now, within a short budget,
 * before the turn hands the AI its tools. An administrator's ［使えるようにする］ then reaches the very next turn, without
 * restarting the app (the periodic refresh is not awaited, so the first turn after it would still go without the tools).
 * Nothing is asked when the switch is on already or there is no key (no registration to look at); one company at most
 * every `FRESH_BEFORE_TURN_GAP_MS`. Never throws: a slow or failed answer leaves the switch as it was (the server still
 * decides every gated step).
 */
export function createFreshBeforeTurn(deps: {
  /** This PC is usable in the turn's company, as last heard: usable in another one is no answer for this one. */
  on: (companyId: string) => boolean
  hasKey: () => boolean
  ask: (companyId: string) => Promise<unknown>
  budgetMs?: number
  gapMs?: number
  now?: () => number
}): (companyId: string) => Promise<void> {
  const now = deps.now ?? Date.now
  const askedAt = new Map<string, number>()
  return async companyId => {
    if (deps.on(companyId) || !deps.hasKey()) return
    const last = askedAt.get(companyId)
    if (last !== undefined && now() - last < (deps.gapMs ?? FRESH_BEFORE_TURN_GAP_MS)) return
    askedAt.set(companyId, now())
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      deps.ask(companyId).catch(() => undefined),
      new Promise<void>(resolve => { timer = setTimeout(resolve, deps.budgetMs ?? FRESH_BEFORE_TURN_BUDGET_MS) }),
    ]).finally(() => clearTimeout(timer))
  }
}
