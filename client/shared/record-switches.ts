import type { MyRecordSwitches, RecordSwitch, RecordSwitchValue } from '../../shared/types/record-switches'
import type { FeatureId } from '../../shared/core/features'
import type { NotificationItem } from '../../shared/types/notifications'
import type { NoticesState } from './notifications-app'

/**
 * 「使う記録」 (design 「左レールと記録のオンオフ」 2026-12-11 §4, §4-2; rule: shared/core/record-switches.ts): which kinds of
 * records the member sees, read and changed with the member's session in main (IPC `recordSwitches:*`). The judgement is
 * the server's answer (`show`, `runs`); the app never works it out again.
 */

export type { MyRecordSwitches, RecordSwitch, RecordSwitchValue }

/** Each switch's name in 「使う記録」, in the order it lists them. */
export const RECORD_SWITCH_NAMES: Readonly<Record<RecordSwitch, string>> = {
  tasks: 'やること', meetings: '会議の記録', messages: '来た連絡', replyRequests: '返事のお願い', decisions: '決めたこと', projects: 'プロジェクト',
}

/**
 * The company's 「使う機能」 a switch belongs to: one the company does not use is not offered (the company says whether
 * it *can* be used, the member whether they *see* it; the two are never mixed).
 */
export const RECORD_SWITCH_FEATURE: Readonly<Record<RecordSwitch, FeatureId>> = {
  tasks: 'taskList', meetings: 'meetings', messages: 'inbox', replyRequests: 'inbox', decisions: 'decisions', projects: 'projects',
}

/** 会議's 裏で読む, said to the member as it is (design §4-2: never hidden from them). */
export const MEETINGS_HIDDEN_TEXT = '会社の業務のために、画面に出さずに読んでいます'
/** 会議 off: what still runs, and why (design §4 「会議をオフにしても、カレンダーは読む」). */
export const MEETINGS_OFF_TEXT = '非公開の会議を守るため、カレンダーは読み続けます'
export const RECORD_SWITCHES_OFFLINE_TEXT = 'サーバーにつながらないため、いまは「使う記録」を読み込めません。'
export const RECORD_SWITCHES_UNSUPPORTED_TEXT = 'この会社のサーバーは、まだ「使う記録」に対応していません。すべての記録を出しています。'

export type RecordSwitchesFailure = { success: false; offline: boolean; code: string | null; error: string; unsupported?: true }

/** `recordSwitches:get` / `recordSwitches:set`: the member's switches as the server holds them now. */
export type RecordSwitchesResult = { success: true; switches: MyRecordSwitches } | RecordSwitchesFailure

/**
 * Whether the member sees this kind: the server's `show`. Anything else — not read yet, a failure, an older server that
 * has no switches, a switch it does not know — shows it (never hide by mistake: nothing is missed).
 */
export function recordShown(switches: MyRecordSwitches | null | undefined, which: RecordSwitch): boolean {
  return switches?.switches?.[which]?.show ?? true
}

/**
 * What the screen shows, from the server's `show`, with the one guard of the screen's own: やること is left out only while
 * 決めること takes 頼まれごと (`takesHanded`: it answered `?include=handed`). Otherwise — an older server, nothing read yet —
 * it stays, so nothing asked of the member is missed (design §4 「頼まれごとは受け箱へ」).
 */
export function screenShows(shows: (which: RecordSwitch) => boolean, takesHanded: boolean): (which: RecordSwitch) => boolean {
  return which => shows(which) || (which === 'tasks' && !takesHanded)
}

/** A record type's switch (やること's is the notice's own: see `noticeSwitch`). */
const TYPE_SWITCH: Readonly<Record<string, RecordSwitch>> = {
  meeting: 'meetings', interaction: 'messages', reply_request: 'replyRequests', decision: 'decisions', project: 'projects',
}

/**
 * The switch a notice belongs to (null: always shown). 議事録が届きました is 会議's; a やること's notice is やること's, except
 * being asked (`asked`): a 頼まれごと reaches the member whatever they chose. Approvals and what is sent belong to none.
 */
export function noticeSwitch(n: Pick<NotificationItem, 'kind' | 'recordType'>): RecordSwitch | null {
  if (n.kind === 'minutes_arrived') return 'meetings'
  if (n.recordType === 'task') return n.kind === 'asked' ? null : 'tasks'
  return Object.prototype.hasOwnProperty.call(TYPE_SWITCH, n.recordType) ? TYPE_SWITCH[n.recordType] : null
}

/** The notices without those of a kind the member does not see (the unread count follows); the same object when none is left out. */
export function noticesShown(state: NoticesState, shows: (which: RecordSwitch) => boolean): NoticesState {
  const hidden = state.notices.items.filter(n => { const w = noticeSwitch(n); return w !== null && !shows(w) })
  if (hidden.length === 0) return state
  const out = new Set(hidden)
  return { ...state, notices: { ...state.notices, items: state.notices.items.filter(n => !out.has(n)), unread: Math.max(0, state.notices.unread - hidden.filter(n => !n.read).length) } }
}
