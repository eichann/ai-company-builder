'use client'

import { DeclarationReads } from './declaration-reads'
import { useState } from 'react'
import { toast } from 'sonner'
import { HandPointing } from '@phosphor-icons/react'

import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import {
  REQUEST_FIRST_RUN_NOTE, REQUEST_NOT_REGISTERED, REQUEST_PRE_APPROVED_LABEL, REQUEST_REPLACES, REQUEST_STEPS_SUMMARY, REQUEST_WRITES_TITLE,
  REQUESTS_DESCRIPTION, REQUESTS_LOAD_FAILED, REQUESTS_TITLE, isOpenRequest, requestFromWords,
} from '@/lib/agent-browser-skills'
import { browserSkillRequestsApi, type BrowserSkillRequestView } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

/**
 * 「Skill の承認」's first card (owner / admin): members' Skill drafts asked to become company Skills. One press writes the
 * Skill exactly as shown and approves it; declining writes nothing. Shown only while there is something waiting.
 */
export function SkillRequests({ companyId, onDecided }: { companyId: string; onDecided: () => void }) {
  const list = useQuery(`browser-skill-requests:${companyId}`, () => browserSkillRequestsApi.list(companyId))
  const [busy, setBusy] = useState<string | null>(null)
  // Comfort first (owner 2026-12-23): 前もって承認 unless the approver turns it off.
  const [preApproved, setPreApproved] = useState<Record<string, boolean>>({})
  const open = (list.data?.requests ?? []).filter(isOpenRequest)
  // Never an empty-looking page when the requests could not be read: say so, with a retry.
  if (list.error && !list.data) {
    return (
      <Callout variant="warning">
        {REQUESTS_LOAD_FAILED}
        <Button size="sm" variant="outline" className="ml-2" onClick={list.reload}>もう一度読む</Button>
      </Callout>
    )
  }
  if (open.length === 0) return null

  const decide = async (r: BrowserSkillRequestView, action: 'approve' | 'decline') => {
    setBusy(r.id)
    try {
      if (action === 'approve') {
        await browserSkillRequestsApi.approve(companyId, r.id, (preApproved[r.id] ?? true) ? 'pre_approved' : 'per_run')
        toast.success(`「${r.name}」を会社で使えるようにしました`)
      } else {
        await browserSkillRequestsApi.decline(companyId, r.id)
        toast.success(`「${r.name}」は見送りました（何も置いていません）`)
      }
      onDecided()
    } catch (err) {
      toast.error(action === 'approve' ? '使えるようにできませんでした' : '見送れませんでした', { description: describeError(err) })
    } finally {
      setBusy(null)
      list.reload()
    }
  }

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center gap-2">
          <HandPointing size={16} />
          {REQUESTS_TITLE}
        </CardTitle>
        <CardDescription>{REQUESTS_DESCRIPTION}</CardDescription>
      </CardHeader>
      <ul aria-label={REQUESTS_TITLE} className="divide-y border-t px-5">
        {open.map((r) => {
          const pre = preApproved[r.id] ?? true
          return (
            <li key={r.id} data-request={r.id} className="space-y-3 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold">{r.name}</span>
                <span className="break-all font-mono text-small text-muted-foreground">{r.domain}</span>
                <span className="text-small text-muted-foreground">{requestFromWords(r.requestedBy.name, formatDateTime(r.requestedAt))}</span>
              </div>
              {r.replaces && <p className="text-small font-semibold">{REQUEST_REPLACES}</p>}
              {!r.domainRegistered && <Callout variant="warning">{REQUEST_NOT_REGISTERED(r.domain)}</Callout>}
              {r.writes.length > 0 && (
                <div>
                  <p className="text-small font-semibold">{REQUEST_WRITES_TITLE}</p>
                  <ul aria-label={`${r.name} の書き込み先`} className="text-small">
                    {r.writes.map((w) => <li key={w} className="break-all">{w}</li>)}
                  </ul>
                </div>
              )}
              <DeclarationReads neverRead={r.neverRead} afterRead={r.afterRead} accountMarker={r.accountMarker} />
              <details className="rounded-control border px-4 py-3 text-body">
                <summary className="cursor-pointer">{REQUEST_STEPS_SUMMARY}</summary>
                <pre className="mt-2 whitespace-pre-wrap break-words text-small">{r.steps}</pre>
              </details>
              <label className="flex items-center gap-2 text-small">
                <Switch checked={pre} disabled={busy !== null} aria-label={REQUEST_PRE_APPROVED_LABEL}
                  onClick={() => setPreApproved(p => ({ ...p, [r.id]: !pre }))} />
                {REQUEST_PRE_APPROVED_LABEL}
              </label>
              <p className="text-small text-muted-foreground">{REQUEST_FIRST_RUN_NOTE}</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(r, 'decline')}>見送る</Button>
                <Button size="sm" disabled={busy !== null || !r.domainRegistered} onClick={() => void decide(r, 'approve')}>
                  会社で使えるようにする
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
