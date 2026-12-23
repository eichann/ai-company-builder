/**
 * `records.mails`: the member's own mails about a record of the scope — the drafts their AI made and the ones sent, never
 * one thrown away — as a screen shows them (v3 段15). Only to a plugin one of whose steps drafts mail. Sending is never
 * the screen's: `ui.open_mail` opens ACB's own window, where the member presses.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'records.mails',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({ recordId: z.string() }).strict(),
  output: { status: 200, shape: 'ScreenMails' },
  run: (tools, { recordId }) => tools.mails(recordId),
})
