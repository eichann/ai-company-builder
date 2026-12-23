/** `works.drop`: ［やめる］ on a draft (never handed over). The requester only. */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'works.drop',
  source: 'works',
  kind: 'declared-action',
  press: 'person',
  surfaces: ['phone'],
  input: z.object({ workId: z.string().max(40), version: z.number().int().min(1) }).strict(),
  output: { status: 200, shape: 'WorkView' },
  run: (tools, { workId, version }) => tools.drop(workId, { version }),
})
