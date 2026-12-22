/**
 * `records.ok_status`: where a request the caller made from this plugin's screen stands now (`pending`, `approved`,
 * `sent_back`, `stale`, `failed`, `withdrawn`) — its state alone. Any other request is the one refusal.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.ok_status',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ approvalId: z.string() }).strict(),
  output: { status: 200, shape: '{ state }' },
  run: (tools, { approvalId }) => tools.approvalState(approvalId),
})
