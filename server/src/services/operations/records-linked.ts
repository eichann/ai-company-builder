/**
 * `records.linked`: the headings of what is linked to a record of the scope (meetings, mails, tasks, decisions…) —
 * kind, title, when it last changed, state — each a record the caller reads now; never a field. The content opens in
 * ACB (`ui.open`). With `hands.bridge` written, only the handed types. `more`: more may be linked than are listed.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.linked',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string() }).strict(),
  output: { status: 200, shape: '{ items: LinkedHeading[], more }' },
  run: (tools, { recordId }) => tools.linked(recordId),
})
