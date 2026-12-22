/**
 * API shape of 「ブラウザ操作」's 準備の1枚 (`GET /browser-readiness`, shared/core/browser-readiness.ts): ready, or the one next
 * thing to do. The same answer shape every 準備の1枚 uses (shared/core/readiness.ts).
 */
import type { BrowserReadinessCondition } from '../core/browser-readiness'
import type { Readiness } from '../core/readiness'

export type { BrowserReadinessCondition }

export type BrowserReadinessView = Readiness<BrowserReadinessCondition>
