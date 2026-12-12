'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { SquaresFour } from '@phosphor-icons/react'

import { AdvancedCrumb } from '@/components/advanced/crumb'
import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  featuresApi,
  recordSwitchDefaultsApi,
  type FeatureId,
  type FeaturesView,
  type RecordSwitch,
  type RecordSwitchDefaults,
  type RecordSwitchValue,
} from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'
import { FEATURE_OFF_CONFIRM, FEATURE_WORDS } from '../../../../shared/core/features'
import { RECORD_SWITCHES, RECORD_SWITCH_FEATURE, RECORD_SWITCH_NAMES, recordSwitchValues } from '../../../../shared/core/record-switches'

/**
 * 「詳しい設定 › 使う機能」 (records.md "Features on and off"; design 「左レールと記録のオンオフ」 4-2 / 4-3).
 *
 * One choice per kind of record: 最初から出す / 最初は出さない / 使わない, and for 会議 also 裏で読む. Two stores
 * answer it and nothing new is stored: whether the company *can* use the kind is its feature (`features`, 使わない =
 * off), and what a member who never chose *sees* is the company's 最初の値 of 「使う記録」 (`record-switch-defaults`).
 * A member's own choice always wins over the 最初の値, so a change asks first and says how many screens it changes
 * (the members who never chose: the server's `following`). Features without a record switch (「会議のあとの更新案」)
 * keep their on / off switch. Who may change them is the server's answer (`canEdit`); anyone else reads only.
 */

/** A row's choice: one of the switch's values while its feature is on, or 使わない. */
type Choice = RecordSwitchValue | 'unused'

export const CHOICE_WORDS: Record<Choice, string> = {
  on: '最初から出す',
  hidden: '裏で読む',
  off: '最初は出さない',
  unused: '使わない',
}

/** What each kind is, in one line. */
const WHAT: Record<RecordSwitch, string> = {
  tasks: '自分の番・AI の番・頼んだものの一覧です（左のメニューの「やること」）。',
  meetings: 'カレンダーの会議を見つけ、議事録を AI に読ませます（左のメニューの「会議の記録」と「今日の予定」）。',
  messages: '届いたメールや Slack を AI が振り分けます（左のメニューの「連絡」）。',
  replyRequests: '返事が要る連絡を知らせます（左のメニューの「連絡」）。',
  decisions: '会議などで決めたことを記録します。',
  projects: 'やることや会議をプロジェクトにまとめます。',
}

/** What 最初は出さない means for each kind. */
const HIDDEN: Record<RecordSwitch, string> = {
  tasks: '左のメニューに「やること」を出しません。人から頼まれたものは「受け箱」に届きます。',
  meetings: '「会議の記録」を出さず、会議を自動で見つけません。',
  messages: '来た連絡を出さず、メールや Slack を自動で読みません。',
  replyRequests: '返事のお願いを出さず、AI が選び出しません。自分で頼んだ「返事を待つ」は続きます。',
  decisions: '確認待ちの案内を出さず、AI が自分から記録しません。',
  projects: 'まとめる案内を出さず、AI が自分から作りません。',
}

export function choiceHelp(which: RecordSwitch, choice: Choice): string {
  if (choice === 'unused') return `会社の全員が使えません。${FEATURE_WORDS[RECORD_SWITCH_FEATURE[which]].whenOff}`
  if (choice === 'hidden') return '画面には出さず、会議を見つけて読みます（業務プラグインのため）。本人の「使う記録」に「画面に出さずに読んでいます」と出し、本人が止められます。'
  if (choice === 'off') return `${HIDDEN[which]}使いたい人は、自分の設定で出せます。`
  return '全員の画面に最初から出します。要らない人は、自分の設定で消せます。'
}

const choicesOf = (which: RecordSwitch): Choice[] => {
  const values = recordSwitchValues(which)
  // 最初から出す, (裏で読む), 最初は出さない, 使わない.
  return [...values.filter((v) => v !== 'off'), 'off', 'unused']
}

interface Asking {
  which: RecordSwitch
  from: Choice
  to: Choice
}

export function FeaturesPage() {
  const { companyId } = useCompany()
  const features = useQuery(`features:${companyId}`, () => featuresApi.get(companyId))
  const defaults = useQuery(`record-switch-defaults:${companyId}`, () => recordSwitchDefaultsApi.get(companyId))
  const [busy, setBusy] = useState<string | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [confirmOff, setConfirmOff] = useState<FeatureId | null>(null)

  const f = features.data ?? null
  const d = defaults.data ?? null
  const canEdit = !!f?.canEdit && !!d?.canEdit
  const choiceOf = (which: RecordSwitch, fv: FeaturesView, dv: RecordSwitchDefaults): Choice =>
    fv.features[RECORD_SWITCH_FEATURE[which]] ? dv.defaults[which] : 'unused'
  // Features with no kind of record of their own keep their switch (today: 会議のあとの更新案).
  const ownSwitch = (Object.keys(FEATURE_WORDS) as FeatureId[]).filter((id) => !Object.values(RECORD_SWITCH_FEATURE).includes(id))

  const apply = async ({ which, from, to }: Asking) => {
    const feature = RECORD_SWITCH_FEATURE[which]
    setBusy(which)
    try {
      if (to === 'unused') {
        const next = await featuresApi.set(companyId, feature, false)
        features.setData(() => next)
      } else {
        if (from === 'unused') {
          const next = await featuresApi.set(companyId, feature, true)
          features.setData(() => next)
        }
        if (d?.defaults[which] !== to) {
          const next = await recordSwitchDefaultsApi.set(companyId, which, to)
          defaults.setData(() => next)
        }
      }
      toast.success(`「${RECORD_SWITCH_NAMES[which]}」を「${CHOICE_WORDS[to]}」にしました`)
    } catch (err) {
      toast.error('変えられませんでした', { description: describeError(err) })
      // Half of a two-step change may have gone through: show what the server has now.
      features.reload()
      defaults.reload()
      throw err
    } finally {
      setBusy(null)
    }
  }

  const changeOwn = async (feature: FeatureId, on: boolean) => {
    setBusy(feature)
    try {
      const next = await featuresApi.set(companyId, feature, on)
      features.setData(() => next)
      toast.success(`「${FEATURE_WORDS[feature].name}」を${on ? 'オン' : 'オフ'}にしました`)
    } catch (err) {
      toast.error('変えられませんでした', { description: describeError(err) })
      throw err
    } finally {
      setBusy(null)
    }
  }

  const loading = (features.loading && !f) || (defaults.loading && !d)
  const failed = !loading && (!f || !d)
  const updatedAt = [f?.updatedAt, d?.updatedAt].filter((x): x is string => !!x).sort().at(-1)

  return (
    <>
      <AdvancedCrumb />
      <PageHeader
        title="使う機能"
        description="会社で使う記録と、アプリに最初から出すメニューを選びます。設定を変えても、これまでの記録は消えません。"
      />
      <Card>
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2">
            <SquaresFour size={16} />
            使う記録
          </CardTitle>
          <CardDescription>
            {f && d && !canEdit
              ? '変えられるのはオーナーと管理者だけです。'
              : '「最初から出す」「最初は出さない」は、まだ自分で選んでいない人の画面に効きます。自分で選んだ人の画面は変わりません。見せる・見せないの設定で、権限ではありません。'}
          </CardDescription>
        </CardHeader>
        {loading ? (
          <div className="border-t px-5 py-4">
            <ListSkeleton rows={6} />
          </div>
        ) : failed || !f || !d ? (
          <div className="border-t px-5 py-4">
            <ErrorState
              error={features.error ?? defaults.error}
              onRetry={() => {
                features.reload()
                defaults.reload()
              }}
            />
          </div>
        ) : (
          <ul aria-label="使う記録" className="divide-y border-t">
            {RECORD_SWITCHES.map((which) => {
              const current = choiceOf(which, f, d)
              const name = RECORD_SWITCH_NAMES[which]
              return (
                <li key={which} className="flex flex-wrap items-start gap-4 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-body font-strong">{name}</div>
                    <p className="text-small text-muted-foreground">{WHAT[which]}</p>
                    <p className="mt-1 text-small">{choiceHelp(which, current)}</p>
                  </div>
                  <div className="w-44 shrink-0">
                    <Select
                      value={current}
                      disabled={!canEdit || busy !== null}
                      onValueChange={(v) => v !== current && setAsking({ which, from: current, to: v as Choice })}
                    >
                      <SelectTrigger aria-label={name}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {choicesOf(which).map((c) => (
                          <SelectItem key={c} value={c}>
                            {CHOICE_WORDS[c]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </li>
              )
            })}
            {ownSwitch.map((id) => {
              const on = f.features[id]
              const words = FEATURE_WORDS[id]
              return (
                <li key={id} className="flex items-start gap-4 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-body font-strong">{words.name}</div>
                    <p className="text-small text-muted-foreground">{words.what}</p>
                    <p className="mt-1 text-small text-muted-foreground">オフにすると：{words.whenOff}</p>
                  </div>
                  <span className="shrink-0 pt-0.5 text-small text-muted-foreground">{on ? 'オン' : 'オフ'}</span>
                  <Switch
                    checked={on}
                    aria-label={words.name}
                    disabled={!f.canEdit || busy !== null}
                    onClick={() => (on ? setConfirmOff(id) : void changeOwn(id, true).catch(() => {}))}
                  />
                </li>
              )
            })}
          </ul>
        )}
        {updatedAt && (
          <div className="border-t px-5 py-3 text-small text-muted-foreground">最後に変えた日時: {formatDateTime(updatedAt)}</div>
        )}
      </Card>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null)
        }}
        title={asking ? `「${RECORD_SWITCH_NAMES[asking.which]}」を「${CHOICE_WORDS[asking.to]}」にしますか？` : ''}
        description={asking && d ? <ChangeWords asking={asking} defaults={d} /> : null}
        destructive={asking?.to === 'unused'}
        confirmLabel="変更する"
        onConfirm={() => (asking ? apply(asking) : Promise.resolve())}
      />
      <ConfirmDialog
        open={confirmOff !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmOff(null)
        }}
        title={confirmOff ? `「${FEATURE_WORDS[confirmOff].name}」をオフにしますか？` : ''}
        description={
          confirmOff ? (
            <>
              <p>{FEATURE_WORDS[confirmOff].whenOff}</p>
              <p className="mt-2">{FEATURE_OFF_CONFIRM}</p>
            </>
          ) : null
        }
        confirmLabel="オフにする"
        onConfirm={() => (confirmOff ? changeOwn(confirmOff, false) : Promise.resolve())}
      />
    </>
  )
}

/** 「○人の画面が変わります」: what a change does, before it is sent. */
export function ChangeWords({ asking, defaults }: { asking: Asking; defaults: RecordSwitchDefaults }) {
  const { which, from, to } = asking
  const feature = RECORD_SWITCH_FEATURE[which]
  // Kinds sharing the feature go off and on together (来た連絡 and 返事のお願い: the inbox's).
  const together = RECORD_SWITCHES.filter((s) => s !== which && RECORD_SWITCH_FEATURE[s] === feature).map((s) => `「${RECORD_SWITCH_NAMES[s]}」`)
  const following = defaults.following?.[which]
  const screens = following === undefined ? 'まだ自分で選んでいない人の画面が変わります。' : `${following}人の画面が変わります（まだ自分で選んでいない人）。自分で選んだ人の画面は変わりません。`
  // 使える ↔ 使わない reaches everyone, those who chose for themselves included: counted over the company, not `following`.
  const everyone = defaults.members === undefined ? '会社の全員' : `会社の全員（${defaults.members}人）`
  if (to === 'unused') {
    return (
      <>
        <p>
          {everyone}が使えなくなり、自分で選んだ人の画面からも消えます{together.length > 0 ? `（${together.join('')}も一緒に止まります）` : ''}。
          {FEATURE_WORDS[feature].whenOff}
        </p>
        <p className="mt-2">{FEATURE_OFF_CONFIRM}</p>
      </>
    )
  }
  if (from === 'unused') {
    return (
      <>
        <p>
          {everyone}が使えるようになります{together.length > 0 ? `（${together.join('')}も一緒に使えるようになります）` : ''}。自分で「最初から出す」を選んでいた人の画面にも出ます。
        </p>
        <p className="mt-2">まだ自分で選んでいない人は「{CHOICE_WORDS[to]}」で始まります。{choiceHelp(which, to)}</p>
      </>
    )
  }
  const sameShown = defaults.defaults[which] === to
  return (
    <>
      <p>{sameShown ? '画面は変わりません。' : screens}</p>
      <p className="mt-2">{choiceHelp(which, to)}</p>
    </>
  )
}
