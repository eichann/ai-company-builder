/**
 * The demo's 「AI の出力（記録）」 band above a step whose AI output is replayed (`ai:` in the script, script.ts). Pure
 * (the player runs in the exported page). Folded by default: one short line — the action and, when the script names
 * them (`ai_shows:`), those fields' values, else only the fields' names — so the band never takes a third of the screen;
 * opened, every argument and what the AI said. Where the output came from is said either way.
 */
import type { AiOutput } from './script'

/** A value in the folded line: one line, at most this many characters (the rest is behind ［中身を見る］). */
export const AI_BAND_VALUE_MAX = 24
/** Field names listed in the folded line when the script chose none; the rest is counted. */
export const AI_BAND_NAMES_MAX = 3

const oneLine = (v: string | number | boolean): string => {
  const s = String(v).replace(/\s+/g, ' ').trim()
  return s.length > AI_BAND_VALUE_MAX ? `${s.slice(0, AI_BAND_VALUE_MAX)}…` : s
}

/** Where the output came from, in the band's words. */
export const aiBandSource = (ai: Pick<AiOutput, 'recorded'>): string =>
  `${ai.recorded.from === '手書き' ? '手で書いた見本' : 'テスト会社で動かした AI の答え'}（${ai.recorded.on}）を、そのまま再生しています`

/** The folded line: the action, then the chosen fields' values, else the fields' names (and how many more). */
export function aiBandBrief(ai: Pick<AiOutput, 'actionLabel' | 'shown' | 'brief'>): string {
  const head = `「${ai.actionLabel}」`
  if (ai.brief.length > 0) return `${head} ${ai.brief.map(([label, v]) => `${label}: ${oneLine(v)}`).join('、')}`
  if (ai.shown.length === 0) return head
  const names = ai.shown.slice(0, AI_BAND_NAMES_MAX).map(([label]) => label).join('・')
  const more = ai.shown.length - AI_BAND_NAMES_MAX
  return `${head} ${names}${more > 0 ? ` ほか ${more} か所` : ''}を書きました`
}

/** The opened band: every argument in the type's words, then what the AI said. */
export function aiBandFull(ai: Pick<AiOutput, 'actionLabel' | 'shown' | 'says'>): string {
  return `「${ai.actionLabel}」${ai.shown.map(([label, v]) => ` ${label}: ${String(v)}`).join('、')}${ai.says ? `。${ai.says}` : ''}`
}
