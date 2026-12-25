/**
 * `compute.run`: the answer of one of the plugin's 業務の関数 (`compute` in plugin.yaml) — a table or a pure function
 * — on the caller's values and, for a function, the records of its `reads` the caller reads now, with only the fields
 * handed to the entrance (the member's AI reads what the plugin's screen would). Writes nothing. Answer `{ answer }`,
 * exactly the declared output.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'compute.run',
  source: 'compute',
  kind: 'compute',
  surfaces: ['bridge', 'ai'],
  aiGate: 'compute',
  input: z.object({ name: z.string(), input: z.record(z.string(), z.unknown()).optional() }).strict(),
  output: { status: 200, shape: '{ answer }' },
  run: (tools, input) => tools.run(input),
})
