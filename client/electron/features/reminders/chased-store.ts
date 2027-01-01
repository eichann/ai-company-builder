// Where 「which application is chased」 is kept: the one place that knows. No record type or field is added for it. The
// reminder itself holds the site and the number (`site`, `subject`), for its owner alone, and it hangs on an ordinary
// owner-only やること. To store it elsewhere, replace this file.
//
// The server decides that one person has one reminder of one application (`same_thing`). What is asked here first only
// keeps a second やること from being made; presses on two devices at the very same moment may still leave one unused.
import { REMINDER_REFUSALS } from '../../../../shared/core/entrusted-reminders'
import type { RecordDetail } from '../../../../shared/types/records'
import type { Answered, RemindersHttp } from './api'

export interface ChasedStore {
  /** The record one application's new reminder hangs on. `already`: one of this application is in force. */
  keep(companyId: string, of: { title: string; number: string; site: string }): Promise<Answered<{ recordId: string } | { already: true }>>
  /** The record kept for it is gone (the member deleted it): the next press makes another. */
  forget(companyId: string, of: { number: string; site: string }): void
}

export function chasedInReminders(http: Pick<RemindersHttp, 'list' | 'createTask'>, userId: () => string | null): ChasedStore {
  /** The やること of an application, taken before anything is awaited: presses at once, or one again, get the same one. */
  const made = new Map<string, Promise<Answered<unknown>>>()
  const keyOf = (me: string | null, companyId: string, site: string, number: string) => `${me}\0${companyId}\0${site}\0${number}`
  return {
    forget: (companyId, { number, site }) => { made.delete(keyOf(userId(), companyId, site, number)) },
    async keep(companyId, { title, number, site }) {
      const me = userId()
      const own = await http.list(companyId)
      if (!me || !own.ok) return { ok: false, code: null, say: me ? REMINDER_REFUSALS.cannot_check : null }
      if (own.value.some(r => r.endedAt === null && r.subject === number && r.content?.site === site)) return { ok: true, value: { already: true } }
      const key = keyOf(me, companyId, site, number)
      let making = made.get(key)
      if (!making) made.set(key, making = http.createTask(companyId, { type: 'task', title, personal: true, fields: { assignee: me } }))
      const row = await making as Answered<Pick<RecordDetail, 'record'>>
      if (!row.ok) { made.delete(key); return row }
      return { ok: true, value: { recordId: row.value.record.id } }
    },
  }
}
