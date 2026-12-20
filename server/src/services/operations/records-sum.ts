/**
 * `records.sum`: the total of a handed number field (`field`; a money field in whole yen) over the records of one
 * handed type the caller reads now, grouped by a handed field (`by`) when given. An empty field is not counted. More
 * than the server reads in one answer, or a money total it cannot hold exactly: `{ tooMany: true }`.
 */
import { z } from 'zod'
import { operation } from './operation'

const any = z.unknown().optional()

export default operation({
  name: 'records.sum',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ type: z.string(), field: z.string(), by: z.string().optional(), state: any, fields: any }).strict(),
  output: { status: 200, shape: '{ total, count, groups? } | { tooMany: true }' },
  run: (tools, input) => tools.sum(input),
})
