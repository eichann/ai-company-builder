/**
 * `runs.list`: the person's own runs of the screen's own plugin's steps on a record of the scope (their consultations
 * bound to those steps), newest first. The person's app answers the screen with those it holds, and asks this again
 * before it hands a run's events or takes an answer (the screen may no longer see the record).
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'runs.list',
  source: 'runs',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string() }).strict(),
  output: { status: 200, shape: '{ runs }' },
  run: (tools, { recordId }) => tools.list(recordId),
})
