/**
 * `records.count`: how many records of one handed type the caller reads now, grouped by a handed field (`by`) when
 * given — counted from the handed fields of the readable records only (shared/core/record-aggregates.ts). More than
 * the server reads in one answer: `{ tooMany: true }`, never a partial count.
 */
import { z } from 'zod'
import { operation } from './operation'

const any = z.unknown().optional()

export default operation({
  name: 'records.count',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ type: z.string(), by: z.string().optional(), state: any, fields: any }).strict(),
  output: { status: 200, shape: '{ total, groups? } | { tooMany: true }' },
  run: (tools, input) => tools.count(input),
})
