/**
 * `compute.into`: the answer of a 業務の関数 on its way into a record the member's AI writes (inside the server only:
 * routes/record-ai-computed.ts). The AI names which value of the answer goes into which field and never writes it there; the
 * answer is computed again, compared with the one the AI was given, and held in that write's own transaction.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'compute.into',
  source: 'compute',
  kind: 'compute',
  surfaces: ['aiRecords'],
  aiGate: 'compute',
  input: z.object({
    name: z.string(), input: z.record(z.string(), z.unknown()).optional(), answer: z.record(z.string(), z.unknown()),
    fields: z.record(z.string(), z.string()), op: z.enum(['act', 'create']),
  }).strict(),
  output: { status: 200, shape: 'ComputedInto' },
  run: (tools, input) => tools.into(input),
})
