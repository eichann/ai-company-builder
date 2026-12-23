/**
 * `records.undo`: ［元に戻す］ on a plugin's screen — an applied change the screen made with `records.correct` (its
 * operation id), written back to the values before, only while none of its fields (nor the record's state) changed since (else
 * `CHANGED_SINCE`; another field changed since is no reason)
 * and the outside still holds what ACB wrote (else `CHANGED_OUTSIDE`). The core's undo: a new write, checked as one.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.undo',
  source: 'records',
  kind: 'outside-write',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string(), operationId: z.string() }).strict(),
  output: { status: 200, shape: '{ operation: { id, state, undoable } | null, record: { id, version } }' },
  run: (tools, { recordId, operationId }) => tools.undo(recordId, operationId),
})
