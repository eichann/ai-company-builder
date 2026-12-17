/**
 * DEMO ONLY. The core app's side of the 「ACB開発の地図」 demo: what opens beside the plugin's screen when it asks —
 * a rule document or test of the product repository (PROPOSED `code.open`, read-only) or a topic file of the company
 * folder (today's `ui.open` file). The plugin never restates behaviour; this is where it points. The excerpts are
 * copied from origin/main on 2026-12-17 (a real app would read the file).
 */
import { X } from '@phosphor-icons/react'
import { Callout } from '../../../src/shared/ui/primitives'

export type SideContent =
  | { kind: 'code'; path: string; label: string }
  | { kind: 'file'; path: string }

const EXCERPTS: Record<string, { file: string; text: string }> = {
  '.claude/rules/inbox.md#a-meeting-time-settled-by-her-reply': {
    file: '.claude/rules/inbox.md',
    text: `## A meeting time settled by her reply (owner decision 2026-12-16)

When a 返事のお願い ends with the member's own reply settling a meeting time
(a reply sent from the card, or seen as sent directly — her Sent mail, her
Slack message: continueThread), ACB puts an event on her own calendar,
inviting nobody.

- When her AI is asked (afterOwnReply): her own reply answered a 返事のお願い
  of hers, her 自動で進める is on, ACB may write her calendar, and no time
  was read for this 来た連絡 before (one event per 来た連絡) …
- Reading (the reply-check step on her PC) … read from her reply in the
  context of the incoming mail, no guessing. A stale reading is never put …
- Tests: server/tests/unit/reply-schedules.test.ts ("a meeting time the AI
  chose…", "her calendar is looked at again…", "two of her 来た連絡…",
  "a retry…"), server/tests/integration/threads.test.ts …`,
  },
  '.claude/rules/calendar.md#free-slots-for-the-ai': {
    file: '.claude/rules/calendar.md',
    text: `## Free slots for the AI (owner decision 2026-12-16)

A scheduling mail (the other side offers times, or asks us for some) is
answered with a free slot of the member's own calendar, checked through
ACB's own tool — never an outside tool …`,
  },
}

export function CoreSide({ content, onClose }: { content: SideContent; onClose: () => void }) {
  const heading = content.kind === 'code' ? 'コードの正本（読むだけ）' : '話題のファイル'
  const ex = content.kind === 'code' ? EXCERPTS[content.path] : undefined
  return (
    <aside aria-label={heading} style={{ width: 480 }} className="flex flex-shrink-0 flex-col border-l border-border bg-surface-raised">
      <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <h2 className="flex-1 text-title">{heading}</h2>
        <button type="button" aria-label="閉じる" onClick={onClose} className="rounded-control p-1 text-text-muted hover:bg-surface-sunken"><X size={16} /></button>
      </header>
      <div className="flex flex-1 flex-col gap-3 overflow-auto p-4">
        {content.kind === 'code' && (
          <>
            <p className="text-small text-text-muted">ACB のリポジトリ（main）から、本体が開いています。プラグインの画面は、ここを指すだけで、動きを書き写しません。</p>
            <p className="break-all font-mono text-small">{ex?.file ?? content.path}</p>
            {ex
              ? <pre className="whitespace-pre-wrap rounded-control border border-border bg-surface p-3 font-mono text-small text-text">{ex.text}</pre>
              : <Callout tone="info" title="本体がファイルを開きます"><span className="break-all">{content.path}</span></Callout>}
          </>
        )}
        {content.kind === 'file' && (
          <Callout tone="info" title="本体がファイルを開きます">
            <span className="break-all">{content.path}</span>
            <p className="mt-2">決めた理由・捨てた案の話題のファイルです。地図で決めたことは、ここにも書かれます。</p>
          </Callout>
        )}
      </div>
    </aside>
  )
}
