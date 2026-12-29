// 設定 → 画面に出す物 (design 「左レールと記録のオンオフ」 2026-12-11 §4, §4-2): the member's own choice, per kind of record, of
// what their screen shows. 会議 has a third value, 画面に出さずに読む (`hidden`), said as it is. A kind the company does not
// use (「使う機能」) is not offered. The server decides and answers `show` / `runs`; this only shows and asks.
import { SpinnerGap } from '@phosphor-icons/react'
import { Callout, Card, SectionHeader, Switch } from '../../../shared/ui/primitives'
import { RECORD_SWITCHES, REQUIRED_WORK_NOTE } from '../../../../../shared/core/record-switches'
import type { CompanyFeatures } from '../../../../../shared/core/features'
import {
  MEETINGS_HIDDEN_TEXT, MEETINGS_OFF_TEXT, RECORD_SWITCH_FEATURE, RECORD_SWITCH_NAMES, RECORD_SWITCHES_UNSUPPORTED_TEXT,
  type RecordSwitch, type RecordSwitchValue,
} from '../../../../shared/record-switches'
import { CALM } from '../../../../shared/thing-words'
import { useRecordSwitches } from '../hooks/useRecordSwitches'

/** What turning each off leaves out of the member's screen (design §4's table, in the member's words). */
const WHAT: Record<RecordSwitch, string> = {
  tasks: '左の「やること」と、自分で作ったものの知らせ。人から頼まれたものは、受け箱の「決めること」に期限つきで届きます。',
  meetings: '左の「会議の記録」、今日の予定、議事録の知らせ。',
  messages: '「連絡」の中の、来た連絡。',
  replyRequests: '「連絡」の中の、返事のお願い。自分で頼んだ「返事を待つ」は続きます。',
  decisions: '決めたことの確認待ちの案内。',
  projects: 'プロジェクトにまとめる案内。',
}

const MEETING_CHOICES: Array<{ value: RecordSwitchValue; label: string }> = [
  { value: 'on', label: '使う' },
  { value: 'hidden', label: '画面に出さずに読む' },
  { value: 'off', label: '使わない' },
]

export function RecordSwitchesSection({ companyId, features }: { companyId: string; features: CompanyFeatures }) {
  const { switches, status, error, busy, change } = useRecordSwitches(companyId)
  const offered = RECORD_SWITCHES.filter(w => features[RECORD_SWITCH_FEATURE[w]] && switches?.switches[w])
  return (
    <div data-record-switches className="space-y-5 px-8 pb-8 pt-7">
      <SectionHeader title="画面に出す物" description="あなたの画面に出す記録を選びます。ほかの人の画面は変わりません。オフにしても記録は消えず、探す・リンクからは開けます。" />
      {status === 'loading' ? (
        <div className="flex items-center gap-2 py-10 text-body text-text-muted"><SpinnerGap size={16} className="animate-spin" />{CALM.loading}</div>
      ) : status === 'unsupported' ? (
        <Callout tone="info" role="status">{RECORD_SWITCHES_UNSUPPORTED_TEXT}</Callout>
      ) : !switches ? (
        <Callout tone="danger" role="alert">{error}</Callout>
      ) : (
        <>
          <Card className="divide-y divide-[color:var(--color-border)]">
            {offered.map(w => {
              const s = switches.switches[w]
              if (w === 'meetings') {
                return (
                  <fieldset key={w} data-record-switch={w} disabled={busy !== null} className="space-y-2 p-5">
                    <legend className="sr-only">{RECORD_SWITCH_NAMES[w]}</legend>
                    <p aria-hidden className="text-body font-medium">{RECORD_SWITCH_NAMES[w]}</p>
                    <p className="text-small leading-relaxed text-text-muted">オフにすると出なくなるもの：{WHAT[w]}</p>
                    <div className="space-y-1.5 pt-1">
                      {MEETING_CHOICES.map(c => (
                        <label key={c.value} className="flex items-center gap-2 text-body">
                          <input type="radio" name={`record-switch-meetings-${companyId}`} checked={s.value === c.value} onChange={() => void change(w, c.value)} />
                          {c.label}
                        </label>
                      ))}
                    </div>
                    {s.value === 'hidden' && <p data-meetings-hidden className="text-small text-text-muted">{MEETINGS_HIDDEN_TEXT}</p>}
                    {s.value === 'off' && <p data-meetings-off className="text-small text-text-muted">{MEETINGS_OFF_TEXT}</p>}
                    {s.requiredRuns === true && <p data-required-runs className="text-small text-text-muted">{REQUIRED_WORK_NOTE}</p>}
                  </fieldset>
                )
              }
              return (
                <div key={w} data-record-switch={w} className="flex items-start gap-4 p-5">
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-medium">{RECORD_SWITCH_NAMES[w]}</p>
                    <p className="mt-0.5 text-small leading-relaxed text-text-muted">オフにすると出なくなるもの：{WHAT[w]}</p>
                    {/* F20: the server says so only while the switch is off and work the company requires still runs for them. */}
                    {s.requiredRuns === true && <p data-required-runs className="mt-1 text-small text-text-muted">{REQUIRED_WORK_NOTE}</p>}
                  </div>
                  <Switch on={s.value === 'on'} label={RECORD_SWITCH_NAMES[w]} disabled={busy !== null} onToggle={() => void change(w, s.value === 'on' ? 'off' : 'on')} className="" />
                </div>
              )
            })}
          </Card>
          {error && <Callout tone="danger" role="alert">{error}</Callout>}
          <p className="text-small text-text-muted">選んでいないものは、会社の最初の値に従います。承認のお願いと送るものは、いつも出ます。</p>
        </>
      )}
    </div>
  )
}
