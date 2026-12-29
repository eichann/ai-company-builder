// 「画面に出す物」 as the server would answer it, for the preview pages (tests/*-ui.tsx). The server's own judgement
// (shared/core/record-switches.ts) makes `show` / `runs`, so a page never works it out by itself.
//   ?records=default            a member who never chose (everything on)
//   ?records=tasks:off,meetings:hidden   the member's choices
//   ?records=old                an older server (no such path: `unsupported`)
//   absent                      the page has no such API at all
// Each change is kept on the window (`__recordSwitchSet`).
import { companyDefaultOf, parseRecordSwitchSet, recordSwitchAnswer, RECORD_SWITCHES, type RecordSwitch, type RecordSwitchValue } from '../../../../shared/core/record-switches'
import type { MyRecordSwitches } from '../../../../shared/types/record-switches'

export function recordSwitchesApi(params: URLSearchParams): Record<string, unknown> {
  const asked = params.get('records')
  if (!asked) return {}
  if (asked === 'old') {
    const old = async () => ({ success: false, offline: false, code: 'NOT_FOUND', error: 'old', unsupported: true })
    return { getRecordSwitches: old, setRecordSwitch: old }
  }
  const member: Partial<Record<RecordSwitch, RecordSwitchValue>> = asked === 'default' ? {} : parseRecordSwitchSet(Object.fromEntries(asked.split(',').map(p => p.split(':'))))
  const answer = (): { success: true; switches: MyRecordSwitches } => ({
    success: true,
    switches: { switches: Object.fromEntries(RECORD_SWITCHES.map(w => [w, { ...recordSwitchAnswer({}, member, w), chosen: member[w] ?? null, companyDefault: companyDefaultOf({}, w) }])) as MyRecordSwitches['switches'] },
  })
  return {
    getRecordSwitches: async () => answer(),
    setRecordSwitch: async (_companyId: string, which: RecordSwitch, value: RecordSwitchValue) => {
      ;((window as unknown as { __recordSwitchSet: string[] }).__recordSwitchSet ??= []).push(`${which}:${value}`)
      member[which] = value
      return answer()
    },
  }
}
