/**
 * A connector's pages (contract 4, `pages` in plugin.yaml): where an object it brings in is shown on the service's own
 * web screen, so a member can open the outside page of a record. `host` is one exact host; each object's path may
 * hold the outside id (`{id}`, once) and the connected account (`{account}`, at most once) and nothing else variable.
 * The page opens only when `host` is one of the service's web hosts as the core knows them (`webHosts` of a built-in
 * service in key-broker.ts): a package cannot send a member elsewhere by naming another host.
 *
 * Pure: imports only shared/core.
 */
import { normalizeBrokerHost } from './key-broker'
import { EXTERNAL_ID_RE } from './plugin-declaration'
import { unknownKeys } from './plugin-declaration-rules'
import { isYamlMap, type YamlValue } from './yaml-lite'

export const PAGES_KEY = 'pages'

export interface PluginPages {
  /** The service's web host (lower case, no scheme, port or path). */
  host: string
  /** Per connector object: its page's path, `/…{account}…{id}…`. */
  objects: Record<string, string>
}

const PATH_MAX = 300
/** The fixed characters a page path may have around its two placeholders. */
const PATH_RE = /^\/(?:[A-Za-z0-9._~-]|\/|\{id\}|\{account\})*$/
const count = (text: string, part: string) => text.split(part).length - 1

/** A page path as declared, or the problem with it (one sentence). */
export function pagePathProblem(path: unknown): string | null {
  if (typeof path !== 'string' || path.length > PATH_MAX || !PATH_RE.test(path)) return `「/」で始まる道を、英数字と / . _ ~ - と {id}・{account} だけで書いてください（${PATH_MAX} 文字まで）`
  if (count(path, '{id}') !== 1) return '{id}（外の番号）をちょうど1つ入れてください'
  if (count(path, '{account}') > 1) return '{account} は1つまでです'
  if (path.includes('//') || path.split('/').some(s => s === '.' || s === '..')) return '道に「//」「.」「..」は書けません'
  return null
}

/** `pages:` of a contract-4 connector; its objects must be the connector's own. */
export function parsePages(raw: YamlValue, objects: ReadonlySet<string>, err: (m: string) => void): PluginPages | undefined {
  if (!isYamlMap(raw)) { err('pages は { host: 画面のホスト, objects: { 対象: 道 } } の形で書いてください'); return undefined }
  unknownKeys('pages: ', raw, ['host', 'objects'], err)
  const host = normalizeBrokerHost(raw.host)
  if (!host || host !== raw.host) err('pages の host は画面のホスト（例：app.example.com）を小文字で1つ書いてください')
  if (!isYamlMap(raw.objects) || Object.keys(raw.objects).length === 0) { err('pages の objects は「対象: 道」の形で1つ以上書いてください'); return undefined }
  const out: Record<string, string> = {}
  for (const [name, path] of Object.entries(raw.objects)) {
    if (!objects.has(name)) { err(`pages の「${name}」は objects にありません`); continue }
    const problem = pagePathProblem(path)
    if (problem) err(`pages の「${name}」: ${problem}`)
    else out[name] = path as string
  }
  return host && host === raw.host ? { host, objects: out } : undefined
}

/**
 * The outside page of one object, or null: the declared host is one of the service's web hosts (https), the object
 * has a page, and the ids have an outside id's shape.
 */
export function outsidePageUrl(pages: PluginPages | undefined, webHosts: readonly string[], object: string, accountId: string | null, externalId: string): string | null {
  if (!pages || !webHosts.includes(pages.host) || !Object.prototype.hasOwnProperty.call(pages.objects, object)) return null
  const path = pages.objects[object]
  if (pagePathProblem(path) !== null || !EXTERNAL_ID_RE.test(externalId)) return null
  if (path.includes('{account}') && (accountId === null || !EXTERNAL_ID_RE.test(accountId))) return null
  // Both ids are outside ids' characters only, the path fixed characters: nothing put in can leave the path.
  return `https://${pages.host}${path.replace('{id}', externalId).replace('{account}', accountId ?? '')}`
}
