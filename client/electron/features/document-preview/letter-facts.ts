// What a .docx holds that its drawing does not show, read from the file itself: macOS leaves out words that were moved,
// footnotes, comments, a repeated row of a form, without a word. Its words are looked for in the drawing one by one, so a
// thing nobody thought of here is told too. Pure.
import type { LetterFacts } from '../../../shared/document-preview'

const squeezed = (text: string) => text.replace(/[\s\u00a0\u200b]+/g, '')
/** How far ahead the next words are looked for before the whole drawing is. */
const NEAR = 4000

/** `letters` undoes the entities of both; `xml` is the document's own part. */
export function letterFacts(xml: string, html: string, letters: (text: string) => string): LetterFacts | null {
  const facts: LetterFacts = { tracked: false, comments: false, notes: false, joinedDown: false, wordsMissing: false, picturesMissing: false, signs: false }
  const drawn = squeezed(letters(html.replace(/<(style|title)[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, '')))
  let at = 0
  /** Inside these, words are not of the document as it stands (taken out, moved away), or are said twice. */
  let aside = 0
  let hidden = false
  let words = 0
  let pictures = 0
  for (const [, end, name, rest, text] of xml.matchAll(/<(\/?)([\w:]+)([^>]*)>([^<]*)/g)) {
    const alone = rest.endsWith('/')
    switch (name) {
      case 'w:del': case 'w:moveFrom': case 'mc:Fallback': case 'w:rt':
        if (!alone) aside += end ? -1 : 1
        if (name === 'w:del' || name === 'w:moveFrom') facts.tracked = true
        break
      case 'w:ins': case 'w:moveTo': facts.tracked = true; break
      case 'w:commentReference': facts.comments = true; break
      case 'w:footnoteReference': case 'w:endnoteReference': facts.notes = true; break
      case 'w:vMerge': facts.joinedDown = true; break
      case 'w:sym': facts.signs = true; break
      case 'pic:pic': case 'c:chart': case 'dgm:relIds': case 'v:imagedata': if (!end && aside === 0) pictures++; break
      case 'w:r': hidden = false; break
      case 'w:vanish': hidden = !/w:val="(?:0|false|off)"/.test(rest); break
      case 'w:t': case 'm:t': {
        const said = end || alone ? '' : squeezed(letters(text))
        if (!said) break
        words++
        if (aside > 0 || hidden || facts.wordsMissing) break
        const near = drawn.slice(at, at + NEAR + said.length).indexOf(said)
        if (near >= 0) at += near + said.length
        else if (!drawn.includes(said)) facts.wordsMissing = true
      }
    }
  }
  facts.picturesMissing = pictures > (html.match(/<img\b/g)?.length ?? 0)
  // Written with other names than these, or not to its end: nothing is known.
  return aside === 0 && /<\/w:document>\s*$/.test(xml) && (words > 0 || !drawn) ? facts : null
}
