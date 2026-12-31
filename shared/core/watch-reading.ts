/**
 * How one thing's state is read off a site where no business type says it (`watch.yaml` of a member's own Skill): what a
 * person confirmed on their screen, and nothing of one record.
 *
 * ```yaml
 * screen: https://site.example/list    # the one page the state is judged on; left out: the thing's own page
 * words: { waiting: [承認待ち], done: [承認済み], cannot_go_on: [差戻] }   # waiting is a must, the others come when first seen
 * state_heading: [状態]
 * key_heading: [申請番号]
 * turn: { step: [段階], who: [承認者] }   # `who` is a must; or the table of the steps, as in `seen_on_site`
 * route: { step: [段階], who: [承認者] }  # may be left out
 * ```
 *
 * The words, headings, `turn` and `route` are `seen_on_site`'s own, read by its parser (seen-on-site.ts). What differs:
 * - **One screen.** There is no list of pages, so what one page says is never overruled by the next one.
 * - **A word says one of the three things** the core knows (`SEEN_MEANINGS`), by being written under it.
 * - **The names of whom it waits for are read** (`turn.who`): a step's name alone stays when another person takes the step
 *   over. Nor is there `only_one`, which reads nobody.
 * - **The number stands under its heading.**
 *
 * No site word and no business word. Pure.
 */
import { canonicalJson } from './fixed-content'
import { parseSeenOnSite, siteOf, SEEN_MEANINGS, type SeenMeaning, type SeenOnSite } from './seen-on-site'
import { isYamlMap, parseYamlLite, type YamlValue } from './yaml-lite'

export type WatchReading = Pick<SeenOnSite, 'words' | 'stateHeading' | 'route'> & {
  keyHeading: string[]
  /** Each option of `words` is its own meaning. */
  means: Record<string, SeenMeaning>
  turn: Extract<NonNullable<SeenOnSite['turn']>, { who: string[] }>
  screen?: string
}

export const WATCH_READING_LIMIT = 8_000

const ALLOWED = ['screen', 'words', 'state_heading', 'key_heading', 'turn', 'route']

export function parseWatchReading(text: string): { ok: true; reading: WatchReading } | { ok: false; problem: string } {
  const no = (what: string) => ({ ok: false as const, problem: `watch.yaml ${what}` })
  if (text.length > WATCH_READING_LIMIT) return no(`は ${WATCH_READING_LIMIT} 文字までです`)
  const yaml = parseYamlLite(text)
  if (!yaml.ok) return no(`の ${yaml.line} 行目を読めません: ${yaml.error}`)
  const raw = yaml.value
  if (!isYamlMap(raw)) return no(`は { ${ALLOWED.join(', ')} } の形で書いてください`)
  const unknown = Object.keys(raw).find(k => !ALLOWED.includes(k))
  if (unknown !== undefined) return no(`に知らない項目「${unknown}」があります（書けるのは ${ALLOWED.join('・')}）`)
  const { screen, words, state_heading, key_heading, turn, route } = raw
  if (screen !== undefined && siteOf(screen) === null) return no('の screen は、状態を見るページのアドレス（https://…）を1つだけ書いてください')
  // What is missing or written wrong among these is told by the parser below.
  const means = Object.fromEntries(Object.keys(isYamlMap(words) ? words : {}).map(k => [k, k]))
  // The record's own field names are not this file's: any stand in for the parser.
  const given: Record<string, YamlValue> = { key: 'key', page: 'page', at: 'at', action: 'action', means }
  for (const [k, v] of Object.entries({ words, state_heading, key_heading, turn, route })) if (v !== undefined) given[k] = v
  let problem = ''
  const seen = parseSeenOnSite('', given, { kind: 'choice', source: 'server', options: [...SEEN_MEANINGS] }, m => { problem = m.replace(/^欄「」の seen_on_site /, '') })
  if (!seen) return no(problem)
  if (!seen.turn || !('who' in seen.turn) || !seen.turn.who) return no('の turn には、いま待っている人の名前の見出し（who）が要ります')
  return {
    ok: true,
    reading: {
      words: seen.words, means: seen.means!, stateHeading: seen.stateHeading, keyHeading: seen.keyHeading!, turn: seen.turn as WatchReading['turn'],
      ...(seen.route ? { route: seen.route } : {}), ...(typeof screen === 'string' ? { screen } : {}),
    },
  }
}

/** What the fingerprint of a reading is taken of: the same for two files that are read the same way. */
export const watchReadingCanonical = (reading: WatchReading): string => canonicalJson({ v: 1, kind: 'watch_reading', ...reading })
