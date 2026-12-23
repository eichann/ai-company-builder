/**
 * `records.undo`: ［元に戻す］ on a plugin's screen — an applied change the screen made with `records.correct` (its
 * operation id), written back to the values before, only while none of its fields (nor the record's state) changed since (else
 * `CHANGED_SINCE`; another field changed since is no reason)
 * and the outside still holds what ACB wrote (else `CHANGED_OUTSIDE`). The core's undo: a new write, checked as one.
 * `fields`: only these fields of it (the screen's ［元に戻す］ on one field), each judged by itself; a field sharing one
 * outside property with another of the operation goes back with it or not at all (`FIELDS_TOGETHER`). Absent: all.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.undo',
  source: 'records',
  kind: 'outside-write',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string(), operationId: z.string(), fields: z.array(z.string()).min(1).max(50).optional() }).strict(),
  output: { status: 200, shape: '{ operation: { id, state, undoable } | null, record: { id, version } }' },
  run: (tools, { recordId, operationId, fields }) => tools.undo(recordId, operationId, fields),
})
