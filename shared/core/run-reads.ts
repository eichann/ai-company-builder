/**
 * What a run's AI read, as far as the server can say (`run_reading`, services/run-waits.ts): a question goes to a
 * colleague without its person's press only when **everything the run read is known, and the colleague reads it too**
 * (owner decision 2026-12-26). So this is a list of what is known, never of what is dangerous:
 *
 * - `TRACED_ANSWERS` names the routes whose answer the server can tell apart into records. A route that is not here —
 *   a new one, a connected service, a mailbox, Drive — is not traced, and neither is an answer of a listed route in a
 *   shape this file does not know (another key, a linked file, a reduced view).
 * - What the AI did on the PC (files, the web, another service's tools) the server cannot see at all: the app says how
 *   many calls went elsewhere (`onlyHere`), and saying nothing counts as elsewhere.
 *
 * Pure (shared/core): imports only types.
 */
import type { AiRouteId } from './ai-turn-routes'

/** The records an answer shows. `whole`: they are all it shows; false: there is more the server cannot name. */
export interface TracedAnswer { ids: string[]; whole: boolean }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const onlyKeys = (v: Obj, keys: readonly string[]) => Object.keys(v).every(k => keys.includes(k))

/** A record's summary as every reader of the record gets it: another key (a reduced view, one person's own) is not known. */
const SUMMARY_KEYS = ['id', 'type', 'typeVersion', 'title', 'summary', 'path', 'state', 'fields', 'version', 'updatedAt',
  'fromOldConnection', 'notice', 'exceptionNotice', 'proposalNotice', 'personal', 'membersOnly']

function summaries(items: readonly unknown[], whole: boolean): TracedAnswer {
  const ids: string[] = []
  for (const v of items) {
    if (isObj(v) && typeof v.id === 'string') ids.push(v.id)
    whole &&= isObj(v) && typeof v.id === 'string' && onlyKeys(v, SUMMARY_KEYS)
  }
  return { ids, whole }
}

const TRACED_ANSWERS: Partial<Record<AiRouteId, (data: Obj) => TracedAnswer>> = {
  // The company's own words for its records: every member's app gets the same (GET /record-types). No record is in it.
  'GET /types': data => ({ ids: [], whole: onlyKeys(data, ['types', 'features', 'onlyWhenAsked', 'retiredTypes', 'meetingFindings']) }),
  'GET /item/:recordId': (data) => {
    const links = Array.isArray(data.links) ? data.links as unknown[] : null
    // A link that shows a file is not known: its path may name a folder others cannot see.
    const known = onlyKeys(data, ['people', 'record', 'links', 'linksMore', 'privateFolder', 'decisionChecks', 'outsideReadAt'])
      && links !== null && links.every(l => isObj(l) && onlyKeys(l, ['name', 'direction', 'record']))
    return summaries([data.record, ...(links ?? []).map(l => (isObj(l) ? l.record : null))], known)
  },
  'POST /query': data => summaries(Array.isArray(data.records) ? data.records : [], onlyKeys(data, ['people', 'total', 'records', 'more']) && Array.isArray(data.records)),
}

/** Whether an answer of this route may be told apart into records: only then is its body worth reading. */
export const isTracedRoute = (route: string): route is AiRouteId => Object.prototype.hasOwnProperty.call(TRACED_ANSWERS, route)

/** What a successful answer of an AI route shows; `whole` false when the route or the answer's shape is not known here. */
export function recordsInAnswer(route: string, body: unknown): TracedAnswer {
  const of = isTracedRoute(route) ? TRACED_ANSWERS[route] : undefined
  if (!of || !isObj(body) || !isObj(body.data)) return { ids: [], whole: false }
  const found = of(body.data)
  return { ids: [...new Set(found.ids)], whole: found.whole && onlyKeys(body, ['success', 'data']) }
}

/** A refusal that says only why (its words and code): it shows no record. Anything more is not known. */
export function saysOnlyWhy(body: unknown): boolean {
  return isObj(body) && onlyKeys(body, ['error', 'code'])
}

/**
 * What the app says of the turn's calls that never reached this server: `{ elsewhere: <how many> }`. Only a plain 0 says
 * there were none; an app that says nothing, or something else, has not said it.
 */
export function onlyHere(reads: unknown): boolean {
  return isObj(reads) && onlyKeys(reads, ['elsewhere']) && reads.elsewhere === 0
}
