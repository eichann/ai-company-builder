// A site the company registered is opened in ACB's own browser: a call of any other tool that hands over such a site's address is
// refused. Judged by what is handed over, never by the tool's name, so a tool nobody here has heard of counts too. It works in a
// consultation of ACB alone: nothing is written to the member's or the company's agent settings.
//
// Commands and longer texts are not looked into: it stops the plain way there, and no text may say more than that.
// To throw it away: this file, `companySite` in the turn's request, and its lines in the two agents.
import { categorizeTool, parseMcpToolName, APP_MCP_SERVERS } from './agent-events'
import { APP_COMMANDS_SERVER } from './app-commands'
import { SECOND_OPINION_SERVER } from './agents/second-opinion'
import { BROWSER_REQUEST_SERVER } from './browser-plans'
import { WEB_RESEARCH_SERVER } from './web-research'

/** Whether the company of this turn registered the host now. */
export type CompanySiteCheck = (host: string) => boolean

const ACB_SERVERS: readonly string[] = [...APP_MCP_SERVERS, BROWSER_REQUEST_SERVER, WEB_RESEARCH_SERVER, APP_COMMANDS_SERVER, SECOND_OPINION_SERVER]

export const COMPANY_SITE_WORDS = {
  // The first line is the member's too (their tool row shows it); the second is for the AI, one way on.
  refused: '会社が決めたサイトなので、この道具では開きませんでした。ACB のブラウザで進めるよう、AI に伝えました。\n'
    + 'ACB のブラウザ操作の道具で、同じ仕事を続けてください。ほかの道具や別の書き方で同じサイトを開かないでください。',
  // Where a call cannot be refused before it runs, the turn ends.
  stopped: '会社が決めたサイトを、ACB のブラウザではない道具で開こうとしたので、ここで止めました。もう開いていることもあります。「ACB のブラウザで続けて」と送ると、次にすることを出します。',
} as const

/** The field browser tools take an address in; there, one without `https://` is an address too. Elsewhere a bare name is only a name (a customer's domain, what a search is narrowed to). */
const ADDRESS_FIELD = /^(url|uri)s?$/i

/** The host of a value that is one web address and nothing else. */
function hostOf(value: string, field: string): string | null {
  const v = value.trim()
  if (v === '' || /\s/.test(v)) return null
  const address = /^https?:\/\//i.test(v) ? v : ADDRESS_FIELD.test(field) ? `https://${v}` : null
  try { return address === null ? null : new URL(address).hostname.replace(/\.$/, '') } catch { return null }
}

function handsOver(value: unknown, isSite: CompanySiteCheck, field: string): boolean {
  if (typeof value === 'string') {
    const host = hostOf(value, field)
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
