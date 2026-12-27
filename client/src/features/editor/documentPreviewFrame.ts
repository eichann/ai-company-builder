// A Word or Excel file as the OS drew it (electron/features/document-preview), made ready for its closed frame. The markup
// comes out of someone else's document, so it is guarded twice, like a rich reply: cut down to an allowlist here, and put
// in a frame that runs nothing, has no origin and loads nothing (`FRAME_CSP`; main keeps such a frame where it is).
import { cleanTree, cssLoadsOrRuns, parseInert, type CleaningRules } from '../../shared/lib/markupCleaning'
import { SHEET_SHOWN, type PreviewedKind, type PreviewPart } from '../../../shared/document-preview'

export const FRAME_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"

const KEPT = new Set(['html', 'head', 'body', 'style', 'div', 'span', 'p', 'br', 'hr', 'b', 'i', 'u', 's', 'sub', 'sup', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'col', 'colgroup', 'caption'])
/** Words of a link stay, the link goes. Anything named nowhere goes with all it holds. */
const WORDS_ONLY = new Set(['a', 'center'])
const ATTRIBUTES = new Set(['class', 'style', 'width', 'height', 'align', 'valign', 'colspan', 'rowspan', 'span', 'start', 'type', 'dir', 'lang', 'cellpadding', 'cellspacing', 'border', 'bgcolor', 'color', 'size', 'face'])
const PICTURE = /^data:image\/(?:png|jpeg|gif);base64,[a-z0-9+/=]+$/i

/** The OS writes lengths with no unit (`padding-left: 80`), which only a page of the old kind reads: a srcdoc never is one. */
const WITHOUT_UNIT = /(?<![\w-])((?:margin|padding|border|text-indent|font-size|(?:min-|max-)?(?:width|height)|top|left|right|bottom)(?:-[a-z]+)*\s*:\s*-?\d+(?:\.\d+)?)(?=\s*(?:[;}]|$))/gi
/** CSS as the frame can read it; null when it would load something. */
const cssOf = (css: string) => (cssLoadsOrRuns(css) ? null : css.replace(WITHOUT_UNIT, '$1px'))

const RULES: CleaningRules = {
  element(element) {
    const name = element.localName
    if (KEPT.has(name)) return 'keep'
    if (WORDS_ONLY.has(name)) return 'unwrap'
    if (name !== 'img') return 'remove'
    if (PICTURE.test(element.getAttribute('src') ?? '')) return 'keep'
    // A chart, or a picture of a kind not drawn: said, never left as an empty place.
    const missing = element.ownerDocument.createElement('span')
    missing.setAttribute('style', 'display:inline-block;padding:8px 12px;border:1px dashed #999;color:#666;font:12px sans-serif')
    missing.textContent = '図（ここには出せません）'
    return { replace: missing, clean: true }
  },
  attribute: (element, name, value) => (name === 'style' ? cssOf(value)
    : ATTRIBUTES.has(name) || (element.localName === 'img' && (name === 'src' || name === 'alt')) ? value : null),
  finish(element) {
    if (element.localName !== 'style') return true
    const css = cssOf(element.textContent ?? '')
    element.textContent = css
    return css !== null
  },
}

/** The whole document of the frame. White paper in the dark theme too: the file's own colours are written for it. */
export function previewFrameDocument(html: string): string {
  const doc = parseInert(html)
  cleanTree(doc.documentElement, RULES)
  const policy = doc.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', FRAME_CSP)
  const base = doc.createElement('style')
  // A sheet's columns are as narrow as the file says, and the OS cuts a number that does not fit (`1,234,567` reads `34,567`)
  // and lays words over the next cell: here a column grows for its number, and words go on in the next line.
  base.textContent = 'html { color-scheme: light; background: #fff } body { margin: 16px }'
    // The lines a Word table takes from its style are not drawn: a faint grid stands under what the file says itself.
    + ' table { border-collapse: collapse } td { border: thin solid #d2d2df }'
    + ' table.worksheet { table-layout: auto !important } table.worksheet td { white-space: pre-wrap !important; overflow: visible !important }'
  doc.head.prepend(policy, base)
  return `<!doctype html>${doc.documentElement.outerHTML}`
}

function letterNotes(letter: PreviewPart['letter']): string[] {
  if (!letter) return ['変更の履歴・コメント・脚注などが、出ていないかもしれません']
  const missing = [...(letter.wordsMissing ? ['文字'] : []), ...(letter.picturesMissing ? ['図'] : [])]
  const left = [...(letter.comments ? ['コメント'] : []), ...(letter.notes ? ['脚注'] : [])]
  return [
    ...(letter.tracked ? ['変更の履歴が入っています。足した文はふつうの文に見え、消した文は出ていません'] : []),
    ...(missing.length > 0 ? [`ここに出ていない${missing.join('と')}があります。ふだん使っているアプリで確かめてください`] : []),
    ...(left.length > 0 ? [`${left.join('と')}は出ていません`] : []),
    ...(letter.signs ? ['チェック印などの記号が、別の字に見えることがあります'] : []),
    ...(letter.joinedDown ? ['縦につながったマスは、分かれて見えます'] : []),
  ]
}

/**
 * What to say over a part: that it is not the whole, whenever it is not or nobody can tell. Said of the sheet in sight, with
 * its numbers, so that a cut table is never read as a short one.
 */
export function previewNotes(kind: PreviewedKind, part: PreviewPart): string[] {
  if (kind !== 'xlsx') return letterNotes(part.letter)
  const { extent } = part
  if (!extent) return ['表の続きや計算の結果が、出ていないかもしれません']
  const count = (n: number) => n.toLocaleString('ja-JP')
  return [
    ...(extent.lastRow > SHEET_SHOWN.rows ? [`${count(SHEET_SHOWN.rows)}行目まで表示しています（表は${count(extent.lastRow)}行目まであります）`] : []),
    ...(extent.lastColumn > SHEET_SHOWN.columns ? [`左から${count(SHEET_SHOWN.columns)}列まで表示しています（表は${count(extent.lastColumn)}列あります）`] : []),
    ...(extent.blankResults ? ['計算の結果が入っていないマスがあり、空に見えます（0 でも空欄でもありません）'] : []),
  ]
}
