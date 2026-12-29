/** 「ブラウザ操作」's kept read sends (server/src/services/browser-read-sends.ts; the rule: shared/core/browser-read-send.ts). */
import type { BrowserReadSendRule } from '../core/browser-read-send'

/** What the member's app follows (`/me/agent-policy` `browserReadSends`): their own, for a site they may use now. */
export interface BrowserReadSendGrant {
  site: string
  rule: BrowserReadSendRule
}

/** One kept send as a list shows it: where it goes and the names it carries, never a value. */
export interface BrowserReadSendItem {
  id: string
  site: string
  host: string
  path: string
  names: string[]
  createdAt: string
  /** Whose: told to an owner / admin only. */
  userId?: string
  userName?: string | null
}

export interface BrowserReadSendsView {
  items: BrowserReadSendItem[]
}
