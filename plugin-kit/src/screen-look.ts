/**
 * What of the look the owner settled (12/25: one state line, one or two large values, one blue press, red for deleting
 * only, amounts and dates in everyday words, no machine words) a machine can see without judging. It only tells:
 * plugins in use were made before it, and a screen may have its reason, so nothing here fails a check.
 *
 * Two places ask: the screen test, on what a screen draws (`lookNotes`: how many blue buttons stand there at once is only
 * known there), and `check`, on the source (`redPresses`: a window that asks first is not open when a screen is tested).
 */

/** Words of a press that takes something away or ends it for good: the only ones that are red. */
const TAKES_AWAY = /消|削除|捨て|破棄|外す|除く|取り消|取り下げ|取りやめ|やめる|失注/
export const mayBeRed = (words: string): boolean => TAKES_AWAY.test(words)

export interface PressSeen { words: string; blue: boolean; red: boolean }
export interface ScreenSeen {
  text: string
  presses: PressSeen[]
  /** Letters of the sentences in sight: explanations, not a record's own values, a table, a text to read or a field. */
  explained: number
  /** Drawn wider than the screen, by this many px (0: it fits). */
  wider: number
}
/** More explanation than this in sight at once is 「文字が多すぎる」. Chosen, not measured: it only has to catch the plain excess, the rest is the looking AI's. */
const MOST_EXPLAINED = 200

/**
 * Read in the screen's own page (passed to `evaluate`, so it names nothing outside itself). By the colour drawn, not a
 * class: a part the writer made is seen too. A choice that is on, or a tab, is not a press;
 * one inside a closed ［くわしく］ is not in sight (it still has a box: only `checkVisibility` knows).
 */
export function readScreen(body: HTMLElement): ScreenSeen {
  const colourOf = (token: string) => {
    const probe = document.createElement('i')
    probe.style.backgroundColor = `var(${token})`
    body.append(probe)
    const colour = getComputedStyle(probe).backgroundColor
    probe.remove()
    return colour
  }
  const none = 'rgba(0, 0, 0, 0)'
  const [blue, red] = [colourOf('--color-primary'), colourOf('--color-danger')]
  const presses = Array.from(body.querySelectorAll<HTMLElement>('button, [role="button"], a'))
    .filter(b => b.checkVisibility({ visibilityProperty: true }) && !b.matches('[aria-pressed], [role="tab"], [role="radio"], [role="switch"]'))
    .map(b => { const colour = getComputedStyle(b).backgroundColor; return { words: b.innerText.trim(), blue: colour === blue && blue !== none, red: colour === red && red !== none } })
  let explained = 0
  for (const e of Array.from(body.querySelectorAll<HTMLElement>('p, li, div, span, h1, h2, h3, h4, small, strong'))) {
    if (e.closest('td, dd, textarea, pre, blockquote, article, [contenteditable], [data-long]') || !e.checkVisibility({ visibilityProperty: true })) continue
    // Its own words only: what a child says is counted there.
    const own = Array.from(e.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent!.trim()).join('')
    if (own.includes('。')) explained += own.length
  }
  const page = document.documentElement
  return { text: body.innerText, presses, explained, wider: Math.max(0, page.scrollWidth - page.clientWidth) }
}

const quoted = (words: string[]) => words.map(w => `［${w}］`).join('')

/** `machineWords`: the names of the plugin's states, which have words of their own (state_labels). */
export function lookNotes({ text, presses, explained, wider }: ScreenSeen, machineWords: readonly string[] = []): string[] {
  const out: string[] = []
  const blue = presses.filter(p => p.blue).map(p => p.words)
  if (blue.length > 1) out.push(`青いボタンが ${blue.length}つあります: ${quoted(blue)}。次にする1つだけを青に、ほかは白いボタンに`)
  const red = presses.filter(p => p.red && !mayBeRed(p.words)).map(p => p.words)
  if (red.length) out.push(`消す以外のボタンが赤です: ${quoted(red)}。送る・申請する・承認するは青に`)
  const found = (re: RegExp) => [...new Set([...text.matchAll(re)].map(m => m[0]))].slice(0, 3)
  const dates = found(/(?<![\w-])\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?(?![\w-])/g)
  if (dates.length) out.push(`日付が機械の形です: ${dates.join('、')}。「2027年1月22日（金）」の形に`)
  const amounts = found(/(?<![\d,.])\d{4,}\s?円/g)
  if (amounts.length) out.push(`金額にコンマがありません: ${amounts.join('、')}。「23,100円」の形に`)
  const words = machineWords.filter(w => new RegExp(`(?<![\\w-])${w}(?![\\w-])`).test(text))
  if (words.length) out.push(`状態の名前がそのまま出ています: ${words.join('、')}。画面での言葉（state_labels）に`)
  if (explained > MOST_EXPLAINED) out.push(`説明の文が ${explained}字、外に出ています。補足は1行にして、残りは［くわしく］の中か、無くしてください`)
  if (wider > 0) out.push(`画面の幅から ${wider}px はみ出していて、横に動かさないと見えません`)
  return out
}

/** The parts of a screen that show an error: what the kit's own parts draw it in. */
export const ERROR_PLACES = '.acb-error, [role=alert]'
export interface SaidSeen { errors: string[]; rest: string[]; filled: boolean }
/**
 * What a screen says to who opens it, without its headings and presses: in an error's place, and elsewhere. `filled`: it
 * also has something else to see or fill in. Read in the screen's own page, as `readScreen`.
 */
export function readSaid(body: HTMLElement, error: string): SaidSeen {
  const out: SaidSeen = { errors: [], rest: [], filled: false }
  const seen = (e: Element) => (e as HTMLElement).checkVisibility({ visibilityProperty: true })
  const words = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let n = words.nextNode(); n; n = words.nextNode()) {
    const at = n.parentElement!
    const said = n.textContent!.trim()
    if (said && seen(at) && !at.closest('h1, h2, h3, h4, h5, h6, button, [role=button], [role=tab], a, label, select, th, script, style')) (at.closest(error) ? out.errors : out.rest).push(said)
  }
  out.filled = Array.from(body.querySelectorAll('input, textarea, select, canvas, img, table')).some(e => seen(e) && !e.closest(error))
  return out
}
/** What the screen says when an error is all it says (`refusals`: what the bridge answered it), else null. */
export function onlyAnError({ errors, rest, filled }: SaidSeen, refusals: readonly string[]): string | null {
  const said = [...errors, ...rest.filter(r => refusals.includes(r))]
  return !filled && said.length > 0 && rest.every(r => refusals.includes(r)) ? said.join(' ') : null
}

/** Red presses written in a screen's source, whose words take nothing away: with the place of each. As built too (`!0`, `label:"…"`). */
export function redPresses(code: string): Array<{ at: number; words: string }> {
  const out: Array<{ at: number; words: string }> = []
  const take = (at: number, words: string | undefined) => { if (words && !mayBeRed(words)) out.push({ at, words }) }
  // { yes: '…', danger: true } of a window that asks, { label: '…', danger: true } of a card's button, a destructive Button.
  for (const m of code.matchAll(/\{[^{}]*\}/g)) {
    if (/\bdanger\s*:\s*(?:true|!0)|\bvariant\s*:\s*['"`]destructive['"`]/.test(m[0])) take(m.index, /\b(?:yes|label|children)\s*:\s*['"`]([^'"`]+)['"`]/.exec(m[0])?.[1])
  }
  for (const m of code.matchAll(/['"]data-danger['"]\s*:\s*(?:true|!0)[^{}]*\}\s*,\s*['"`]([^'"`]+)['"`]/g)) take(m.index, m[1])
  return out
}

/** Words that send a person to carry a value by hand. Told, never refused: it lists some of the ways to say it, not all of them. */
const CARRIED_BY_HAND = /貼(?:る|って|り付け|り直)|コピー(?!機|ライ|しました|できま)|書き写|打ち直|転記/
/** What a screen says where a person is to copy, paste or type again what is already written somewhere: each text once, with its place. */
export function carriedByHand(text: string, isScript: boolean): Array<{ at: number; words: string }> {
  const said = isScript ? /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g : />([^<>]+)<|\bplaceholder\s*=\s*"([^"]*)"/g
  const out = new Map<string, number>()
  for (const m of text.matchAll(said)) {
    const words = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (CARRIED_BY_HAND.test(words) && !out.has(words)) out.set(words, m.index)
  }
  return [...out].map(([words, at]) => ({ at, words }))
}
