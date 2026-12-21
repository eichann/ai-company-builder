/**
 * `calendar.others`: the calendars on the caller's own list (「見る予定」) in [from, to), each read now with the caller's
 * own permission — only what the calendar service shows them now; a calendar it does not is left out, its name too
 * (`notShown` counts it). Titles only where the service shows details; never a description, a guest or a link.
 * Answer CalendarOthersView.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'calendar.others',
  source: 'calendar',
  kind: 'read',
  surfaces: ['phone'],
  input: z.object({ from: z.string().max(40), to: z.string().max(40) }).strict(),
  output: { status: 200, shape: 'CalendarOthersView' },
  run: (tools, body) => tools.others(body),
})
