/**
 * What a screen shows a member must never be a program's empty value: a field with no value comes over the bridge as
 * `null`, and `${r.fields.due}` or `String(x)` puts 「null」 / 「undefined」 on screen (the cost-sheet plugin's tab did,
 * and its own specs did not look). The smoke test reads every screen's text through this.
 */
const STRAY = /(?<![A-Za-z0-9_])(null|undefined)(?![A-Za-z0-9_])/g

/** Each 「null」/「undefined」 the text shows, with a little of what surrounds it (empty when there is none). */
export function strayEmptyValues(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(STRAY)) {
    const at = m.index ?? 0
    const around = text.slice(Math.max(0, at - 15), at + m[0].length + 15).replace(/\s+/g, ' ').trim()
    out.push(`画面に「${m[1]}」と出ています: …${around}…（値のない欄は null で届くか、項目ごとありません。空のときの文を出してください）`)
  }
  return out
}
