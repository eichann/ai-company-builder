import type { UIMessage } from 'ai'
import { isBrowserTool } from '../../../shared/browser-not-ready'
import { BROWSER_PC_CARD } from '../../../shared/browser-pc-card'
import { STEER_PART_TYPE } from '../../../shared/steer'
import { isTerminalState, toolRowOf } from './toolRows'

/**
 * The one 「ブラウザ操作を使う準備」 card of a conversation that may still be pressed (its id), read from the conversation
 * itself, so a consultation opened again asks for the same work never twice: the last card of the reply at the end, as
 * long as nothing was said after its call stopped and no browser call ran since. Counted from the stopped call's row and
 * not from the card's place: a reopened conversation draws its cards after the words. Not sure → not pressable (the
 * person can always write).
 */
export function openBrowserPcCardOf(messages: readonly UIMessage[]): string | undefined {
  const last = messages[messages.length - 1]
  if (!last?.parts.some(p => p.type === BROWSER_PC_CARD.partType)) return undefined
  let id: string | undefined
  let stopped: boolean | undefined
  for (const part of last.parts) {
    if (part.type === BROWSER_PC_CARD.partType) { id = BROWSER_PC_CARD.read((part as { data?: unknown }).data)?.id ?? id; continue }
    if (part.type === STEER_PART_TYPE) { stopped = false; continue }
    const row = toolRowOf(part)
    if (!row || !isBrowserTool(row.toolName)) continue
    // The card comes a moment before its call's answer: that first call, not answered yet, is the one that stopped.
    stopped = isTerminalState(row.state) ? row.line.stopped === true : stopped ?? true
  }
  return stopped ? id : undefined
}
