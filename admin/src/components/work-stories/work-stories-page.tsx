'use client'

import { ChatText } from '@phosphor-icons/react'

import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { companiesApi, workStoriesApi, type Member } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { formatDate } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

/** The admin console draws no picture and no contents: where to open one is said here. */
export const WORK_STORIES_INTRO =
  'あなたが見られる、仕事の説明です（渡されたもの、自分で渡したり残したりしたもの）。中身と流れの図は、デスクトップアプリの「探す」に名前を入れると開けます。'

export function WorkStoriesPage() {
  const { companyId } = useCompany()
  const stories = useQuery(`work-stories:${companyId}`, () => workStoriesApi.list(companyId))
  const members = useQuery(`members:${companyId}`, () => companiesApi.getMembers(companyId))
  const byId = new Map(((members.data ?? []) as Member[]).map((m) => [m.userId, m]))
  const nameOf = (userId: string) => {
    if (!members.data) return '—'
    const m = byId.get(userId)
    return m ? m.name || m.email || '名前未設定' : '会社にいない人'
  }

  return (
    <div className="mx-auto w-full max-w-4xl">
      <PageHeader title="仕事の説明" description={WORK_STORIES_INTRO} />
      {stories.error && !stories.data ? (
        <ErrorState error={stories.error} onRetry={stories.reload} />
      ) : !stories.data ? (
        <ListSkeleton rows={3} />
      ) : stories.data.stories.length === 0 ? (
        <EmptyState icon={ChatText} title="あなたが見られる仕事の説明は、まだありません" />
      ) : (
        <Card className="p-0">
          <Table aria-label="仕事の説明">
            <TableHeader>
              <TableRow>
                <TableHead>名前</TableHead>
                <TableHead>話した人</TableHead>
                <TableHead>渡した日・残した日</TableHead>
                <TableHead>版</TableHead>
                <TableHead>返事の期限</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stories.data.stories.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">{s.title}</TableCell>
                  <TableCell>{nameOf(s.speaker)}</TableCell>
                  <TableCell>{formatDate(s.handedAt)}</TableCell>
                  <TableCell>{s.version}版目</TableCell>
                  {/* A date alone, read as this computer's own day. */}
                  <TableCell>{s.due ? formatDate(`${s.due}T00:00:00`) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      {stories.data?.more && <p className="mt-3 text-small text-muted-foreground">200件まで出しています。ほかにもあります。</p>}
    </div>
  )
}
