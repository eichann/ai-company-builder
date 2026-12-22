/**
 * `records.correct`: 「その場で直す」 from a plugin's screen — the plugin's update operation (its `via` lists `plugin`)
 * on fields the screen is handed, at the version it saw. Run now only when every field is automatic; otherwise
 * `APPROVAL_REQUIRED` (the screen asks with `approvals.request`), and a version moved on is `VERSION_CONFLICT`.
 * Written outside first, then in ACB, with every check of a person's run. Answer `{ operation, record }`: the
 * operation's id and state (for ［元に戻す］) and the record's version — never the values before.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.correct',
  source: 'records',
  kind: 'outside-write',
  surfaces: ['bridge'],
  input: z.object({
    recordId: z.string(), operation: z.string(), expectedVersion: z.number().int().nonnegative(),
    fields: z.record(z.string(), z.unknown()).refine(f => Object.keys(f).length > 0 && Object.keys(f).length <= 30),
  }).strict(),
  output: { status: 200, shape: '{ operation: { id, state, undoable } | null, record: { id, version } }' },
  run: (tools, { recordId, operation, expectedVersion, fields }) => tools.correct(recordId, operation, { expectedVersion, fields }),
})
