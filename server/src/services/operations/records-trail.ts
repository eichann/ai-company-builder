/**
 * `records.trail`: a record of the scope's own 経緯 for its screen — which handed field (or the state) changed, from
 * what to what, when and by whom — so a screen shows 「前 → 後」, offers to put a value back and lists what the AI did
 * on a plugin in ACB alone (`records.history` tells only of writes to an outside system).
 */
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { operation } from './operation'

export default operation({
  name: 'records.trail',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string().regex(RECORD_ID_RE) }).strict(),
  output: {
    status: 200,
    shape: '{ entries: Array<{ version, at, action, by: person | plugin | ai | run | system | outside, byName: string | null, changes: Array<{ field, before, after }>, note: string | null, from: string[] }>, more }',
  },
  run: (tools, { recordId }) => tools.trail(recordId),
})
