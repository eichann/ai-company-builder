/**
 * One application as one operation (shared/core/browser-request.ts; server/src/services/browser-requests.ts): what the
 * server answers about it. Digests and states only — never a value of the application.
 */
import type { BrowserRequestPageState, BrowserRequestState } from '../core/browser-request'

export interface BrowserRequestView {
  id: string
  /** The contents' version: a press counts only for the version it was made for. */
  version: number
  state: BrowserRequestState
  /** Each page's state, in order. */
  pages: BrowserRequestPageState[]
  /** The final page's draft read back (`same` only lets the final page go). */
  readBack: 'none' | 'same' | 'differ'
  /** When the person pressed (an approved application or later). */
  pressedAt?: string
}

/** The card's one-time value for one press of 1 to 5 applications, or of a list (answered only by the registration). */
export interface BrowserRequestPressRegistered {
  pressToken: string
  expiresAt: string
}

export interface BrowserRequestPress {
  requests: BrowserRequestView[]
}
