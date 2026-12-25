'use client'

import { useState } from 'react'
import { CaretDown, CaretRight, ListMagnifyingGlass, MagnifyingGlass, ShieldSlash } from '@phosphor-icons/react'

import { AdvancedCrumb } from '@/components/advanced/crumb'
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  NO_FILTERS,
  RESULT_LOOK,
  STEPS_NONE,
  STEPS_NOTE,
  STEPS_RUNNING,
  UNANSWERED_DESCRIPTION,
  UNANSWERED_TITLE,
  USE_PERIODS,
  USE_PERIOD_LABELS,
  USES_EMPTY,
  USES_EMPTY_DESCRIPTION,
  USES_INTRO,
  USES_MORE,
  USES_NO_MATCH,
  USES_NO_SKILL_NOTE,
  USES_ONLY_UNANSWERED,
  USES_TITLE,
  personName,
  reasonWords,
  runLines,
  runResult,
  sendWords,
  skillWords,
  usesQuery,
  type UseFilters,
  type UsePeriod,
} from '@/lib/agent-browser-uses'
import { browserRunsApi, type BrowserRunsList, type BrowserRunView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

const ALL = '__all__'

/**
 * 「詳しい設定 › AI の安全 › ブラウザ操作 › だれがどのサイトを使ったか」 (owner/admin; read only): every run of the AI in a
 * member's browser, those with a send nobody knows the end of first. The server decides who reads whose, on every call.
 */
export default function BrowserUsesPage() {
  const { companyId, role, isAdmin } = useCompany()
  const [filters, setFilters] = useState<UseFilters>(NO_FILTERS)
  const query = usesQuery(filters)
  const narrowed = Object.keys(query).length > 0
  // The whole list also says whom and which sites there are to choose from, so it stays while a narrowed one loads.
  const whole = useQuery(isAdmin ? `browser-runs:${companyId}` : null, () => browserRunsApi.list(companyId))
  const part = useQuery(isAdmin && narrowed ? `browser-runs:${companyId}:${JSON.stringify(query)}` : null, () => browserRunsApi.list(companyId, query))
  const list = narrowed ? part : whole

  if (role !== null && !isAdmin) {
    return (
      <>
        <AdvancedCrumb aiSafety browser />
        <PageHeader title={USES_TITLE} />
        <EmptyState icon={ShieldSlash} title="このページはオーナーと管理者だけが使えます" />
      </>
    )
  }
  const nothingYet = whole.data?.people.length === 0
  return (
    <>
      <AdvancedCrumb aiSafety browser />
      <PageHeader title={USES_TITLE} description={USES_INTRO} />
      <div className="space-y-6 pb-4">
        {whole.data && !nothingYet && <Filters filters={filters} choices={whole.data} onChange={setFilters} />}
        {list.loading ? (
          <ListSkeleton rows={5} />
        ) : list.error && !list.data ? (
          <ErrorState error={list.error} onRetry={list.reload} />
        ) : nothingYet ? (
          <EmptyState icon={ListMagnifyingGlass} title={USES_EMPTY} description={USES_EMPTY_DESCRIPTION} />
        ) : list.data ? (
          <Runs list={list.data} narrowed={narrowed} onClear={() => setFilters(NO_FILTERS)} />
        ) : null}
      </div>
    </>
  )
}

function Filters({ filters, choices, onChange }: { filters: UseFilters; choices: BrowserRunsList; onChange: (next: UseFilters) => void }) {
  return (
    <section aria-label="絞り込み" className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-3">
        <Select value={filters.user ?? ALL} onValueChange={(v) => onChange({ ...filters, user: v === ALL ? undefined : v })}>
          <SelectTrigger aria-label="人で絞り込む" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>すべての人</SelectItem>
            {choices.people.map((p) => (
              <SelectItem key={p.userId} value={p.userId}>{personName(p.name)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filters.host ?? ALL} onValueChange={(v) => onChange({ ...filters, host: v === ALL ? undefined : v })}>
          <SelectTrigger aria-label="サイトで絞り込む" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>すべてのサイト</SelectItem>
            {choices.hosts.map((h) => (
              <SelectItem key={h} value={h}>{h}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filters.period} onValueChange={(v) => onChange({ ...filters, period: v as UsePeriod })}>
          <SelectTrigger aria-label="期間で絞り込む" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {USE_PERIODS.map((p) => (
              <SelectItem key={p} value={p}>{USE_PERIOD_LABELS[p]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {filters.period === 'custom' && (
        <div className="flex flex-wrap items-center gap-2 text-body">
          <Input type="date" aria-label="開始日" className="w-40" value={filters.fromDay ?? ''} onChange={(e) => onChange({ ...filters, fromDay: e.target.value || undefined })} />
          <span className="text-muted-foreground">〜</span>
          <Input type="date" aria-label="終了日" className="w-40" value={filters.toDay ?? ''} onChange={(e) => onChange({ ...filters, toDay: e.target.value || undefined })} />
        </div>
      )}
    </section>
  )
}

function Runs({ list, narrowed, onClear }: { list: BrowserRunsList; narrowed: boolean; onClear: () => void }) {
  const first = new Set(list.unanswered.map((r) => r.id))
  const rest = list.runs.filter((r) => !first.has(r.id))
  if (first.size === 0 && rest.length === 0) {
    return (
      <EmptyState
        icon={MagnifyingGlass}
        title={USES_NO_MATCH}
        action={narrowed && <Button variant="outline" size="sm" onClick={onClear}>絞り込みを解除</Button>}
      />
    )
  }
  return (
    <>
      {first.size > 0 && (
        <Card className="border-warning-border">
          <CardHeader className="pb-4">
            <CardTitle>{`${UNANSWERED_TITLE}（${first.size}件）`}</CardTitle>
            <CardDescription>{UNANSWERED_DESCRIPTION}</CardDescription>
          </CardHeader>
          <RunList label={UNANSWERED_TITLE} runs={list.unanswered} />
        </Card>
      )}
      <Card>
        <CardHeader className="pb-4">
          <CardTitle>新しい順</CardTitle>
          <CardDescription>{USES_NO_SKILL_NOTE}</CardDescription>
        </CardHeader>
        {rest.length > 0 ? <RunList label="新しい順" runs={rest} /> : <p className="border-t px-5 py-4 text-body text-muted-foreground">{USES_ONLY_UNANSWERED}</p>}
        {list.more && <p className="border-t px-5 py-3 text-small text-muted-foreground">{USES_MORE}</p>}
      </Card>
    </>
  )
}

const RunList = ({ label, runs }: { label: string; runs: BrowserRunView[] }) => (
  <ul aria-label={label} className="divide-y border-t">
    {runs.map((r) => <RunRow key={r.id} run={r} />)}
  </ul>
)

function RunRow({ run }: { run: BrowserRunView }) {
  const [open, setOpen] = useState(false)
  const name = personName(run.name)
  const result = runResult(run)
  const look = RESULT_LOOK[result]
  const skill = skillWords(run.skill)
  const reason = reasonWords(run)
  const Caret = open ? CaretDown : CaretRight
  return (
    <li data-run={run.id}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="grid w-full gap-x-4 gap-y-2 px-5 py-3 text-left outline-none transition-colors hover:bg-surface-sunken focus-visible:ring-2 focus-visible:ring-focus-ring md:grid-cols-12 md:items-center"
      >
        <span className="min-w-0 space-y-1 md:col-span-3">
          <time dateTime={run.startedAt} className="block text-small tabular-nums text-muted-foreground">{formatDateTime(run.startedAt)}</time>
          <span className="flex min-w-0 items-center gap-2 text-body">
            <Avatar name={name} seed={run.userId} />
            <span className="truncate">{name}</span>
          </span>
        </span>
        <span className="min-w-0 space-y-1 md:col-span-4">
          <span className="block break-all text-body font-semibold">{run.host}</span>
          {(skill || run.preview) && (
            <span className="block break-all text-small text-muted-foreground">
              {[skill && `Skill：${skill}`, run.preview && '送る前の下見'].filter(Boolean).join('・')}
            </span>
          )}
        </span>
        <span className="min-w-0 space-y-1 md:col-span-4">
          <Badge variant={look.variant}>{look.label}</Badge>
          <span className="block text-small text-muted-foreground">{sendWords(run.sends)}</span>
          {reason && result !== 'done' && <span className="block text-small text-muted-foreground">{reason}</span>}
        </span>
        <span className="flex items-center gap-1 whitespace-nowrap text-small text-muted-foreground">
          <Caret size={14} aria-hidden />
          手順
        </span>
      </button>
      {open && <RunSteps run={run} />}
    </li>
  )
}

function RunSteps({ run }: { run: BrowserRunView }) {
  const lines = runLines(run)
  if (lines.length === 0) return <p className="bg-surface-sunken px-5 py-3 text-body text-muted-foreground">{run.state === 'running' ? STEPS_RUNNING : STEPS_NONE}</p>
  return (
    <div className="space-y-2 bg-surface-sunken px-5 py-3">
      <ol aria-label="手順" className="space-y-1 text-body">
        {lines.map((line, i) => (
          <li key={i} className="flex gap-3">
            <span className="w-6 shrink-0 text-right tabular-nums text-muted-foreground">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className={line.send ? 'font-semibold' : undefined}>{line.text}</span>
              <span className="ml-2 break-all text-small text-muted-foreground">{line.page}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="text-small text-muted-foreground">{STEPS_NOTE}</p>
    </div>
  )
}
