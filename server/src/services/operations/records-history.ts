/** `records.history`: the plugin's writes to the outside system on a record of the scope — where, when, how it ended. */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.history',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string() }).strict(),
  output: {
    status: 200,
    shape: '{ entries: Array<{ id, at, operation, by, byName: string | null, fields: string[], changes: Array<{ field, before, after }>, note: string | null, from: string[], targets: [outside, acb], undoable }>, sheets: Array<{ label, status }> }',
  },
  run: (tools, { recordId }) => tools.history(recordId),
})
