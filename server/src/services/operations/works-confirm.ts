/** `works.confirm`: ［任せる］ on a draft, at the version shown (the place may be chosen again). The requester only. */
import { z } from 'zod'
import { WORK_PLACES } from '../../../shared/core/works'
import { operation } from './operation'

export default operation({
  name: 'works.confirm',
  source: 'works',
  kind: 'declared-action',
  press: 'person',
  surfaces: ['phone'],
  input: z.object({ workId: z.string().max(40), version: z.number().int().min(1), place: z.enum(WORK_PLACES).optional() }).strict(),
  output: { status: 200, shape: 'WorkView' },
  run: (tools, { workId, version, place }) => tools.confirm(workId, { version, ...(place ? { place } : {}) }),
})
