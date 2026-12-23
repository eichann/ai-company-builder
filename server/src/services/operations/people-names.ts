/**
 * `people.names`: the display names of the member ids given that are in a handed person field of a record the caller
 * reads now (of a handed type) — never a member list: an id of no such record gets no name. Answer `{ people }`.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'people.names',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ ids: z.array(z.string()).min(1).max(200) }).strict(),
  output: { status: 200, shape: '{ people: { [id]: name } }' },
  run: (tools, { ids }) => tools.names(ids),
})
