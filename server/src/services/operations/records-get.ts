/** `records.get`: one record of the scope, with only its links to records of the scope's types (no file links). */
import { z } from 'zod'
import { ok, operation, refused } from './operation'

export default operation({
  name: 'records.get',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string() }).strict(),
  output: { status: 200, shape: 'RecordDetail' },
  run: (tools, { recordId }) => {
    const detail = tools.record(recordId)
    return detail ? ok(detail) : refused()
  },
})
