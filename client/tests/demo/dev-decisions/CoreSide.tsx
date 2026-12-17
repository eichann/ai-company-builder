/**
 * DEMO ONLY. The core app's side of the dev-decisions demo: what opens beside the plugin's screen when it asks
 * (`ui.open`, the PROPOSED `consult.open`). Drawn with the app's own parts — the approval card (`ApprovalCard`, the
 * core's: approving happens only here, never in the plugin's frame) and the design-system primitives.
 */
import { useState } from 'react'
import { X } from '@phosphor-icons/react'
import { ApprovalCard } from '../../../src/features/chat/components/ApprovalCard'
import { Button, Callout } from '../../../src/shared/ui/primitives'

export type SideContent =
  | { kind: 'approval'; approvalId: string }
  | { kind: 'consultation'; recordId: string }
  | { kind: 'consult'; title: string; ask: string }
  | { kind: 'file'; path: string }

const HEADING: Record<SideContent['kind'], string> = {
  approval: '承認のお願い（高橋さんの画面）',
  consultation: 'AIへの相談',
  consult: 'AIへの相談（新しく始める）',
  file: 'ファイル',
}

/** The consultations the 変更届 come from (fictional, short). */
const CONSULTATIONS: Record<string, { title: string; lines: Array<[string, string]> }> = {
  'consult-c0108a': {
    title: 'Windows で開発モードを使うには',
    lines: [
      ['小林', 'Windows の人にも開発モードを開いてほしい。でも AI の作業はまだ囲えない。'],
      ['AI', '案は2つです。A：Windows では開発モードごと隠す。B：開けるが AI の番だけ動かさない。判定は「囲えるか」を1か所で。'],
      ['高橋', 'B で。OS の名前で分けると判定が散るので、「囲えるか」1か所にする。'],
      ['AI', '決まったことを変更届にします（プラグインとFDE に D-0062 を足す。テストはこれから）。'],
    ],
  },
  'consult-c0104a': {
    title: '決定のずれをどう防ぐか',
    lines: [['高橋', '動きの正本はコード。決まりはテストの名前で持つ。外には「なぜ・これから・捨てた案」だけ。'], ['AI', 'D-0012（設計メモに書く）を D-0061 で置き換える変更届にします。']],
  },
}

export function CoreSide({ companyId, content, onClose }: { companyId: string; content: SideContent; onClose: () => void }) {
  return (
    <aside aria-label={HEADING[content.kind]} style={{ width: 440 }} className="flex flex-shrink-0 flex-col border-l border-border bg-surface-raised">
      <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <h2 className="flex-1 text-title">{HEADING[content.kind]}</h2>
        <button type="button" aria-label="閉じる" onClick={onClose} className="rounded-control p-1 text-text-muted hover:bg-surface-sunken"><X size={16} /></button>
      </header>
      <div className="flex-1 overflow-auto p-4">
        {content.kind === 'approval' && (
          <>
            <p className="mb-3 text-small text-text-muted">承認は本体の画面でだけできます。プラグインの画面は、このカードを開くだけです。</p>
            <ApprovalCard card={{ id: `side-${content.approvalId}`, companyId, conversationId: null, approvalId: content.approvalId, origin: 'shown', at: '2026-12-17T05:07:00.000Z' }} />
            <Callout tone="info" className="mt-3" title="本体に足す案">
              今の承認カードは、つなぎ先（外の CRM など）への書き込みにだけ出ます。会社のフォルダの話題ファイルへの差分を、このカードで承認できるようにする案です。
            </Callout>
          </>
        )}
        {content.kind === 'consultation' && <ConsultationPeek recordId={content.recordId} />}
        {content.kind === 'consult' && <Consult title={content.title} ask={content.ask} />}
        {content.kind === 'file' && (
          <Callout tone="info" title="本体がファイルを開きます">
            <span className="break-all">{content.path}</span>
          </Callout>
        )}
      </div>
    </aside>
  )
}

function ConsultationPeek({ recordId }: { recordId: string }) {
  const c = CONSULTATIONS[recordId]
  if (!c) return <p className="text-small text-text-muted">この相談は見本にありません。</p>
  return (
    <div className="flex flex-col gap-3">
      <p className="text-title">{c.title}</p>
      {c.lines.map(([who, text], i) => (
        <div key={i} className={who === 'AI' ? 'text-body' : 'rounded-control bg-surface-sunken px-3 py-2 text-body'}>
          <p className="text-caption text-text-muted">{who === 'AI' ? 'AI' : `${who}さん`}</p>
          <p>{text}</p>
        </div>
      ))}
    </div>
  )
}

function Consult({ title, ask }: { title: string; ask: string }) {
  const [text, setText] = useState(ask)
  const [sent, setSent] = useState(false)
  return (
    <div className="flex flex-col gap-3">
      <p className="text-small text-text-muted">話題：{title}</p>
      <label className="flex flex-col gap-1 text-small">
        <span className="text-text-muted">頼みたいこと（画面が入れました。直してから送れます）</span>
        <textarea value={text} onChange={e => setText(e.target.value)} rows={12}
          className="rounded-control border border-border-control bg-surface px-2.5 py-2 text-body" />
      </label>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => setSent(true)} disabled={sent}>送る</Button>
      </div>
      {sent && <Callout tone="info">見本なので、ここでは AI に送りません。本番では、この相談が始まります。</Callout>}
    </div>
  )
}
