/**
 * `records.made_files`: what this plugin's step made for a record of the scope — the files the newest preparation (open or done)
 * of a run of its step links, in the caller's own `.personal/` (係 C3). Paths only: the app reads them on the member's
 * PC (the server never holds their contents).
 */
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { operation } from './operation'

export default operation({
  name: 'records.made_files',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string().regex(RECORD_ID_RE) }).strict(),
  output: { status: 200, shape: '{ files: [{ path }] }' },
  run: (tools, { recordId }) => tools.madeFiles(recordId),
})
