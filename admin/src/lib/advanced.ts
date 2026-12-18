/**
 * 「詳しい設定」 (管理画面の見直し 2-3, 3): seven headings, each saying whether the company still
 * has the starting values (「初期値のまま」) or changed something (「変えています」). The starting
 * values are the shared rules' own (shared/core); this file only compares.
 */
import { DEFAULT_AGENT_SANDBOX_SETTINGS } from '../../../shared/core/agent-sandbox'
import { DEFAULT_FEATURES, FEATURE_IDS, type CompanyFeatures } from '../../../shared/core/features'
import { recordDefaultsChanged, type RecordSwitchDefaultsSet } from '../../../shared/core/record-use'
import { DEFAULT_INTAKE_SETTINGS, type IntakeSettings } from '../../../shared/core/intake-settings'
import { MAIL_VISIBILITY_DEFAULT, type MailVisibility } from '../../../shared/core/mail-visibility'
import { DEFAULT_TASK_SETTINGS, type TaskSettings } from '../../../shared/core/task-settings'
import type { AgentBrowserView } from '../../../shared/types/agent-browser'
import type { AgentSandboxView } from '../../../shared/types/agent-sandbox'
import type { BrokerView } from '../../../shared/types/key-broker'
import type { SecondOpinionView } from '../../../shared/types/second-opinion'

export type AdvancedSection = 'features' | 'work' | 'calendar' | 'inbox' | 'mail' | 'ai-safety' | 'info'

export const ADVANCED_SECTIONS: Array<{ id: AdvancedSection; title: string; description: string; path: string }> = [
  { id: 'features', title: '使う機能', description: 'やることの一覧・会議と議事録・受信の振り分け・決めたこと・プロジェクトを、会社で使うかどうか', path: 'advanced/features' },
  { id: 'work', title: '仕事の進め方', description: '記録とやることの一覧を使う・受信を読む・AI が自動で進める・チームの進め方・会議から AI が作るやること・呼び名・返事の目安', path: 'advanced/work' },
  { id: 'calendar', title: '会社の暦', description: '夏休み・年末年始など、会社の休み（土日・祝日は自動）', path: 'advanced/calendar' },
  { id: 'inbox', title: '来た連絡の決まり', description: '宛先が何人もいるとき・CC だけのとき・メルマガ・共有の受付アドレスなど', path: 'advanced/inbox' },
  { id: 'mail', title: '送ったメールを見られる人', description: '送ったメールの件名・本文・宛先を、だれが見られるか（初めは「当事者だけ（チームには送ったことだけ）」）', path: 'advanced/mail' },
  { id: 'ai-safety', title: 'AI の安全', description: 'AI を止める・AI の操作の記録・AI の囲い・ブラウザ操作・API キー・もう一方の AI に聞く', path: 'advanced/ai-safety' },
  { id: 'info', title: '会社の情報', description: '会社名・この会社から退出・組み込みのルールと止められた同期・気になる動き・気づきの数', path: 'advanced/info' },
]

const sorted = <T,>(xs: readonly T[]) => [...xs].map(String).sort()
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * 仕事の進め方: every task setting but the holidays (those are 会社の暦), and the records switch
 * (「記録とやることの一覧を使う」). Its starting value is the one a new company gets — on
 * (services/companies.ts `tryCreate`) — so a company with it off (an older company that never
 * turned it on, or one that turned it off) shows 「変えています」. `recordsEnabled` null/undefined =
 * not known (loading, or not answered): judged by the task settings alone.
 */
export function workChanged(s: TaskSettings, recordsEnabled?: boolean | null): boolean {
  if (recordsEnabled === false) return true
  const { companyHolidays: _a, ...mine } = s
  const { companyHolidays: _b, ...defaults } = DEFAULT_TASK_SETTINGS
  void _a
  void _b
  return !same(
    { ...mine, taskListDepartmentIds: mine.taskListDepartmentIds ? sorted(mine.taskListDepartmentIds) : null },
    { ...defaults, taskListDepartmentIds: defaults.taskListDepartmentIds }
  )
}

/** 会社の暦: the company added days off of its own. */
export function calendarChanged(s: TaskSettings): boolean {
  return s.companyHolidays.length > 0
}

/** 送ったメールを見られる人: not the starting level (shared/core/mail-visibility.ts). */
export function mailChanged(level: MailVisibility): boolean {
  return level !== MAIL_VISIBILITY_DEFAULT
}

export function inboxChanged(s: IntakeSettings): boolean {
  return !same(
    { ...s, internalDomains: sorted(s.internalDomains), sharedAddresses: s.sharedAddresses.length },
    { ...DEFAULT_INTAKE_SETTINGS, internalDomains: [], sharedAddresses: 0 }
  )
}

/**
 * AI の安全: the sandbox is not as it starts (company or a member), the AI action log's settings
 * were changed, the company holds keys / turned members' own keys off, or the other AI may be
 * asked (「もう一方の AI に聞く」 starts as 「聞かない」).
 */
export function aiSafetyChanged(parts: {
  sandbox?: AgentSandboxView | null
  eventsUpdatedAt?: string | null
  broker?: BrokerView | null
  secondOpinion?: SecondOpinionView | null
  browser?: AgentBrowserView | null
}): boolean {
  const { sandbox, eventsUpdatedAt, broker, secondOpinion, browser } = parts
  if (sandbox) {
    const d = DEFAULT_AGENT_SANDBOX_SETTINGS
    const s = sandbox.settings
    if (s.mode !== d.mode || s.onUnavailable !== d.onUnavailable || s.deniedReadPaths.length > 0) return true
    if (!same(sorted(s.allowedDomains), sorted(d.allowedDomains))) return true
    if (sandbox.overrides.length > 0) return true
  }
  if (eventsUpdatedAt) return true
  if (secondOpinion?.allowed) return true
  // 「ブラウザ操作」 starts as 「使わない」 with no sites.
  if (browser && (browser.settings.mode !== 'off' || browser.settings.sites.length > 0 || browser.overrides.length > 0)) return true
  if (broker && (broker.keys.some((k) => k.scope === 'company') || !broker.settings.memberKeysAllowed)) return true
  return false
}

/**
 * 使う機能: some feature is not as it starts (shared/core/features.ts), or some kind's 最初の値 is not 最初から出す
 * (「最初は出さない」「裏で読む」 — 「業務に集中」 included: shared/core/record-use.ts). `defaults` null/undefined = not known
 * (loading, an older server): judged by the features alone.
 */
export function featuresChanged(f: CompanyFeatures, defaults?: RecordSwitchDefaultsSet | null): boolean {
  return FEATURE_IDS.some((id) => f[id] !== DEFAULT_FEATURES[id]) || (!!defaults && recordDefaultsChanged(defaults))
}
