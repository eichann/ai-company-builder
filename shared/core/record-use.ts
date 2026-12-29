/**
 * How a company uses each kind of record: the admin console's ONE choice per kind (「使う機能」 › 画面に出す物, design
 * 「左レールと記録のオンオフ」 4-2 / 4-3) and the 「最初の形」 a new company starts with. One copy for the server and the
 * admin console.
 *
 * - A choice is made of two stores, never a third: whether the company *can* use the kind (its feature, `features.ts`;
 *   使わない = off) and what a member who never chose *sees* (the company's 最初の値, `record-switches.ts`). The server
 *   writes both of one choice in one transaction (`PUT …/record-use`), so no screen needs to know their order.
 * - 「最初の形」 names every switch (`Record`, not `Partial`): a new kind of record cannot be added without saying what
 *   each shape starts it with.
 *
 * Pure: imports only sibling core modules (server/tests/unit/core-purity.test.ts).
 */
import type { CompanyFeatures, FeatureId } from './features'
import { isRecordSwitch, isRecordSwitchValue, RECORD_SWITCH_FEATURE, RECORD_SWITCHES, recordSwitchValues, type RecordSwitch, type RecordSwitchValue } from './record-switches'

/** One kind's choice: a 最初の値 while its feature is on, or 使わない (the feature off). */
export type RecordUse = RecordSwitchValue | 'unused'

/** Every switch's 最初の値, as the company's answer and the starting shapes hold them. */
export type RecordSwitchDefaultsSet = Readonly<Record<RecordSwitch, RecordSwitchValue>>

/** The choice in force for a kind. */
export function recordUseOf(features: CompanyFeatures, defaults: RecordSwitchDefaultsSet, which: RecordSwitch): RecordUse {
  return features[RECORD_SWITCH_FEATURE[which]] ? defaults[which] : 'unused'
}

/** The choices offered for a kind, in the order shown: 最初から出す, (裏で読む), 最初は出さない, 使わない. */
export function recordUsesOf(which: RecordSwitch): readonly RecordUse[] {
  const values = recordSwitchValues(which)
  return [...values.filter(v => v !== 'off'), 'off', 'unused']
}

/** `PUT …/record-use` body: `{ switch, use }`. */
export function parseRecordUseChange(body: unknown): { which: RecordSwitch; use: RecordUse } | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Body must be { switch, use }' }
  const { switch: which, use } = body as Record<string, unknown>
  if (!isRecordSwitch(which)) return { error: `switch must be one of ${RECORD_SWITCHES.join(', ')}` }
  if (use !== 'unused' && !isRecordSwitchValue(which, use)) return { error: `use must be one of ${recordUsesOf(which).join(', ')}` }
  return { which, use: use as RecordUse }
}

/** What a choice writes: the kind's feature on or off, and its 最初の値 (null = left as it is: 使わない keeps it for later). */
export function recordUseWrites(which: RecordSwitch, use: RecordUse): { feature: FeatureId; on: boolean; value: RecordSwitchValue | null } {
  const feature = RECORD_SWITCH_FEATURE[which]
  return use === 'unused' ? { feature, on: false, value: null } : { feature, on: true, value: use }
}

/** The company's 最初の値 differ from a company that set nothing (every switch on). */
export function recordDefaultsChanged(defaults: RecordSwitchDefaultsSet): boolean {
  return RECORD_SWITCHES.some(s => defaults[s] !== 'on')
}

// 「最初の形」 (design 4-2): picked when a company is made (`POST /api/companies { startingShape }`), stored as its 最初の値
// in the same transaction. An existing company is never touched by it.

export type StartingShape = 'focus' | 'all'
export const STARTING_SHAPE_IDS: readonly StartingShape[] = Object.freeze(['focus', 'all'])

export const isStartingShape = (v: unknown): v is StartingShape => (STARTING_SHAPE_IDS as readonly unknown[]).includes(v)

export const STARTING_SHAPES: Readonly<Record<StartingShape, { label: string; help: string; defaults: RecordSwitchDefaultsSet }>> = Object.freeze({
  /** 業務に集中: とまり・受け箱｜業務プラグイン｜ファイル・Skill・探す. 会議 is read behind the screen for the business plugins. */
  focus: {
    label: '業務に集中',
    help: 'Slack や Asana などをもう使っている会社向けです。「やること」「連絡」「会議の記録」は最初は出しません（会議は業務のために画面に出さずに読みます）。',
    defaults: { tasks: 'off', meetings: 'hidden', messages: 'off', replyRequests: 'off', decisions: 'off', projects: 'off' },
  },
  all: {
    label: '全部使う',
    help: 'やることや連絡の管理も ACB にまとめたい会社向けです。すべてのメニューを最初から出します。',
    defaults: { tasks: 'on', meetings: 'on', messages: 'on', replyRequests: 'on', decisions: 'on', projects: 'on' },
  },
})
