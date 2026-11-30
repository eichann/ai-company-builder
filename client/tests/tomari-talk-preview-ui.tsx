// chat-header-ui.html?tomari=1&talk=1 (piece T11), beside the chat: the parts of the real screen とまり's ways to call it
// meet — 受け箱's top with 「とまりに話しかける」, two other fields, ［探す］ opening the real ⌘K palette — and the strip.
import { useState } from 'react'
import type { TomariCalls } from '../src/features/tomari/hooks/useTomariSlot'
import { FindPalette } from '../src/features/search/components/FindPalette'
import { runCommand } from '../src/shared/commands/commands'

/**
 * ?talk=1 (T11): beside the chat, a stand-in for 受け箱's top with 「とまりに話しかける」, two other fields of the screen (one
 * that handles the call key itself), and ［探す］ opening the real ⌘K palette with とまり's row; the strip over all.
 */
export function TomariTalkPreview({ calls }: { calls: TomariCalls | null }) {
  const [palette, setPalette] = useState(false)
  return (
    <div className="flex h-full w-[360px] flex-shrink-0 flex-col gap-2 overflow-auto border-r border-[color:var(--color-border)] bg-bg p-2" data-talk-preview>
      <section aria-label="受け箱の頭（プレビュー）" className="rounded-control border border-[color:var(--color-border)] bg-surface-raised">
        <p className="px-3 pt-2 text-small font-strong text-text">気になることはありません</p>
        {calls?.box}
      </section>
      <label className="text-small text-text">ほかの入力欄<textarea aria-label="ほかの入力欄" className="block w-full border border-border-control" /></label>
      <label className="text-small text-text">キーを自分で使う欄
        <textarea aria-label="キーを自分で使う欄" className="block w-full border border-border-control"
          onKeyDown={e => { if (e.code === 'Space' && (e.metaKey || e.ctrlKey) && e.shiftKey) e.preventDefault() }} />
      </label>
      <button type="button" onClick={() => setPalette(true)} className="self-start text-link">探す</button>
      {palette && (
        <FindPalette onClose={() => setPalette(false)} rootPath="" departmentFolder="" recent={[]} onSelectFile={() => {}} onOpenRecord={() => {}}
          actions={calls ? [calls.palette.action] : []} actionIcon={id => (id === calls?.palette.action.id ? calls.palette.icon : undefined)}
          onAction={id => { if (id === calls?.palette.action.id) void runCommand('tomari.talk') }} />
      )}
      {calls?.strip}
    </div>
  )
}
