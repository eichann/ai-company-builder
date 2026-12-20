/**
 * `approvals.request`: an approval request for an operation the caller's declaration lets this entrance ask for
 * (its `via` lists it). Never runs the operation: approving and sending are the core's cards. `input` is the
 * operation's body. Answer (202) `{ outcome: 'approval-requested', approval, existing }`.
 */
import { z } from 'zod'
import { operation, refused } from './operation'

export default operation({
  name: 'approvals.request',
  kind: 'approval-request',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string().nullable().optional(), operation: z.string(), input: z.record(z.string(), z.unknown()).optional() }).strict(),
  output: { status: 202, shape: "{ outcome: 'approval-requested', approval, existing }" },
  run: (tools, { recordId, operation, input }) => {
    if (!tools.declares(operation)) return refused()
    let target: string | null = null
    if (recordId !== null && recordId !== undefined) {
      const detail = tools.record(recordId)
      if (!detail) return refused()
      target = detail.record.id
    }
    return tools.request(target, operation, input ?? {})
  },
})
