/**
 * What a screen is looked at by. The words are the ones the AI that makes screens reads (the plugin repository's Skill,
 * 「見た目の基準」): read from there, never written again here. A finding's kind comes from this one closed list, so kinds
 * can be counted without keeping what a screen said. The first six are the standard's numbered lines, in their order.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SKILL = join(KIT, 'templates', 'plugin-repo', '.claude', 'skills', 'build-business-plugin', 'SKILL.md')

export const KINDS = {
  state: 'いまどうなっているかが、1行で分からない',
  large: '一番大事な値が、大きく出ていない',
  lines: '項目と値が、そろっていない',
  press: '青いボタン・赤いボタンの使い方が違う',
  words: '文や行が多くて、大事な物がすぐ見つからない',
  behind: 'あとでよい物が外に出ている、または大事なことが見えない',
  twice: '同じ値を2回出している',
  spelling: '金額・日付・言葉の書き方が、人の言葉でない',
  list: '一覧で、次にする1件が分からない',
  layout: '重なり・切れ・はみ出しで読めない',
} as const
export type Kind = keyof typeof KINDS
export const isKind = (v: unknown): v is Kind => typeof v === 'string' && Object.prototype.hasOwnProperty.call(KINDS, v)

/** The section of the Skill, to the next heading of its level. Throws when it is not there: nothing is looked at without it. */
export function readStandard(skill = readFileSync(SKILL, 'utf8')): string {
  const found = /^### 見た目の基準.*\n([\s\S]*?)(?=^#{1,3} )/m.exec(skill)?.[1].trim()
  if (!found) throw new Error('見た目の基準（build-business-plugin の SKILL.md）が読めません')
  return found
}
/** The standard's numbered lines. */
export const numbered = (standard: string): string[] => [...standard.matchAll(/^\d+\. (.+)$/gm)].map(m => m[1])
