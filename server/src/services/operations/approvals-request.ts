/**
 * `approvals.request`: an approval request for an operation the caller's declaration lets this entrance ask for
 * (its `via` lists it). Never runs the operation: approving and sending are the core's cards. `input` is the
 * operation's body. Answer (202) `{ outcome: 'approval-requested', approval, existing }`.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'approvals.request',
  source: 'records',
  kind: 'approval-request',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string().nullable().optional(), operation: z.string(), input: z.record(z.string(), z.unknown()).optional(), computed: z.unknown().optional() }).strict(),
  output: { status: 202, shape: "{ outcome: 'approval-requested', approval, existing }" },
  run: (tools, { recordId, operation, input, computed }) => tools.request(recordId ?? null, operation, input ?? {}, computed),
})
