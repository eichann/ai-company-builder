/**
 * `records.create`: a record of a handed type, made exactly as the plugin declares it (`hands.bridge.<type>.create`:
 * the fields it may fill, the links it may set, where it goes, the state it starts in) — never a free insert. Made as
 * the caller, through the core's create (its place, audience and value rules). `requestId` is the screen's own id of
 * this create: the same id again answers the record it made (`reused: true`). Answer `{ record, reused? }`.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.create',
  source: 'records',
  kind: 'declared-action',
  surfaces: ['bridge'],
  input: z.object({
    type: z.string(), title: z.string(), requestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    fields: z.record(z.string(), z.unknown()).optional(), links: z.record(z.string(), z.unknown()).optional(), folder: z.string().optional(),
    computed: z.unknown().optional(),
  }).strict(),
  output: { status: 200, shape: '{ record, reused? }' },
  run: (tools, input) => tools.create(input),
})
