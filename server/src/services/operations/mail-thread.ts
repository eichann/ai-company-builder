/**
 * `mail.thread`: one conversation of the member's own mailbox, its messages with the counterparts of a record they read
 * in From, To or Cc, with their text (design 「共通の口」 12/22 §4-2). The member's AI; a step's run only when its step
 * declares メールを読む.
 */
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { operation } from './operation'

export default operation({
  name: 'mail.thread',
  source: 'mail',
  kind: 'read',
  surfaces: ['ai'],
  role: 'mail.read',
  input: z.object({ recordId: z.string().regex(RECORD_ID_RE), threadId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/) }).strict(),
  output: { status: 200, shape: 'DoorMailThread' },
  run: (tools, input) => tools.thread(input),
})
