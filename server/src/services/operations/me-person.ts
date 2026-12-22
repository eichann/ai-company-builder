/** `me.person`: who is looking — their own id and name — so a screen can put the person's own work first. */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'me.person',
  source: 'people',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({}).strict(),
  output: { status: 200, shape: '{ id, name }' },
  run: tools => tools.me(),
})
