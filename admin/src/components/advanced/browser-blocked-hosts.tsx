'use client'

/**
 * 「止めた外部の読み込み先」 on 「ブラウザ操作」 (services/browser-blocked-hosts.ts): one row per host a site's pages tried
 * to load that a member's window refused, each with ［追加する］ ［追加しない］. Nothing shows while nothing waits. Adding
 * changes the site's 「詳しい設定」, so the page reloads its setting afterwards (`onChanged`): a form left open never
 * saves the old list over it.
 */
import { useState } from 'react'
import { toast } from 'sonner'
import { ShieldWarning } from '@phosphor-icons/react'

import { ErrorState } from '@/components/app/states'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { browserBlockedHostsApi, type BrowserBlockedHostItem } from '@/lib/api'
import {
  BLOCKED_ADD, BLOCKED_FIRST_SETTING_NOTE, BLOCKED_INTRO, BLOCKED_KEEP_OUT, BLOCKED_PROGRAM_NOTE, BLOCKED_TITLE, blockedDoneText, blockedRowText,
} from '@/lib/agent-browser-blocked'
import { describeError } from '@/lib/errors'
import { useQuery } from '@/lib/use-query'

export function BrowserBlockedHosts({ companyId, onChanged }: { companyId: string; onChanged: () => void }) {
  const list = useQuery(`agent-browser-blocked:${companyId}`, () => browserBlockedHostsApi.list(companyId))
  const [busy, setBusy] = useState<string | null>(null)
  const items = (list.data?.items ?? []) as BrowserBlockedHostItem[]
  // A failed load is said (a notice may have brought the admin here), never shown as an empty list.
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.reload} />
  if (items.length === 0) return null

  const decide = async (item: BrowserBlockedHostItem, add: boolean) => {
    setBusy(`${item.site}\0${item.host}`)
    try {
      const next = await browserBlockedHostsApi.decide(companyId, { site: item.site, host: item.host, kind: item.kind, add })
      list.setData(() => next)
      toast.success(blockedDoneText(item.host, add))
      if (add) onChanged()
    } catch (err) {
      toast.error('決められませんでした', { description: describeError(err) })
      list.reload()
    } finally {
      setBusy(null)
    }
  }

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center gap-2">
          <ShieldWarning size={16} />
          {BLOCKED_TITLE}
        </CardTitle>
        <CardDescription>{BLOCKED_INTRO}</CardDescription>
      </CardHeader>
      <ul aria-label={BLOCKED_TITLE} className="divide-y border-t">
        {items.map((item) => {
          const key = `${item.site}\0${item.host}`
          return (
            <li key={key} data-blocked-host={item.host} className="space-y-2 px-5 py-4 text-body">
              <p>{blockedRowText(item)}</p>
              {item.kind === 'script' && <p className="text-small text-muted-foreground">{BLOCKED_PROGRAM_NOTE}</p>}
              {item.firstSetting && <p className="text-small text-muted-foreground">{BLOCKED_FIRST_SETTING_NOTE}</p>}
              <div className="flex gap-2">
                <Button size="sm" disabled={busy !== null} onClick={() => decide(item, true)}>
                  {BLOCKED_ADD}
                </Button>
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => decide(item, false)}>
                  {BLOCKED_KEEP_OUT}
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
