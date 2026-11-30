/**
 * とまり's settings on this PC, per person (とまり design §4-4, §2-1, piece T14): 「とまりを使う」 (on by default; off hides
 * everything of とまり — main's gate reads it, owner decision 2026-11-30), 「とまりが覚え直すまでの長さ」 (a step of
 * context-compaction.ts) and the key that calls とまり (T11 listens for it). Pure: main keeps them
 * (`electron/features/tomari/settings.ts`, config.json per account), the settings screen shows them.
 *
 * Invariants:
 * - Only a step's name is stored, never tokens (the steps' numbers may change with the trial, §8-3).
 * - Anything stored that does not read as a step or a key reads as the default; a change that is not one is refused.
 * - 「とまりを使う」 is off only when exactly `false` was stored: anything else (nothing stored, an older app's file) is on.
 * - The line beside the setting comes from the agent's own answer (T3's report) for the agent in use now, never from
 *   what was asked: 「効いています」 only when that agent said so.
 */
import { agentDescriptor, type AgentId } from './agents/registry'
import { isContextCompactionLength, type CompactionSettingReport, type ContextCompactionLength } from './agents/context-compaction'

/** The step before the member chooses one (provisional: the trial decides, design §8-3). */
export const DEFAULT_TOMARI_COMPACTION: ContextCompactionLength = 'normal'

/** A key by its physical place (`KeyboardEvent.code`), with ⌘ or Ctrl always (a bare key would steal typing). */
export interface TomariCallKey { code: string; meta: boolean; ctrl: boolean; alt: boolean; shift: boolean }

const CALL_KEY_CODE = /^(Key[A-Z]|Digit[0-9]|Space)$/

// ⌘Q quits, ⌘W closes the window, ⌘H hides the app, ⌘M minimizes it, ⌘Space / Ctrl+Space switch the input language.
const OS_KEYS: ReadonlyArray<{ mod: 'meta' | 'ctrl'; code: string }> = [
  { mod: 'meta', code: 'KeyQ' }, { mod: 'meta', code: 'KeyW' }, { mod: 'meta', code: 'KeyH' }, { mod: 'meta', code: 'KeyM' },
  { mod: 'meta', code: 'Space' }, { mod: 'ctrl', code: 'Space' },
]

/**
 * Why a key cannot call とまり: `shape` (no ⌘ / Ctrl, or not a letter, digit or Space: it would steal typing) or `os`
 * (the computer takes it). Checked where a key is stored too, so no caller of the IPC stores one.
 */
export function callKeyProblem(key: TomariCallKey): 'shape' | 'os' | null {
  if (!CALL_KEY_CODE.test(key.code) || (!key.meta && !key.ctrl)) return 'shape'
  const other = (mod: 'meta' | 'ctrl') => (mod === 'meta' ? key.ctrl : key.meta)
  if (OS_KEYS.some(k => k.code === key.code && key[k.mod] && !other(k.mod) && !key.alt && !key.shift)) return 'os'
  return null
}

export function isTomariCallKey(value: unknown): value is TomariCallKey {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v.code === 'string' && ['meta', 'ctrl', 'alt', 'shift'].every(k => typeof v[k] === 'boolean')
    && callKeyProblem(v as unknown as TomariCallKey) === null
}

/** The design's example key: ⌘⇧Space on a Mac, Ctrl+Shift+Space elsewhere. */
export function defaultTomariCallKey(mac: boolean): TomariCallKey {
  return { code: 'Space', meta: mac, ctrl: !mac, alt: false, shift: true }
}

export function sameCallKey(a: TomariCallKey, b: TomariCallKey): boolean {
  return a.code === b.code && a.meta === b.meta && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift
}

/** The key as the member reads it: ⇧⌘Space on a Mac, Ctrl + Shift + Space elsewhere (the settings and the call strip). */
export function formatCallKey(key: TomariCallKey, mac: boolean): string {
  const name = key.code === 'Space' ? 'Space' : key.code.replace(/^(Key|Digit)/, '')
  if (mac) return `${key.ctrl ? '⌃' : ''}${key.alt ? '⌥' : ''}${key.shift ? '⇧' : ''}${key.meta ? '⌘' : ''}${name}`
  return [...(key.ctrl ? ['Ctrl'] : []), ...(key.alt ? ['Alt'] : []), ...(key.shift ? ['Shift'] : []), ...(key.meta ? ['Win'] : []), name].join(' + ')
}

export interface TomariSettings {
  /** 「とまりを使う」: off hides the pinned row, the inbox's box, the key strip, ⌘K's rows, 「頼んだこと」 and notifications. */
  enabled: boolean
  compaction: ContextCompactionLength
  /** null = the default key (`defaultTomariCallKey` of the platform). */
  callKey: TomariCallKey | null
}

/** What is stored for one person, read leniently field by field (anything unknown = the default). */
export function readTomariSettings(raw: unknown): TomariSettings {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    enabled: v.enabled !== false,
    compaction: isContextCompactionLength(v.compaction) ? v.compaction : DEFAULT_TOMARI_COMPACTION,
    callKey: isTomariCallKey(v.callKey) ? { code: v.callKey.code, meta: v.callKey.meta, ctrl: v.callKey.ctrl, alt: v.callKey.alt, shift: v.callKey.shift } : null,
  }
}

/** A change from the screen: each field present must be valid, or nothing changes. */
export type TomariSettingsChange = { enabled?: boolean; compaction?: ContextCompactionLength; callKey?: TomariCallKey | null }

export function applyTomariSettingsChange(current: TomariSettings, change: unknown): TomariSettings | null {
  if (!change || typeof change !== 'object') return null
  const c = change as Record<string, unknown>
  const next = { ...current }
  let any = false
  if ('enabled' in c) {
    if (typeof c.enabled !== 'boolean') return null
    next.enabled = c.enabled
    any = true
  }
  if ('compaction' in c) {
    if (!isContextCompactionLength(c.compaction)) return null
    next.compaction = c.compaction
    any = true
  }
  if ('callKey' in c) {
    if (c.callKey !== null && !isTomariCallKey(c.callKey)) return null
    next.callKey = c.callKey === null ? null : readTomariSettings({ callKey: c.callKey }).callKey
    any = true
  }
  return any ? next : null
}

/** The agent's last answer about the setting (this app run), with the agent and step it was about. */
export interface TomariCompactionHeard {
  agentId: AgentId
  length: ContextCompactionLength
  report: CompactionSettingReport
}

/** What the settings screen reads: the settings, the agent in use now, and the last answer heard. */
export interface TomariSettingsView {
  settings: TomariSettings
  agentId: AgentId
  heard: TomariCompactionHeard | null
}

/** The line beside 「とまりが覚え直すまでの長さ」. */
export type TomariCompactionNote =
  | { kind: 'not-used'; title: string; text: string }
  | { kind: 'not-in-effect'; title: string; text: string }
  | { kind: 'cannot-confirm'; title: string; text: string }
  | { kind: 'in-effect'; text: string }
  | { kind: 'quiet'; text: string }

export const TOMARI_NOT_IN_EFFECT_TITLE = 'この AI では、いまこの設定が効いていません'
export const TOMARI_CANNOT_CONFIRM_TITLE = 'この設定が効いているかを、確かめられません'

/**
 * The line for the agent in use now. A heard answer counts only when it is about that agent; one about another step
 * still tells what holds this PC back (turned off, another value), but 「効いています」 only for the step chosen now.
 */
export function tomariCompactionNote(view: TomariSettingsView): TomariCompactionNote {
  const agent = agentDescriptor(view.agentId)
  const label = agent?.label ?? 'この AI'
  const bounds = agent?.capabilities.contextCompaction ? agent.contextCompaction : undefined
  if (!bounds) {
    return { kind: 'not-used', title: 'いまの AI では、この設定は使われません', text: `いまの AI（${label}）には、この長さを伝える方法がありません。とまりは、その AI の決まった長さで覚え直します。` }
  }
  const heard = view.heard && view.heard.agentId === view.agentId ? view.heard : null
  const report = heard?.report
  if (report?.state === 'not-in-effect') {
    return {
      kind: 'not-in-effect', title: TOMARI_NOT_IN_EFFECT_TITLE,
      text: report.cause === 'turned-off'
        ? `このパソコンの ${label} の設定で、自動のまとめ直しが切られています。とまりの会話が長くなると止まることがあります。`
        : `このパソコンの ${label} の設定で、別の長さが決められています。とまりは、その長さで覚え直します。`,
    }
  }
  if (!bounds.answersInEffect || (report?.state === 'unknown' && report.cause === 'agent-cannot-answer')) {
    return { kind: 'cannot-confirm', title: TOMARI_CANNOT_CONFIRM_TITLE, text: `${label} は、この設定が効いているかを答えません。選んだ長さは伝えています。` }
  }
  if (report?.state === 'unknown') {
    return { kind: 'cannot-confirm', title: TOMARI_CANNOT_CONFIRM_TITLE, text: `この前とまりと話したとき、${label} から答えがありませんでした。次に話すときに、もう一度確かめます。` }
  }
  if (report?.state === 'in-effect' && heard?.length === view.settings.compaction) {
    return { kind: 'in-effect', text: `この前とまりと話したとき、${label} はこの長さで動いていました。` }
  }
  return { kind: 'quiet', text: 'Claude と Codex のどちらでも、同じ段階として効きます。とまりと話すと、効いているかをここに出します。' }
}
