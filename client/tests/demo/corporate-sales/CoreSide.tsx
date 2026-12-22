/**
 * DEMO ONLY. The core app's side of the demo: what opens beside the plugin's screen when it asks
 * (`ui.open`, the PROPOSED `consult.open`). Drawn with the app's own parts — the approval card
 * (`ApprovalCard`, the core's: approving happens only here, never in the plugin's frame), the record
 * card (`RecordCard`) and the design-system primitives.
 */
import { useState } from 'react'
import { X } from '@phosphor-icons/react'
import { ApprovalCard } from '../../../src/features/chat/components/ApprovalCard'
import { RecordCard } from '../../../src/features/records/components/RecordCard'
import { Button, Callout } from '../../../src/shared/ui/primitives'
import { ExpectedResultSlot } from './ExpectedResultSlot'

export type SideContent =
  | { kind: 'approval'; approvalId: string }
  | { kind: 'record'; recordId: string }
  | { kind: 'consult'; recordId: string; title: string; ask: string }
  | { kind: 'file'; path: string }

const HEADING: Record<SideContent['kind'], string> = {
  approval: '承認のお願い（森さんの画面で見たとき）',
  record: '記録',
  consult: 'AIへの相談',
  file: 'ファイル',
}

export function CoreSide({ companyId, rootPath, content, onClose }: { companyId: string; rootPath: string; content: SideContent; onClose: () => void }) {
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
            <ApprovalCard card={{ id: `side-${content.approvalId}`, companyId, conversationId: null, approvalId: content.approvalId, origin: 'shown', at: '2026-12-17T09:04:00.000Z' }} />
            <ExpectedResultSlot />
          </>
        )}
        {content.kind === 'record' && <RecordCard companyId={companyId} rootPath={rootPath} recordId={content.recordId} />}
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

function Consult({ title, ask }: { title: string; ask: string }) {
  const [text, setText] = useState(ask)
  const [sent, setSent] = useState(false)
  return (
    <div className="flex flex-col gap-3">
      <p className="text-small text-text-muted">話題：{title}</p>
      <label className="flex flex-col gap-1 text-small">
        <span className="text-text-muted">頼みたいこと（画面が入れました。直してから送れます）</span>
        <textarea value={text} onChange={e => setText(e.target.value)} rows={5}
          className="rounded-control border border-border-control bg-surface px-2.5 py-2 text-body" />
      </label>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => setSent(true)} disabled={sent}>送る</Button>
      </div>
      {sent && <Callout tone="info">見本なので、ここでは AI に送りません。本番では、この相談が始まります。</Callout>}
    </div>
  )
}
