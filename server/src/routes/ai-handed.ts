/**
 * What an answer of an AI route hands to the member's AI, by number only: records (a meeting, a mail and a request are
 * records), Drive files, or 'unnamed' — text from outside that names no record. Kept per consultation by the token's guard
 * (`services/record-ai-tokens.ts` `noteHanded`) to be counted (`cli/handed-counts.ts`); nothing is refused by it.
 *
 * `HANDS` says it for every route of `AI_ROUTES`, so a new route does not compile until it does. Not seen here: what a
 * refusal says, and what the AI reads by other doors (`NOT_KEPT` in the count).
 */
import type { Context } from 'hono'
import type { AiRouteId } from '../../shared/core/ai-turn-routes'
import type { Handed } from '../ports/records'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
/** The string `key` of each element of the list `v`. */
const each = (v: unknown, key: string): string[] => (Array.isArray(v) ? v : []).flatMap(x => (isObj(x) && typeof x[key] === 'string' ? [x[key]] : []))

interface Hands {
  /** The record its path names. */
  path?: true
  /** Lines of a list in the answer's data: seen as a row, not opened. */
  listed?: (data: Obj) => string[]
  /** Records whose text the answer's data carries beside the path's. */
  opened?: (data: Obj) => string[]
  /** The Drive file the request's body names. */
  file?: true
  /** Text with no record that says who reads it (from outside, mostly). */
  unnamed?: true
}
const NOTHING: Hands = {}
const PATH: Hands = { path: true }
const OUTSIDE: Hands = { unnamed: true }
const ROWS: Hands = { listed: d => each(d.records, 'id') }

export const HANDS: Readonly<Record<AiRouteId, Hands>> = {
  'GET /types': NOTHING, 'GET /my-turn': ROWS, 'GET /ai-turn': ROWS, 'POST /query': ROWS,
  // The linked records come with their title, summary, state and assignee: as much as a list's row.
  'GET /item/:recordId': {
    path: true, listed: d => (Array.isArray(d.links) ? d.links : []).flatMap(l => (isObj(l) ? each([l.record], 'id') : [])),
    opened: d => (isObj(d.meetingFindings) ? each(d.meetingFindings.meetings, 'meetingId') : []),
  },
  'GET /item/:recordId/history': PATH, 'POST /item': NOTHING, 'POST /item/:recordId/actions/:action': PATH, 'POST /item/:recordId/undo': PATH,
  'POST /item/:recordId/file-links': PATH, 'POST /item/:recordId/file-links/remove': PATH,
  'POST /decisions': NOTHING,
  'GET /minutes/:recordId/text': PATH, 'POST /minutes/:recordId/finish': PATH, 'POST /minutes/:recordId/bundle': PATH,
  'GET /plugins': NOTHING, 'POST /plugins/:pluginId/records/:recordId/operations/:operation': { path: true, unnamed: true },
  'POST /plugins/:pluginId/calls/:call': OUTSIDE, 'POST /plugins/:pluginId/ops/:op': OUTSIDE,
  'POST /plugins/:pluginId/create/:operation': NOTHING, 'GET /plugins/:pluginId/operations/:operationId': OUTSIDE,
  'GET /approvals': { listed: d => each(d.approvals, 'id') }, 'GET /approvals/:approvalId': PATH,
  'POST /outbound-recipients': OUTSIDE, 'POST /outbound': NOTHING, 'GET /outbound/:messageId': PATH, 'PUT /outbound/:messageId': PATH,
  'POST /outbound/:messageId/attachments': PATH, 'DELETE /outbound/:messageId/attachments/:sha256': PATH,
  // The whole thread, read with the member's own permission: more than the record it is asked by.
  'GET /threads/:recordId': { path: true, unnamed: true },
  'POST /outside-works/:workId/read': OUTSIDE, 'POST /outside-works/:workId/context/:name': OUTSIDE, 'POST /outside-works/:workId/write': NOTHING,
  'GET /identities/records/:recordId': PATH, 'POST /identities/proposals': NOTHING,
  'GET /inbox/items/:recordId': PATH, 'POST /inbox/items/:recordId/judgement': PATH, 'POST /inbox/items/:recordId/reply-check': PATH,
  'GET /inbox/reply-context/:recordId': { path: true, opened: d => each(d.items, 'ref') },
  'GET /calendar/busy': OUTSIDE, 'GET /arrival': { opened: d => each([d], 'recordId'), unnamed: true },
  'GET /google/drive/status': NOTHING, 'POST /google/drive/read': { file: true }, 'POST /google/drive/put': NOTHING, 'GET /google/drive/puts/:putId': NOTHING,
  // 「仕事の説明」 is no record: who reads it is its own rule, not asked by the count.
  'POST /work-stories': NOTHING, 'GET /work-stories/:storyId': OUTSIDE, 'GET /work-stories/:storyId/versions/:version': OUTSIDE,
  'PUT /work-stories/:storyId/draft': NOTHING,
  'GET /job-proposals-ai/places': NOTHING, 'POST /job-proposals-ai/candidates': NOTHING,
}

/**
 * What an answer hands, read from a copy of it made at once (nothing is awaited before the copy).
 * An answer that cannot be read as its route promises is 'unnamed', never nothing.
 */
export async function handedBy(c: Context, [route, params]: readonly [string, Record<string, string>]): Promise<Handed[]> {
  const hands = (HANDS as Record<string, Hands | undefined>)[route] ?? OUTSIDE
  const out: Handed[] = []
  const unnamed = () => { out.push({ kind: 'unnamed', ref: '', how: 'opened' }) }
  if (hands.unnamed) unnamed()
  if (hands.path) for (const ref of [params.recordId ?? params.approvalId ?? params.messageId]) if (ref) out.push({ kind: 'record', ref, how: 'opened' })
  if (hands.file) {
    const body: unknown = c.get('body')
    if (isObj(body) && typeof body.fileId === 'string') out.push({ kind: 'file', ref: body.fileId, how: 'opened' })
    else unnamed()
  }
  if (hands.listed || hands.opened) {
    const answer: unknown = await c.res.clone().json().catch(() => null)
    const data = isObj(answer) && isObj(answer.data) ? answer.data : null
    if (!data) unnamed()
    else {
      for (const ref of hands.listed?.(data) ?? []) out.push({ kind: 'record', ref, how: 'listed' })
      for (const ref of hands.opened?.(data) ?? []) out.push({ kind: 'record', ref, how: 'opened' })
    }
  }
  return out
}
