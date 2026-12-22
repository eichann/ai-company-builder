/** `works.stop`: ［止める］ — the requester stops a work for good, wherever it runs (never resumed). */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'works.stop',
  source: 'works',
  kind: 'declared-action',
  press: 'person',
  surfaces: ['phone'],
  input: z.object({ workId: z.string().max(40) }).strict(),
  output: { status: 200, shape: 'WorkView' },
  run: (tools, { workId }) => tools.stop(workId),
})
