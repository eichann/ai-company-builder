/**
 * `records.act`: an action whose record type says `via: [… plugin …]` (the engine checks `via`, one rule for every
 * caller). No attached files: the bridge opens no files. Answer `{ record, entry }`.
 */
import { z } from 'zod'
import { operation } from './operation'

const any = z.unknown().optional()

export default operation({
  name: 'records.act',
  source: 'records',
  kind: 'declared-action',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string(), action: z.string(), expectedVersion: any, note: any, args: any, links: any, decision: any, computed: any }).strict(),
  output: { status: 200, shape: '{ record, entry }' },
  run: (tools, { recordId, action, ...body }) => tools.act(recordId, action, body),
})
