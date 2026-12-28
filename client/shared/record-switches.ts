import type { MyRecordSwitches, RecordSwitch, RecordSwitchValue } from '../../shared/types/record-switches'
import { RECORD_SWITCH_FEATURE, RECORD_SWITCH_NAMES as CORE_RECORD_SWITCH_NAMES } from '../../shared/core/record-switches'

/**
 * 「画面に出す物」 (design 「左レールと記録のオンオフ」 2026-12-11 §4, §4-2; rule: shared/core/record-switches.ts): which kinds of
 * records the member sees, read and changed with the member's session in main (IPC `recordSwitches:*`). The judgement is
 * the server's answer (`show`, `runs`); the app never works it out again.
 */

export type { MyRecordSwitches, RecordSwitch, RecordSwitchValue }

/**
 * The company's 「使う機能」 a switch belongs to: the core's one map (a switch whose feature the company does not use is not
 * offered — the company says whether it *can* be used, the member whether they *see* it).
 */
export { RECORD_SWITCH_FEATURE }

/** Each switch's name in the app's 「画面に出す物」: the core's names, 会議 said as what is kept (会議の記録). */
export const RECORD_SWITCH_NAMES: Readonly<Record<RecordSwitch, string>> = { ...CORE_RECORD_SWITCH_NAMES, meetings: '会議の記録' }

/** 会議's 裏で読む, said to the member as it is (design §4-2: never hidden from them). */
export const MEETINGS_HIDDEN_TEXT = '会社の業務のために、画面に出さずに読んでいます'
/** 会議 off: what still runs, and why (design §4 「会議をオフにしても、カレンダーは読む」). */
export const MEETINGS_OFF_TEXT = '非公開の会議を守るため、カレンダーは読み続けます'
export const RECORD_SWITCHES_OFFLINE_TEXT = 'サーバーにつながらないため、いまは「画面に出す物」を読み込めません。'
export const RECORD_SWITCHES_UNSUPPORTED_TEXT = 'この会社のサーバーは、まだ「画面に出す物」に対応していません。すべての記録を出しています。'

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
