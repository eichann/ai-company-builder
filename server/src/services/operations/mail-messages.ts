/**
 * `mail.messages`: the member's own mail (received and sent) with the counterparts of a record they read, over the last
 * `days` days — header facts only, newest first (design 「共通の口」 12/22 §4-2). The member's AI; a step's run only
 * when its step declares メールを読む.
 */
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { operation } from './operation'

export default operation({
  name: 'mail.messages',
  source: 'mail',
  kind: 'read',
  surfaces: ['ai'],
  role: 'mail.read',
  input: z.object({
    recordId: z.string().regex(RECORD_ID_RE),
    days: z.number().int().min(1).max(90) /* mail-tools.ts MAIL_DAYS_MAX */,
    cursor: z.string().min(1).max(2000).optional(),
  }).strict(),
  output: { status: 200, shape: 'DoorMailMessages' },
  run: (tools, input) => tools.messages(input),
})
