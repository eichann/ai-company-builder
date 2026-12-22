/** `changes.since`: which records of a handed type changed since the screen last asked (ids and versions, no content). */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'changes.since',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ type: z.string(), cursor: z.string().max(100).optional() }).strict(),
  output: { status: 200, shape: '{ changed: Array<{ id, type, version }>, cursor: string, more: boolean }' },
  run: (tools, body) => tools.changes(body),
})
