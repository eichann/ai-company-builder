/** `records.query`: records of the scope's types, through the core's query (its read filters, as the caller). */
import { z } from 'zod'
import { operation, refused } from './operation'

const any = z.unknown().optional()

export default operation({
  name: 'records.query',
  kind: 'read',
  surfaces: ['bridge'],
  // No `implements`, no file links, no old connections.
  input: z.object({ type: z.string(), state: any, fields: any, linkedTo: any, link: any, sort: any, text: any, limit: any, offset: any, countOnly: any }).strict(),
  output: { status: 200, shape: 'RecordQueryResult' },
  run: (tools, input) => (tools.inScope(input.type) ? tools.query(input) : refused()),
})
