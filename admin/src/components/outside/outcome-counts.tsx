'use client'

// How the outside works ended (outside-works.md "The outcome counts"): per kind of work, the works made in the last two
// weeks as they stand now, by outcome and reason — counts only, never a person or a subject. The words are the server's
// codes put into plain Japanese here; what to change is the system (keeping the PC open, the procedure), never a person.
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/app/states'
import { outsideApi, type OutsideWorkCountsView } from '@/lib/api'
import { useQuery } from '@/lib/use-query'

export const OUTCOME_TEXT: Record<string, string> = { done: '下書きを置いた', to_person: '人に戻った', stopped: '止めた（対応は不要）', waiting: 'まだ' }
export const REASON_TEXT: Record<string, string> = {
  drafted: '下書きあり',
  not_taken: '担当の PC で受け取られなかった',
  no_draft_in_time: '受け取られたが、時間内に下書きなし',
  run_ended_without_draft: '実行が下書きなしで終わった',
  refused: '相手に断られた（手順の文を直す手がかり）',
  result_unknown: '届いたか分からない（相手の側で確かめる）',
  no_reason: '理由の記録なし',
  handled_outside: '相手の側で済んだ・閉じた',
  kept_moving: '問い合わせが動き続けた',
  open: '進めているところ',
}
const ORDER = ['done', 'to_person', 'stopped', 'waiting']

const sum = (byReason: Record<string, number> | undefined) => Object.values(byReason ?? {}).reduce((a, b) => a + b, 0)

/** `pluginId`: one business's kinds only (the counts come per business × kind already). */
export function OutcomeCounts({ companyId, pluginId }: { companyId: string; pluginId?: string }) {
  const counts = useQuery(`outside-counts:${companyId}`, () => outsideApi.counts(companyId, 14))
  if (counts.error) return <ErrorState error={counts.error} onRetry={counts.reload} />
  const view: OutsideWorkCountsView | null = counts.data ?? null
  if (!view) return null
  const kinds = view.kinds.filter((k) => pluginId === undefined || k.pluginId === pluginId)
  if (kinds.length === 0) return <p className="text-body text-muted-foreground">この2週間、知らせから始まった仕事はありません。</p>
  return (
    <div className="space-y-2">
      <p className="text-small text-muted-foreground">
        この2週間に作られた仕事の、いまの状況です（あとで状況が変われば、前の日の数も変わります）。直すのは仕組み（PC を開けておく運用・手順の文）で、人の評価には使いません。
      </p>
      {kinds.map(k => (
        <Card key={`${k.pluginId}:${k.work}`} className="space-y-2 px-4 py-3">
          <div className="text-body font-medium">{k.label}</div>
          <dl className="grid gap-1 text-body">
            {ORDER.filter(o => sum(k.total[o]) > 0).map(o => (
              <div key={o} className="flex flex-wrap gap-x-3">
                <dt className="font-medium">{OUTCOME_TEXT[o] ?? o}：{sum(k.total[o])} 件</dt>
                <dd className="text-muted-foreground">
                  {Object.entries(k.total[o] ?? {}).map(([reason, n]) => `${REASON_TEXT[reason] ?? reason} ${n}`).join('、')}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      ))}
    </div>
  )
}
