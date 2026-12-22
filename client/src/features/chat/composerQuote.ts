/**
 * A paragraph a plugin screen quoted into the composer (`consult.open`, 係 C4): a quote with where it is from, above
 * the person's own words, which stay as they were. Each line is a quote line, so nothing in the paragraph reads as the
 * person's words or as an instruction of theirs; nothing is sent until they send.
 */
export function withQuote(quote: { source: string; text: string }, draft: string): string {
  const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
  const lines = [`> 引用：${oneLine(quote.source)}`, ...quote.text.replace(/\r\n?/g, '\n').split('\n').map(l => `> ${l}`.trimEnd())]
  const block = `${lines.join('\n')}\n\n`
  // The same quote already on top (asked twice): once is enough.
  return draft.startsWith(block) ? draft : `${block}${draft}`
}
