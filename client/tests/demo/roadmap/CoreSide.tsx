/**
 * DEMO ONLY. The core app's side of the 「ACBでできること・これから」 demo: what opens beside the plugin's screen
 * when it asks (`ui.open`). Drawn with the app's own parts — the approval card (`ApprovalCard`, the core's:
 * approving happens only here, never in the plugin's frame) and the design-system primitives.
 */
import { X } from '@phosphor-icons/react'
import { ApprovalCard } from '../../../src/features/chat/components/ApprovalCard'
import { Callout } from '../../../src/shared/ui/primitives'

export type SideContent =
  | { kind: 'approval'; approvalId: string }
  | { kind: 'file'; path: string }

const HEADING: Record<SideContent['kind'], string> = {
  approval: 'リクエストへの答え（承認）',
  file: 'なぜ（話題のファイル）',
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
            <p className="mb-3 text-small text-text-muted">答えを確かめて承認すると、リクエストした人たちに理由といっしょに届きます。承認は本体の画面でだけできます。</p>
            <ApprovalCard card={{ id: `side-${content.approvalId}`, companyId, conversationId: null, approvalId: content.approvalId, origin: 'shown', at: '2026-12-17T07:10:00.000Z' }} />
          </>
        )}
        {content.kind === 'file' && (
          <Callout tone="info" title="本体がファイルを開きます">
            <span className="break-all">{content.path}</span>
            <p className="mt-2">決めた理由・捨てた案は、会社のフォルダの話題のファイルにあります。この画面は、そこを指すだけです。</p>
          </Callout>
        )}
      </div>
    </aside>
  )
}
