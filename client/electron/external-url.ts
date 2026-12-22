// shell:openExternal hands a URL to the operating system, which opens
// file:// paths, runs javascript: in a browser and launches whatever app
// registered a custom scheme. The app only ever opens web pages (a tool's
// http://localhost page, a confirmed remote image), mail links, and a built-in
// connector's desktop-app link in exactly the shape its declaration allows
// (a 来た連絡 opened in its service's app: shared/core/builtin-connectors.ts `appLink`).

import { isConnectorAppLink } from '../../shared/core/builtin-connectors'

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/** What `shell:openExternal` answers for a link `isExternalUrlAllowed` refuses (says what it does open, in plain words). */
export const EXTERNAL_LINK_REFUSED = 'このリンクは開けません（開けるのは Web ページ・メール・つなぎ先のアプリのリンクだけです）。'

export function isExternalUrlAllowed(url: unknown): boolean {
  if (typeof url !== 'string') return false
  try {
    return ALLOWED_PROTOCOLS.has(new URL(url).protocol) || isConnectorAppLink(url)
  } catch {
    return false
  }
}

/**
 * Hands `url` to the OS opener only when `isExternalUrlAllowed` takes it: the one way the app opens an outside link
 * (shell:openExternal, a plugin screen's ［外で開く］).
 */
export async function openAllowedLink(open: (url: string) => Promise<void>, url: unknown): Promise<{ success: true } | { success: false; error: string }> {
  if (!isExternalUrlAllowed(url)) return { success: false, error: EXTERNAL_LINK_REFUSED }
  await open(url as string)
  return { success: true }
}

/**
 * A link the page tried to open in a new window (`target="_blank"`, window.open)
 * or to navigate the window to: the URL to hand the member's browser, or null to
 * only refuse it. Web pages only — never `file:`, `javascript:`, `mailto:` or a
 * custom scheme (the OS would open a local file or launch another app from a
 * link in an AI answer or a markdown file).
 */
export function webLinkForBrowser(url: unknown): string | null {
  if (typeof url !== 'string') return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}
