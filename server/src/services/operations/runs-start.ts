/**
 * `runs.start`: start the screen's own plugin's `start: person` step on a record of the scope (run contract
 * shared/core/run-events.ts `RUN_OPS`). The person's app calls it for the screen and opens the consultation itself;
 * the answer is the app's (the step's label, procedure and pin), which it turns into `{ runId, reused }` for the screen.
 * `requestId` is the app's to keep one run per press.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'runs.start',
  source: 'runs',
  kind: 'declared-action',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string(), step: z.string(), requestId: z.string() }).strict(),
  output: { status: 200, shape: '{ step, pin }' },
  run: (tools, { recordId, step }) => tools.start(recordId, step),
})
