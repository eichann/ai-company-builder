/**
 * `ui.confirm`'s and `runs.open`'s last step, in the screen's frame (shared/core/run-events.ts `RUN_OPS['ui.confirm']`): main holds the run
 * and answers which of the person's mail drafts its open confirm is (features/plugin-steps/runs.ts `confirmSheet`); the
 * frame opens ACB's own card for it (the inbox's 「確かめて送る」, read with the person's session, where only their press
 * sends or discards) and hands the screen the contract's answer only, `{ opened }`. `runs.open` the same way: main names
 * the run's own consultation, the frame opens it in the chat, and the screen hears only `{ opened }` (never which one).
 * Every other call passes as it is.
 */
import type { PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import { runCommand } from '../../shared/commands/commands'
import { validSessionId } from '../../../shared/chat-windows'

export type ConfirmSheet = { kind: 'mail'; id: string } | { kind: 'consultation'; id: string }
const SHEET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

function sheetOf(op: string, data: unknown): ConfirmSheet | null {
  if (!data || typeof data !== 'object') return null
  if (op === 'runs.open') {
    const d = data as { opened?: unknown; consultation?: { id?: unknown } | null }
    return d.opened === true && validSessionId(d.consultation?.id) ? { kind: 'consultation', id: d.consultation.id } : null
  }
  const d = data as { opened?: unknown; sheet?: { kind?: unknown; id?: unknown } | null }
  if (d.opened !== true || !d.sheet || d.sheet.kind !== 'mail' || typeof d.sheet.id !== 'string' || !SHEET_ID_RE.test(d.sheet.id)) return null
  return { kind: 'mail', id: d.sheet.id }
}

/**
 * The screen's answer for `op`; for `ui.confirm` the sheet main named is opened first (`open`: false when it was not, as
 * when the frame went away meanwhile), and only `{ opened }` is told, built anew.
 */
export function confirmSheetAnswer(op: string, answer: PluginBridgeAnswer, open: (sheet: ConfirmSheet) => boolean): PluginBridgeAnswer {
  if ((op !== 'ui.confirm' && op !== 'runs.open') || !answer.ok) return answer
  const sheet = sheetOf(op, answer.data)
  return { ok: true, data: { opened: sheet !== null && open(sheet) } }
}

/**
 * ACB's own card for the draft, as the inbox's 「確かめて送る…」 opens it (`card.open`); or the run's consultation in the
 * main chat pane (`chat.openConsultation`, as a record's 「つながっているもの」 opens it). Asked to open (the command runs
 * on its own).
 */
export function openConfirmSheet(sheet: ConfirmSheet): true {
  if (sheet.kind === 'consultation') void runCommand('chat.openConsultation', { sessionId: sheet.id, pane: 'chat' }).catch(() => {})
  else void runCommand('card.open', { kind: sheet.kind, id: sheet.id }).catch(() => {})
  return true
}
