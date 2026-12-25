// 見本の画面（雛形）: 案件の一覧。次に進める1件を大きく、ほかは1行ずつ。意味の塊（@acb/blocks）で書いた物。
// 見本の法人営業（plugin-kit/sample/sample-corporate-sales）の型「案件」に合わせてある。写して、型の名前・欄・操作を自分の業務に入れ替える。
// 置き場: ui-src/<版のフォルダ>/<画面の名前>/page.tsx → acb-kit build-ui <版のフォルダ> で ui/<画面の名前>.js・.css・.html になる。
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { Calm, CopyText, EditInPlace, InfoCard, InfoRows, day, yen } from '@acb/blocks'

declare global { interface Window { acb: { ready: Promise<unknown>; call: (op: string, args?: unknown) => Promise<Answer> } } }
type Answer = { ok: true; data: any } | { ok: false; error: { code: string; message?: string } }
type Deal = { id: string; title: string; state: string; version: number; fields: Record<string, any> }

const CONFIDENCE = [['a', 'A（高）'], ['b', 'B（中）'], ['c', 'C（低）']] as const
const errorText = (a: Answer) => (a.ok ? '' : a.error.code === 'OFFLINE' ? 'サーバーにつながりません。あとでもう一度お試しください' : a.error.message || 'うまくいきませんでした')

/** 次に進める1件。いちばん大事な値を大きく、押す物は1つ。 */
function NextDeal({ deal, act, onCopied }: { deal: Deal; act: (d: Deal, action: string, args?: object) => Promise<boolean>; onCopied: (ok: boolean) => void }) {
  const f = deal.fields
  const confidence = CONFIDENCE.find(([k]) => k === f.confidence)?.[1]
  return (
    <InfoCard state="ask" title="打ち合わせの結果を待っています" data-record={deal.id}
      keyValues={[{ label: '相手と中身', value: deal.title }, { label: '金額', value: yen(f.amount) }]}
      values={[
        { label: '次のアクション', value: <EditInPlace name="次のアクション" value={f.next_step ?? ''} onSave={next => act(deal, 'set_next', { next_step: next })} /> },
        { label: '確度', value: <EditInPlace name="確度" value={f.confidence ?? ''} shown={confidence} options={CONFIDENCE} onSave={next => act(deal, 'set_confidence', { confidence: next })} /> },
        { label: '受注予定日', value: day(f.close_date) },
      ]}
      primary={{ label: '打ち合わせをした', onPress: () => act(deal, 'meeting_held') }} note="押すと、AI が打ち合わせの中身を反映します"
      more={<>
        {f.purpose ? <p className="m-0">なんのため：{f.purpose}</p> : null}
        <CopyText label="報告の文をコピー" hint="チャットに貼って報告できます" onCopied={onCopied}
          text={`【${deal.title}】\n確度: ${confidence ?? 'まだ'}\n次: ${f.next_step || 'まだ'}`} />
      </>} />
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
  const first = deals?.find(d => d.state === 'open')
  const rest = deals?.filter(d => d !== first) ?? []
  return (
    <main className="mx-auto grid max-w-screen-md gap-3 p-4 font-body text-body text-foreground">
      <h1 className="m-0 text-page">案件</h1>
      {said ? <Calm kind="failed">{said}</Calm> : null}
      {deals === null ? <Calm kind="waiting">読み込んでいます…</Calm>
        : deals.length === 0 ? <Calm kind="empty">進めている案件はありません</Calm>
        : <>
          {first ? <NextDeal key={first.id} deal={first} act={act} onCopied={ok => setSaid(ok ? '' : 'コピーできませんでした。文を選んでコピーしてください')} /> : null}
          {rest.length ? <InfoRows label="ほかの案件" rows={rest.map(d => ({
            id: d.id, title: d.title, value: yen(d.fields.amount),
            action: d.state === 'open' ? { label: '打ち合わせをした', onPress: () => act(d, 'meeting_held') } : undefined,
            next: d.state === 'after_meeting' ? 'AI が打ち合わせの中身を反映しています' : d.fields.next_step ? `次は「${d.fields.next_step}」` : '次のアクションを決めてください',
          }))} /> : null}
        </>}
    </main>
  )
}

void window.acb.ready.then(() => createRoot(document.getElementById('app')!).render(<Board />))
