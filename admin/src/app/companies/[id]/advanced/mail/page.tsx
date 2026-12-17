'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { EnvelopeSimple, ShieldSlash } from '@phosphor-icons/react'

import { AdvancedCrumb } from '@/components/advanced/crumb'
import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { RadioCard } from '@/components/app/radio-card'
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { mailVisibilityApi } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

import {
  MAIL_VISIBILITY_HELP,
  MAIL_VISIBILITY_LABELS,
  MAIL_VISIBILITY_LEVELS,
  MAIL_VISIBILITY_WIDEN_CONFIRM,
  mailVisibilityWidens,
  type MailVisibility,
} from '../../../../../../../shared/core/mail-visibility'

const TITLE = '送ったメールを見られる人'

/**
 * 「詳しい設定 › 送ったメールを見られる人」 (owner decision 2026-12-13; outbound-mail.md "Who reads a sent mail"): who
 * reads a mail a member sent from ACB. Owners and admins; a narrower choice is saved at once, a wider one only after
 * 「これまでに送ったメールも、案件のメンバーに見えるようになります」 is confirmed (the server refuses it otherwise).
 */
export default function MailVisibilityPage() {
  const { companyId, role, isAdmin } = useCompany()
  const view = useQuery(isAdmin ? `mail-visibility:${companyId}` : null, () => mailVisibilityApi.get(companyId))
  const [busy, setBusy] = useState(false)
  const [widening, setWidening] = useState<MailVisibility | null>(null)

  if (role !== null && !isAdmin) {
    return (
      <>
        <AdvancedCrumb />
        <PageHeader title={TITLE} />
        <EmptyState icon={ShieldSlash} title="このページはオーナーと管理者だけが使えます" />
      </>
    )
  }

  const save = async (level: MailVisibility, confirmWiden: boolean) => {
    setBusy(true)
    try {
      const next = await mailVisibilityApi.update(companyId, level, confirmWiden)
      view.setData(() => next)
      toast.success(`「${MAIL_VISIBILITY_LABELS[level]}」にしました`)
    } catch (err) {
      toast.error('保存できませんでした', { description: describeError(err) })
      throw err
    } finally {
      setBusy(false)
    }
  }

  const choose = (level: MailVisibility) => {
    const now = view.data?.level
    if (busy || !now || now === level) return
    if (mailVisibilityWidens(now, level)) {
      setWidening(level)
      return
    }
    void save(level, false).catch(() => {})
  }

  return (
    <>
      <AdvancedCrumb />
      <PageHeader title={TITLE} />
      <div className="-mt-2 mb-6 max-w-3xl space-y-2 text-body text-muted-foreground">
        <p>メンバーが ACB から送ったメールを、だれが見られるかを決めます。受け取ったメールは、受け取った人のものなので変わりません。</p>
        <p>変えるとすぐに、これまでに送ったメールにも効きます。AI・探す・件数・知らせ・経緯も同じ決まりで見えます。</p>
      </div>
      {view.loading ? (
        <ListSkeleton rows={3} />
      ) : view.error && !view.data ? (
        <ErrorState error={view.error} onRetry={view.reload} />
      ) : view.data ? (
        <div className="space-y-4 pb-4">
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="flex items-center gap-2">
                <EnvelopeSimple size={16} />
                送ったメールの中身を、だれが見られますか？
              </CardTitle>
              <CardDescription>
                「当事者」は、送った人と、宛先（To・CC）に入っている社内のメンバーです。下書きは、いつも書いた人だけが見られます。
              </CardDescription>
            </CardHeader>
            <div role="radiogroup" aria-label={TITLE} className="grid gap-3 border-t px-5 py-4 md:grid-cols-3">
              {MAIL_VISIBILITY_LEVELS.map((level) => (
                <RadioCard
                  key={level}
                  checked={view.data?.level === level}
                  onSelect={() => choose(level)}
                  label={MAIL_VISIBILITY_LABELS[level]}
                  help={MAIL_VISIBILITY_HELP[level]}
                />
              ))}
            </div>
          </Card>
          {view.data.updatedAt && (
            <p className="text-small text-muted-foreground">
              最後に変えた日時: {formatDateTime(view.data.updatedAt)}（{view.data.updatedByName ?? '管理者'}）
            </p>
          )}
        </div>
      ) : null}
      <ConfirmDialog
        open={widening !== null}
        onOpenChange={(o) => !o && setWidening(null)}
        title={widening ? `「${MAIL_VISIBILITY_LABELS[widening]}」に広げますか？` : ''}
        description={<p>{MAIL_VISIBILITY_WIDEN_CONFIRM}。</p>}
        confirmLabel="広げる"
        onConfirm={() => (widening ? save(widening, true) : Promise.resolve())}
      />
    </>
  )
}
