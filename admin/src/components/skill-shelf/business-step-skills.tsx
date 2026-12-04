'use client'

// 「業務の手順」 on 「Skill」 (管理画面の整理 段5): for every business in use, which of its steps run the business's own
// procedure and which a company Skill instead — read only here; it is changed on the business's page (「変える」). Only
// `steps` (an `overridable` one may take a Skill of the company folder's top `.claude/skills/<name>`); the procedure of a
// work an outside event starts is the business's own and never listed. A work already started keeps its first procedure.
import Link from 'next/link'

import { ErrorState, ListSkeleton } from '@/components/app/states'
import { isBusiness, labelOf } from '@/components/plugins/plugin-parts'
import { Card } from '@/components/ui/card'
import { pluginsApi, type PluginListItem } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { useQuery } from '@/lib/use-query'

export function BusinessStepSkills() {
  const { companyId } = useCompany()
  const list = useQuery(`plugins:${companyId}`, () => pluginsApi.list(companyId))
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.reload} />
  const businesses = (list.data?.plugins ?? []).filter((p) => isBusiness(p) && p.install)
  return (
    <section className="space-y-2" aria-label="業務の手順">
      <h2 className="text-title">業務の手順</h2>
      <p className="text-small text-muted-foreground">
        業務の手順のうち、会社のやり方（会社のフォルダの .claude/skills にある Skill）に置き換えてよいものと、いまのやり方です。
        変えるのは各業務の画面からです。もう始まった仕事は、最初の手順のまま進みます。
      </p>
      {!list.data ? <ListSkeleton rows={2} /> : businesses.length === 0 ? <p className="text-body text-muted-foreground">使っている業務はまだありません。</p> : (
        <Card className="divide-y">
          {businesses.map((b) => <BusinessRows key={b.id} business={b} />)}
        </Card>
      )}
    </section>
  )
}

function BusinessRows({ business }: { business: PluginListItem }) {
  const { companyId } = useCompany()
  const skills = useQuery(`plugin-step-skills:${companyId}:${business.id}`, () => pluginsApi.stepSkills(companyId, business.id))
  const steps = skills.data?.steps ?? []
  const href = `/companies/${encodeURIComponent(companyId)}/business/${encodeURIComponent(business.id)}?tab=steps`
  if (skills.error) return <div className="px-4 py-2"><ErrorState error={skills.error} onRetry={skills.reload} /></div>
  if (skills.data && steps.length === 0) return null
  return (
    <div className="space-y-1 px-4 py-3" role="group" aria-label={labelOf(business)}>
      <div className="text-body font-medium">{labelOf(business)}</div>
      <ul className="space-y-1">
        {steps.map((s) => (
          <li key={s.step} className="flex flex-wrap items-center gap-x-3 text-body">
            <span className="min-w-0 flex-1">{s.label}</span>
            <span className="text-muted-foreground">
              {!s.overridable ? '業務の手順書（置き換えられません）' : s.skill ? `会社の Skill「${s.skill}」` : '業務の手順書'}
            </span>
            {s.overridable && <Link href={href} className="text-small underline underline-offset-4" aria-label={`${s.label}のやり方を変える`}>変える</Link>}
          </li>
        ))}
      </ul>
    </div>
  )
}
