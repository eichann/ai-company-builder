/**
 * `records.ok_needed`: whose OK an action on a record would need, asked before it is written (design 「段12・13」,
 * 係 D の案 b). The type's rules (`ok_by`) are evaluated by the server on the write as it would be made — nothing is
 * written, nothing is asked of anyone — so a screen never copies a threshold (割引 15%) into its own code. Only rules
 * whose fields the screen is handed are named; `more` says a rule it cannot see would need one too.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.ok_needed',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string(), action: z.string(), input: z.record(z.string(), z.unknown()) }).strict(),
  output: { status: 200, shape: '{ oks: [{ rule, label, say }], more }' },
  run: (tools, { recordId, action, input }) => tools.okNeeded(recordId, action, input),
})
