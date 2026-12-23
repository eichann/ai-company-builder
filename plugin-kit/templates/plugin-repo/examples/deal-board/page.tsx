// 見本の画面（雛形）: 案件の一覧を、キットの部品（@acb/ui）と意味の塊（@acb/blocks）で書いた物。
// 見本の法人営業（plugin-kit/sample/sample-corporate-sales）の型「案件」に合わせてある。写して、型の名前・欄・操作を自分の業務に入れ替える。
// 置き場: ui-src/<版のフォルダ>/<画面の名前>/page.tsx → acb-kit build-ui <版のフォルダ> で ui/<画面の名前>.js・.css・.html になる。
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { Badge, Button, Card } from '@acb/ui'
import { Calm, CopyText, EditInPlace, Fold } from '@acb/blocks'

declare global { interface Window { acb: { ready: Promise<unknown>; call: (op: string, args?: unknown) => Promise<Answer> } } }
type Answer = { ok: true; data: any } | { ok: false; error: { code: string; message?: string } }
type Deal = { id: string; title: string; state: string; version: number; fields: Record<string, any> }

const STATE_LABELS: Record<string, string> = { open: '進めている', after_meeting: '打ち合わせのあと' }
const CONFIDENCE = [['a', 'A（高）'], ['b', 'B（中）'], ['c', 'C（低）']] as const
const errorText = (a: Answer) => (a.ok ? '' : a.error.code === 'OFFLINE' ? 'サーバーにつながりません。あとでもう一度お試しください' : a.error.message || 'うまくいきませんでした')

function DealCard({ deal, act, correct, onCopied }: { deal: Deal; act: (d: Deal, action: string, args?: object) => Promise<boolean>; correct: (d: Deal, fields: Record<string, unknown>) => Promise<boolean>; onCopied: (ok: boolean) => void }) {
  const [open, setOpen] = React.useState(false)
  const f = deal.fields
  const aiTurn = deal.state === 'after_meeting'
  return (
    <Card className="grid gap-2 p-4" data-record={deal.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-title">{deal.title}</strong>
        <Badge tone={aiTurn ? 'ai' : 'muted'}>{STATE_LABELS[deal.state] ?? deal.state}</Badge>
      </div>
      {aiTurn
        ? <Calm kind="waiting">AI が打ち合わせの中身を反映しています</Calm>
        : <>
          <div className="flex flex-wrap items-baseline gap-2"><span className="text-small text-muted-foreground">確度</span>
            <EditInPlace name="確度" value={f.confidence ?? ''} shown={CONFIDENCE.find(([k]) => k === f.confidence)?.[1]} options={CONFIDENCE}
              onSave={next => correct(deal, { confidence: next })} /></div>
          <div className="flex flex-wrap items-baseline gap-2"><span className="text-small text-muted-foreground">次のアクション</span>
            <EditInPlace name="次のアクション" value={f.next_step ?? ''} onSave={next => correct(deal, { next_step: next })} /></div>
        </>}
      <Fold open={open} onOpenChange={setOpen} title="くわしく" summary={f.close_date ? `受注予定 ${f.close_date}` : undefined}>
        <div className="grid gap-2 pt-1">
          <p className="m-0 text-small">なんのため: {f.purpose || 'まだ書いていません'}</p>
          <CopyText label="報告の文をコピー" hint="チャットに貼って報告できます" onCopied={onCopied}
            text={`【${deal.title}】\n確度: ${CONFIDENCE.find(([k]) => k === f.confidence)?.[1] ?? 'まだ'}\n次: ${f.next_step || 'まだ'}`} />
        </div>
      </Fold>
      {deal.state === 'open' ? <div><Button variant="outline" onClick={() => void act(deal, 'meeting_held')}>打ち合わせをした</Button></div> : null}
    </Card>
  )
}

function Board() {
  const [deals, setDeals] = React.useState<Deal[] | null>(null)
  const [said, setSaid] = React.useState('')
  const load = React.useCallback(async () => {
    const a = await window.acb.call('records.query', { type: 'deal', state: ['open', 'after_meeting'], limit: 50 })
    // A failed read keeps what is on screen (and says so); only the first read shows nothing.
    if (!a.ok) { setSaid(errorText(a)); setDeals(now => now ?? []); return }
    setDeals(a.data.records)
  }, [])
  React.useEffect(() => { void load() }, [load])
  const act = async (deal: Deal, action: string, args?: object) => {
    const a = await window.acb.call('records.act', { recordId: deal.id, action, expectedVersion: deal.version, ...(args ? { args } : {}) })
    // Refused or failed: say so and leave the screen as it is, so what was typed stays where it was typed.
    if (!a.ok) { setSaid(errorText(a)); return false }
    setSaid('')
    await load()
    return true
  }
  // A field the outside CRM owns (確度・次のアクション): corrected through the update operation, the CRM first and then
  // ACB (records.correct, bridge 4), on the person's press only; one that asks first becomes an approval request.
  const correct = async (deal: Deal, fields: Record<string, unknown>) => {
    const a = await window.acb.call('records.correct', { recordId: deal.id, operation: 'update_deal', expectedVersion: deal.version, fields })
    if (!a.ok && a.error.code === 'APPROVAL_REQUIRED') {
      const asked = await window.acb.call('approvals.request', { recordId: deal.id, operation: 'update_deal', input: { expectedVersion: deal.version, fields } })
      setSaid(asked.ok ? '承認をお願いしました（承認されるまで変わりません）' : errorText(asked))
      return asked.ok
    }
    if (!a.ok) { setSaid(errorText(a)); return false }
    setSaid('')
    await load()
    return true
  }
  return (
    <main className="mx-auto grid max-w-screen-md gap-3 p-4 font-body text-body text-foreground">
      <h1 className="m-0 text-page">案件</h1>
      {said ? <Calm kind="failed">{said}</Calm> : null}
      {deals === null ? <Calm kind="waiting">読み込んでいます…</Calm>
        : deals.length === 0 ? <Calm kind="empty">進めている案件はありません</Calm>
        : deals.map(d => <DealCard key={d.id} deal={d} act={act} correct={correct} onCopied={ok => setSaid(ok ? '' : 'コピーできませんでした。文を選んでコピーしてください')} />)}
    </main>
  )
}

void window.acb.ready.then(() => createRoot(document.getElementById('app')!).render(<Board />))
