'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { ShieldCheck } from '@phosphor-icons/react'

import { ErrorState, ListSkeleton } from '@/components/app/states'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { requiredWorkApi, type RequiredWorkItem } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { useQuery } from '@/lib/use-query'

/**
 * 「会社が必須にする仕事」 (tasks.md "Each member's record switches" → "Automatic work", owner decision 2026-12-17):
 * a scheduled job or a business plugin's step marked here keeps running for a member who turned its kind of record
 * off in 「画面に出す物」. Default: not required. Owners and admins only (the server answers 403 to anyone else, and the
 * page shows this card only to those who may change 「使う機能」).
 */
export const REQUIRED_WORK_HELP =
  'メンバーが「画面に出す物」でやることなどをオフにすると、その人のために自動で動く仕事も止まります。ここで必須にした仕事だけは、オフでも動きます。'

const KIND_WORDS: Record<RequiredWorkItem['kind'], string> = { job: '自動の仕事', 'plugin-step': '自動の仕事' }

export function RequiredWorkCard({ companyId }: { companyId: string }) {
  const work = useQuery(`required-work:${companyId}`, () => requiredWorkApi.get(companyId))
  const [busy, setBusy] = useState<string | null>(null)

  const change = async (item: RequiredWorkItem, required: boolean) => {
    setBusy(`${item.kind}:${item.id}`)
    try {
      const next = await requiredWorkApi.set(companyId, item.kind, item.id, required)
      work.setData(() => next)
      toast.success(`「${item.name}」を${required ? '必須にしました' : '必須から外しました'}`)
    } catch (err) {
      toast.error('変えられませんでした', { description: describeError(err) })
    } finally {
      setBusy(null)
    }
  }

  const items = work.data?.work ?? null
  return (
    <Card className="mt-6">
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck size={16} />
          会社が必須にする仕事
        </CardTitle>
        <CardDescription>{REQUIRED_WORK_HELP}</CardDescription>
      </CardHeader>
      {work.loading && !items ? (
        <div className="border-t px-5 py-4">
          <ListSkeleton rows={3} />
        </div>
      ) : !items ? (
        <div className="border-t px-5 py-4">
          <ErrorState error={work.error} onRetry={() => work.reload()} />
        </div>
      ) : items.length === 0 ? (
        <p className="border-t px-5 py-4 text-small text-muted-foreground">必須にできる仕事はまだありません。</p>
      ) : (
        <ul aria-label="会社が必須にする仕事" className="divide-y border-t">
          {items.map((item) => (
            <li key={`${item.kind}:${item.id}`} className="flex items-center gap-4 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-body">{item.name}</div>
                <p className="text-small text-muted-foreground">{KIND_WORDS[item.kind]}</p>
              </div>
              <span className="shrink-0 text-small text-muted-foreground">{item.required ? '必須' : '必須ではない'}</span>
              <Switch
                checked={item.required}
                aria-label={`${item.name}を必須にする`}
                disabled={busy !== null}
                onClick={() => void change(item, !item.required)}
              />
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
