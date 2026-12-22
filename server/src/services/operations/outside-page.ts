/** `outside.page`: the outside service's own page of a record the screen reads (the app opens it in the browser). */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'outside.page',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string().max(100) }).strict(),
  output: { status: 200, shape: '{ url: string }' },
  run: (tools, { recordId }) => tools.page(recordId),
})
