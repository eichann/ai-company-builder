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
export interface ScreenSeen { text: string; presses: PressSeen[] }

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
  return { text: body.innerText, presses }
}

const quoted = (words: string[]) => words.map(w => `［${w}］`).join('')

/** `machineWords`: the names of the plugin's states, which have words of their own (state_labels). */
export function lookNotes({ text, presses }: ScreenSeen, machineWords: readonly string[] = []): string[] {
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
  return out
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
