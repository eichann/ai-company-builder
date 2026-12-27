/**
 * Which file of the company folder a link (or a path in backticks) of a reply names: the one judgement, for the page
 * cards (pageCards.ts) and the file links (components/ChatLink.tsx). Pure.
 *
 * The reply's text is the AI's, which may have read a planted instruction, so only one plain file inside the company
 * folder is named: an absolute path under its root or a path relative to it, with no `.` / `..` / empty segment, no
 * `.git`, no scheme (`https:`, `file:`, `javascript:` stay what they are), no query and no hidden character. The file's own
 * name has an extension and does not start with a dot; a folder on the way may (`.personal/`). A folder named like a file
 * (`2026.12`) passes here: whether it is a file is asked of the disk before opening (api.ts `fileIsHere`). A line (`:12`) and a fragment (`#…`) after the name are read as a place in that file and left out.
 * Opening is the app's own `file.open`; main checks the path again (roots, links, folders the member cannot read).
 */
import { isWindowsFolder, isWrittenFromTop, placeInCompany } from '../../../shared/pc-path'
import { isPathWithin, normalizePathSeparators } from '../../shared/lib/path'

export interface CompanyFile {
  /** Absolute path: what `file.open` takes. */
  path: string
  /** The same from the company folder. */
  rel: string
  name: string
}

/** A link longer than this is not a path anyone writes (and is not worth decoding). */
const MAX_HREF = 2000

function decoded(href: string): string | null {
  try { return decodeURIComponent(href) } catch { return null }
}

/** Control characters, and the invisible and direction marks that could make the shown file name lie (`x\u202Elmth.html`). */
function hasHiddenCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e)
      || (code >= 0x2060 && code <= 0x2069) || code === 0xfeff) return true
  }
  return false
}

/** `a.md:12`, `a.md:12:5`, `a.md:12-20`: the lines, which the AI adds as a terminal would. */
const LINES = /:\d+(?:[:-]\d+)*$/

/** The file a link of a reply names, or null: anything else (the web, another place, a folder). */
export function companyFileOf(href: unknown, rootPath: string | null | undefined): CompanyFile | null {
  if (typeof href !== 'string' || !rootPath || href.length === 0 || href.length > MAX_HREF) return null
  const written = href.trim().replace(/#.*$/s, '').replace(LINES, '')
  if ((/^[a-z][a-z0-9+.-]*:/i.test(written) && !(isWindowsFolder(rootPath) && isWrittenFromTop(written))) || written.includes('?')) return null
  return fileAt(decoded(written), rootPath)
}

/** The file a path in backticks names, as it is written there (no percent-encoding, and never a bare name: `package.json`). */
export function companyFileInCode(code: string, rootPath: string | null | undefined): CompanyFile | null {
  if (!rootPath || code.length > MAX_HREF || !/[\\/]/.test(code) || /[?*]/.test(code)) return null
  return fileAt(code.trim().replace(LINES, ''), rootPath)
}

function fileAt(text: string | null, rootPath: string): CompanyFile | null {
  if (!text || hasHiddenCharacter(text)) return null
  const root = normalizePathSeparators(rootPath).replace(/\/+$/, '')
  if (!root) return null
  const place = isWindowsFolder(rootPath) ? placeInCompany(rootPath, text) : null
  const written = normalizePathSeparators(text)
  const path = place ? (place.kind === 'inside' ? `${root}/${place.rel}` : root) : written.startsWith('/') ? written : `${root}/${written}`
  if (path === root || !isPathWithin(path, root)) return null
  const rest = path.slice(root.length + 1).split('/')
  if (rest.some(s => s === '' || s === '.' || s === '..' || s.toLowerCase() === '.git')) return null
  const name = rest[rest.length - 1]
  // An extension: without one it is a folder, or a word.
  if (name.startsWith('.') || !/\.[A-Za-z0-9]{1,10}$/.test(name)) return null
  return { path, rel: rest.join('/'), name }
}

/**
 * A Markdown renderer's URL check that lets a company file's address through as it is (react-markdown's own drops
 * `C:/…`, and `資料.md:12` with it). It never reaches the page as an address: ChatLink opens the file by command.
 */
export function keepCompanyFiles(rootPath: string | undefined, fallback: (url: string, key: string) => string): (url: string, key: string) => string {
  return (url, key) => (key === 'href' && companyFileOf(url, rootPath) ? url : fallback(url, key))
}

/** What this reads of a Markdown tree (mdast). */
interface MarkdownNode { type: string; value?: string; url?: string; data?: { hProperties?: Record<string, string> }; children?: MarkdownNode[] }

/** On the `code` element of words in backticks that name a file: ChatFileWords draws them. */
export const FILE_WORDS = 'data-file-words'

/** `[name](a path)` left as text; one pair of parentheses may be in the path (`資料 (1).md`). */
const WRITTEN_LINK = /(!?)\[([^[\]\n]{1,300})\]\(([^()<>\n]*(?:\([^()<>\n]*\)[^()<>\n]*)*)\)/g

/**
 * remark plugin: the files of the company folder that Markdown does not read as links. A link whose path has a space and
 * no `<>` becomes one (the member saw its brackets); words in backticks that are a file's path are marked. Never inside a
 * link, which already says where it goes, nor in a code block; every other text stays as it is written.
 */
export function companyFilesInText(rootPath: string | undefined) {
  const read = (value: string): MarkdownNode[] => {
    const out: MarkdownNode[] = []
    let from = 0
    for (const found of value.matchAll(WRITTEN_LINK)) {
      const [whole, picture, label, url] = found
      if (picture || !/\s/.test(url) || !companyFileOf(url, rootPath)) continue
      if (found.index > from) out.push({ type: 'text', value: value.slice(from, found.index) })
      out.push({ type: 'link', url, children: [{ type: 'text', value: label }] })
      from = found.index + whole.length
    }
    if (from < value.length) out.push({ type: 'text', value: value.slice(from) })
    return out
  }
  const visit = (node: MarkdownNode) => {
    node.children = node.children?.flatMap(child => {
      if (child.type === 'text') return read(child.value ?? '')
      if (child.type === 'inlineCode' && companyFileInCode(child.value ?? '', rootPath)) return [{ ...child, data: { hProperties: { [FILE_WORDS]: '' } } }]
      if (child.type !== 'link' && child.type !== 'linkReference') visit(child)
      return [child]
    })
  }
  return () => visit
}
