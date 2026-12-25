import { createContext } from 'react'
import type { BrowserActionResult } from '../../../shared/browser-operation'

/**
 * The conversation's answers to its pending 「確認をお願いします」 request
 * (ChatConversation.tsx). `pendingId` is the request still waiting; older
 * cards show as answered.
 */
export interface ReviewActions {
  pendingId?: string
  /** Sends 「この内容で進めて」 (REVIEW_CONFIRM_MESSAGE). */
  confirm: () => void
  /** Puts the cursor in the composer to write what to change. */
  requestChanges: () => void
  /**
   * Sends `text` as the member's own message, through the composer's ordinary send (exactly as if they typed it): a card's
   * answer buttons (「ブラウザ操作」's stopped card, agent-browser.md "The stopped card asks one thing"). Absent outside a
   * conversation: such a card then shows no answer button.
   */
  say?: (text: string) => void
  /** The one 「ブラウザ操作を使う準備」 card still to press here (browserPcOpen.ts); the others say the work went on. */
  openBrowserPcCard?: string
  /**
   * While a turn runs here: what the member can press on a row whose AI works in a site. `stop` is the conversation's own
   * stop, nothing else; `openSite` brings that site's window to the front.
   */
  live?: { stop: () => void; openSite: (host: string) => Promise<BrowserActionResult> }
}

export const ReviewActionsContext = createContext<ReviewActions>({ confirm: () => {}, requestChanges: () => {} })
