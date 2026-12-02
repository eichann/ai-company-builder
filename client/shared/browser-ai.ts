/**
 * The build switch of the AI's browser operation (agent-browser.md "The operator and the preview", design memo §33.3).
 * Every 6b entry asks its switch on its first line (`features/browser/ai-switch.ts`) and, while it is off, returns at
 * once: no page read, no CLI check or start, no server call, no send. The clean-up paths (cancel, report, confirm, the
 * waiting list, the card) never ask it.
 *
 * The build constant stays `false`: no build turns it on for everyone. It is the switch of an entry handed none
 * (`buildAiSwitch`). main hands every entry this PC's registration instead (`createRegisteredPcSwitch`, agent-browser.md
 * "This PC's registration"): on only where an owner / admin enabled this PC for the signed-in member. Since D5 nothing
 * else turns it on (the per-PC opt-in file of the transition is gone and never read).
 *
 * `client/tests/browser-preview.test.ts` fails while this is anything but `false`.
 */
export const BROWSER_AI_BUILD_SWITCH = false as boolean
