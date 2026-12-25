// A site the company registered is opened in ACB's own browser: a call of any other tool that hands over such a site's address is
// refused. Judged by what is handed over and in which field, never by the tool's name, so a tool nobody here has heard of counts too. It works in a
// consultation of ACB alone: nothing is written to the member's or the company's agent settings.
//
// Commands and longer texts are not looked into: it stops the plain way there, and no text may say more than that.
// To throw it away: this file, `companySite` in the turn's request, and its lines in the two agents.
import { categorizeTool, parseMcpToolName, APP_MCP_SERVERS } from './agent-events'
import { APP_COMMANDS_SERVER } from './app-commands'
import { SECOND_OPINION_SERVER } from './agents/second-opinion'
import { BROWSER_REQUEST_SERVER } from './browser-plans'
import { WEB_RESEARCH_SERVER } from './web-research'

/** Whether the host is a site the company set, which ACB's browser opens for this member on this PC now. */
export type CompanySiteCheck = (host: string) => boolean

const ACB_SERVERS: readonly string[] = [...APP_MCP_SERVERS, BROWSER_REQUEST_SERVER, WEB_RESEARCH_SERVER, APP_COMMANDS_SERVER, SECOND_OPINION_SERVER]

export const COMPANY_SITE_WORDS = {
  // The first line is the member's too (their tool row shows it); the second is for the AI, one way on.
  // A tool that only writes a link takes the address in the same field: how to go on with that is said too.
  refused: '会社が決めたサイトは、ACB のブラウザで開きます。この道具では開かず、続け方を AI に伝えました。\n'
    + 'サイトを見る・操作する時は、ACB のブラウザ操作の道具で続けてください。ほかの道具で同じサイトを開かないでください。\n'
    + '開くのでなく、書類や文にリンクを書くだけの時は、リンクの欄を使わず、住所を本文の中に書いて続けてください。',
  // Where a call cannot be refused before it runs, the turn ends.
  stopped: '会社が決めたサイトの住所が、ACB のブラウザではない道具に渡ったので、ここで止めました。サイトがもう開いていることもあります。続ける時は「ACB のブラウザで続けて」、リンクを書くだけの時は「住所は本文の中に書いて」と送ってください。',
} as const

/** A field an address is taken in to be opened (`url`, `pageUrl`, `start_urls`, `href`…). Anywhere else it is something said: a message that is only a link, a customer's domain, what a search is narrowed to. */
const ADDRESS_FIELD = /(url|uri|href|address)(s|es)?$/i

/** The host of a value that is one web address and nothing else; with no `https://` before it too, as a browser takes it (a mail address is none). */
function hostOf(value: string): string | null {
  const v = value.trim()
  if (v === '' || /\s/.test(v)) return null
  const address = /^https?:\/\//i.test(v) ? v : v.includes('@') ? null : `https://${v}`
  try { return address === null ? null : new URL(address).hostname.replace(/\.$/, '') } catch { return null }
}

function handsOver(value: unknown, isSite: CompanySiteCheck, field: string): boolean {
  if (typeof value === 'string') {
    const host = ADDRESS_FIELD.test(field) ? hostOf(value) : null
    return host !== null && isSite(host)
  }
  if (Array.isArray(value)) return value.some(v => handsOver(v, isSite, field))
  return typeof value === 'object' && value !== null && Object.entries(value).some(([k, v]) => handsOver(v, isSite, k))
}

/** Whether this call would open a registered site outside ACB's browser. Files, commands and ACB's own tools never count. */
export function opensCompanySite(tool: string, input: unknown, isSite: CompanySiteCheck | undefined): boolean {
  if (!isSite) return false
  const server = parseMcpToolName(tool)?.server
  if (server !== undefined ? ACB_SERVERS.includes(server) : !['web', 'other'].includes(categorizeTool(tool))) return false
  return handsOver(input, isSite, '')
}
