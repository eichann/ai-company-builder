/**
 * Page cards in a reply (chat-ui-and-history.md "Page cards in a reply", step ② of 「図とページで返す」): which
 * link of a reply is a page the member can look at in the HTML viewer. Pure.
 *
 * A card is a file of the company folder (companyFileLinks.ts, the one judgement) whose name is `.html` / `.htm`,
 * below a folder (never the top level: the viewer refuses it).
 * The card only runs the viewer's own open (`editor.viewDocument`, or `file.open` from a consultation's
 * window); main checks everything again on `docView:open` (doc-frame.md). Nothing of the page is read or
 * loaded in the app's page.
 */
import { isHtmlDocumentName } from '../../../shared/doc-frame'
import { isPersonalPath } from '../../../../shared/core/records'
import { companyFileOf } from './companyFileLinks'

export interface PageCard {
  /** The file's absolute path (what the viewer is asked to open). */
  path: string
  /** The file name, shown under the title. */
  name: string
  /** Inside a `.personal/` folder: on this computer only, never shared. */
  personal: boolean
}

/** The page card a link of a reply stands for, or null (another file, or an ordinary link). */
export function pageCardOf(href: unknown, rootPath: string | null | undefined): PageCard | null {
  const file = companyFileOf(href, rootPath)
  if (!file || !file.rel.includes('/') || !isHtmlDocumentName(file.name)) return null
  return { path: file.path, name: file.name, personal: isPersonalPath(file.rel) }
}
