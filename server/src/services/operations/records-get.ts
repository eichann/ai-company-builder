/** `records.get`: one record of the scope, with only its links to records of the scope's types (no file links). */
import { z } from 'zod'
import { ok, operation, refused } from './operation'

export default operation({
  name: 'records.get',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string() }).strict(),
  output: { status: 200, shape: 'RecordDetail' },
  run: (tools, { recordId }) => {
    const detail = tools.record(recordId)
    if (!detail) return refused()
    const links = detail.links.filter(l => 'record' in l && l.record !== undefined && tools.inScope(l.record.type))
    return ok({ record: detail.record, links })
  },
})
