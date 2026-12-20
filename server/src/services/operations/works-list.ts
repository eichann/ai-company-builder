/** `works.list`: the caller's 任せた仕事 (`mine`) or those they check (`check`), as the one-liners of §3.1. Reads only. */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'works.list',
  source: 'works',
  kind: 'read',
  surfaces: ['phone'],
  input: z.object({ view: z.enum(['mine', 'check']).optional() }).strict(),
  output: { status: 200, shape: 'WorkListAnswer' },
  run: (tools, { view }) => tools.list(view ?? 'mine'),
})
