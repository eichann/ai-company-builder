/**
 * Wire shapes of the browser-operation setting (「ブラウザ操作」) and of its part
 * of the policy the desktop app fetches (`GET /api/companies/:id/me/agent-policy`).
 * The rules (validation, defaults, the request rule) are in
 * shared/core/browser-operation.ts; the server and admin pieces are listed in
 * .claude/rules/agent-browser.md.
 */
import type { BrowserOperationMode, BrowserOperationSettings } from '../core/browser-operation'
import type { BrowserSignIns } from '../core/browser-sign-ins'
import type { BrowserSiteParts } from '../core/browser-site-parts'

/** A member whose mode differs from the company's (try it with one person first). */
export interface AgentBrowserOverride {
  userId: string
  name: string | null
  email: string | null
  mode: BrowserOperationMode
  updatedAt: string
}

/** One change: the company setting (before → after) or one member's override (null = none). */
export interface AgentBrowserChange {
  id: string
  changedAt: string
  changedBy: string
  name: string | null
  email: string | null
  change:
    /** `run`: the 「まとめて整える」 run that made it (absent: a screen's change). */
    | { target: 'company'; before: BrowserOperationSettings; after: BrowserOperationSettings; run?: string }
    | { target: 'member'; userId: string; memberName: string | null; before: BrowserOperationMode | null; after: BrowserOperationMode | null }
    /** A registered domain's 「詳しい設定」 (parts hosts, login helpers); null = none set (what the app carries). */
    | { target: 'site-parts'; host: string; before: BrowserSiteParts | null; after: BrowserSiteParts | null }
    /** A registered domain's sign-in providers (「ログインの時に移る先」); null = none. */
    | { target: 'sign-ins'; host: string; before: BrowserSignIns | null; after: BrowserSignIns | null }
}

/** GET|PUT …/agent-browser (owner/admin). */
export interface AgentBrowserView {
  settings: BrowserOperationSettings
  overrides: AgentBrowserOverride[]
  updatedAt: string | null
  updatedBy: string | null
  /** Newest first, at most 20. */
  history: AgentBrowserChange[]
  /**
   * Each registered domain's 「詳しい設定」 that is set and valid now (redesign step ②, agent-browser.md "A
   * domain's parts and login helpers"); a domain absent here uses what the app carries, if anything. Absent
   * from an older server (read as none).
   */
  siteParts?: BrowserSiteParts[]
  /**
   * Each registered domain's sign-in providers (「ログインの時に移る先」, shared/core/browser-sign-ins.ts) that are set
   * and valid now; a domain absent here has none. Absent from an older server (read as none).
   */
  signIns?: BrowserSignIns[]
}

/** PUT …/agent-browser/sign-ins (owner/admin): one registered domain's sign-in providers, whole (none = remove them). */
export type AgentBrowserSignInsInput = BrowserSignIns

/**
 * PUT …/agent-browser/site-parts (owner/admin): one registered domain's 「詳しい設定」, whole — saved with nothing
 * in it, the domain uses nothing (not what the app carries) —, or `{ host, useAppDefault: true }` to remove it (the
 * domain then uses what the app carries, if anything).
 */
export type AgentBrowserSitePartsInput = BrowserSiteParts | { host: string; useAppDefault: true }

/** The browser part of the caller's policy: the company setting with their override applied. */
export interface AgentBrowserPolicy extends BrowserOperationSettings {
  /** Where `mode` came from. */
  source: 'company' | 'member'
}
