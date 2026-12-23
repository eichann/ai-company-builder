/**
 * `records.request_ok`: an OK asked for an action on a record of the scope (its type's rule needs the OK of
 * `ok_by`: shared/core/type-rules.ts), from the screen of the plugin owning the type. Never writes the record: the one
 * the rule names approves on ACB's own card, and the action then runs once, as the caller. `input` is the action's body
 * (`{ expectedVersion, args?, note? }`). Answer (202) `{ outcome: 'approval-requested', approval, existing }`.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.request_ok',
  source: 'records',
  kind: 'approval-request',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string(), action: z.string(), input: z.record(z.string(), z.unknown()) }).strict(),
  output: { status: 202, shape: "{ outcome: 'approval-requested', approval, existing }" },
  run: (tools, { recordId, action, input }) => tools.requestAction(recordId, action, input),
})
