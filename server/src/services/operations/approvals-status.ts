/**
 * `approvals.status`: how the approval requests about a record stand — of the plugin's operations, and the OKs its screen
 * asked for the record's own actions (`records.request_ok`) — each one the caller
 * may read — with the names of those it waits for, and of each declared role's holders who read the record (a screen
 * cannot name a role's holders otherwise). Read only:
 * approving and sending stay the core's cards, on the person's own screen.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'approvals.status',
  source: 'approvals',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string() }).strict(),
  output: { status: 200, shape: '{ approvals: ApprovalStatusLine[], approvers: { [role]: name[] } }' },
  run: (tools, { recordId }) => tools.onRecord(recordId),
})
