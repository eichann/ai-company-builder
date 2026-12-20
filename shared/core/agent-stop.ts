// これを外すと起きる事故：社員1人・操作の種類だけを止めても、その人の AI が鍵の代理人・Google 中継・相談の記録の道具・プラグインの操作から動き続ける（#1301）
/**
 * The emergency stop's one judgement on the server (「AI の緊急停止」, F3 of the AI governance list, 12/18):
 * does the stop in force for a member — merged from the company's stops and their own (`agentStops.policyFor`),
 * the whole AI (`all`) or one kind of tool (`tools`) — stop this path the AI reaches the server by?
 *
 * Every path asks `aiStopCovers(policy, '<path>')` and nothing else decides it, so one member's stop and one
 * kind's stop take effect on every path at once. `server/tests/unit/ai-stop-paths.test.ts` finds the AI's ways
 * in and fails when one does not ask. A path is added to `AI_STOP_PATHS` with the kinds that stop it.
 *
 * Which kinds stop a path: the whole AI stops every path. A kind stops the paths that reach what it names — a
 * service outside ACB is reached by `web` (Web へのアクセス) and `mcp-external` (外部の MCP); an unattended run's
 * deliverable files, and every file or document the AI creates or changes in a connected service (a Drive put, a relayed
 * write into a Sheet or Doc), by `write` (書き込み; owner, 12/19: stopping a member's writes left their Drive writes going). `command` names the member's PC, which no server path sees. The record tools of a
 * consultation are ACB's own, so they stop only with the whole AI (as the app's `stoppedKind`).
 *
 * What it does not undo: a call already sent before the stop was pressed (a write that reached Google, a connected service or
 * an AI provider stays done). Pure: no import.
 */

/** The stop part of a member's policy, as `GET /me/agent-policy` carries it (shared/types/agent-stop.ts). */
export interface AiStopPolicyLike {
  all: boolean
  tools: readonly string[]
}

const OUTSIDE = ['mcp-external', 'web'] as const

/** Each server path the AI reaches, with the tool kinds that stop it (besides the whole AI). */
export const AI_STOP_PATHS = {
  /** The key broker's relay for a keyed service (an AI provider, a CRM, a company's own API). */
  'key-broker': OUTSIDE,
  /** Google with the member's own permission (the key broker's person relay): a read. */
  'google-relay': OUTSIDE,
  /** The same relay's write into a Sheet or a Doc (anything but a read): a file changed outside, so `write` stops it too. */
  'google-relay-write': [...OUTSIDE, 'write'],
  /** The AI's Drive put (a new file or a new revision; its record token, a consultation's or a run's): outside and a write. */
  'drive-put': [...OUTSIDE, 'write'],
  /** The AI's other Drive calls: reading a file, and looking up what became of a put. */
  'drive-read': OUTSIDE,
  /** A consultation's record token (the AI's record tools). */
  'consultation-token': [],
  /** A running run's record token and its writes (`aiRuns.runStopped`, `writeFence`): ACB's own tools, as a consultation's. */
  'run-token': [],
  /** A connector plugin's operation done by the AI (an outside system's write). */
  'plugin-operation': OUTSIDE,
  /** A connector's declared read done by the AI. */
  'connector-read': OUTSIDE,
  /** 「AI の番」 and a plugin step with nobody present: the claim (and a job's 「もう一度」). */
  'unattended-run': ['mcp-external', 'web', 'write'],
  /** 「ブラウザ操作」 in the AI's mode (the app's window and the server's plans). */
  'browser': OUTSIDE,
  /**
   * A member's own cloud runner (クラウド実行 Level 1): the dispatch that hands it an occurrence, and every call of its own
   * route (claim, renew, finish, the minutes it reads). Stopped by whatever stops an unattended run — the runner is one.
   */
  'cloud-run': ['mcp-external', 'web', 'write'],
  /**
   * A member's PC hands its running job run over to their cloud runner (クラウド実行 Level 2): it starts an unattended cloud run,
   * so whatever stops one stops this — the PC's run then goes on (nothing was handed over).
   */
  'cloud-handover': ['mcp-external', 'web', 'write'],
  /** A job run's confirmed step (one meeting's note) written by the PC's run: part of an unattended run, stopped as one. */
  'job-step': ['mcp-external', 'web', 'write'],
} as const satisfies Record<string, readonly string[]>

export type AiStopPath = keyof typeof AI_STOP_PATHS

/** Does this stop policy stop this path? None received (undefined) stops nothing. */
export function aiStopCovers(stop: AiStopPolicyLike | undefined, path: AiStopPath): boolean {
  if (!stop) return false
  if (stop.all) return true
  const kinds: readonly string[] = AI_STOP_PATHS[path]
  return stop.tools.some(kind => kinds.includes(kind))
}

/**
 * What a member's AI (and a script it ran) is told when a path refuses it: one plain sentence, the same for the
 * company's stop and their own, never the reason or who stopped it (owner decisions 2026-10-31, 12/18).
 * Administrators see the stop in the admin console (「AI を止める」) and the refused calls in the log.
 */
export const AI_STOPPED_WORDS = '管理者が AI の動きを止めています。再開されるまで使えません。'
