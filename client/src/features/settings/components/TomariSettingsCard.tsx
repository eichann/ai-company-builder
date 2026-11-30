// 設定 → AI に任せること → とまり (とまり design §4-4, §2-1, piece T14): 「とまりを使う」 (on by default; off hides everything
// of とまり), 「とまりが覚え直すまでの長さ」 (4 steps) and the key that calls とまり, all this PC's and the member's own (main
// keeps them per account). Each applies at once. The line beside the length is the agent's own answer
// (tomariCompactionNote); the key is caught in place by pressing it. An agent とまり cannot run on gets one line instead.
import { useState, useSyncExternalStore } from 'react'
import { WarningCircle } from '@phosphor-icons/react'
import { Button, Callout, Card, SubHeading, Switch } from '../../../shared/ui/primitives'
import { CONTEXT_COMPACTION_LENGTHS, type ContextCompactionLength } from '../../../../shared/agents/context-compaction'
import { defaultTomariCallKey, formatCallKey, tomariCompactionNote } from '../../../../shared/tomari-settings'
import { WATCH_NAME } from '../../../../shared/thing-words'
import { agentDescriptor } from '../../../../shared/agents/registry'
import { tomariAgentRefusal } from '../../../../shared/tomari-tools'
import { voiceShortcut } from '../../voice/voiceShortcut'
import { useTomariSettings } from '../hooks/useTomariSettings'
import { catchCallKey } from '../tomariCallKey'

const LENGTH_WORDS: Record<ContextCompactionLength, { label: string; note: string }> = {
  short: { label: '短め', note: 'こまめに覚え直します。答えが速く、費用も少なめ。前の細かい話は忘れやすくなります' },
  normal: { label: 'ふつう', note: 'はじめの値です' },
  long: { label: '長め', note: '長い話を覚えたまま続けます。答えが少し遅く、費用も増えます' },
  longest: { label: 'とても長め', note: 'その AI の上限近くまで覚えたままにします' },
}

const MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)

/**
 * 「とまりを使う」 whenever someone is signed in (so it can be turned back on); the rest only where main's one gate shows
 * とまり in this company.
 */
export function TomariSettingsCard({ companyId }: { companyId: string }) {
  const { loadRef, view, shown, error, busy, change } = useTomariSettings(companyId)
  const voiceKey = useSyncExternalStore(voiceShortcut.subscribe, voiceShortcut.getSnapshot)
  const [catching, setCatching] = useState(false)
  const [keyError, setKeyError] = useState<string | null>(null)

  if (!view) {
    return <div ref={loadRef}>{error && <Callout tone="danger" role="alert">{error}</Callout>}</div>
  }
  const length = view.settings.compaction
  const note = tomariCompactionNote(view)
  const callKey = view.settings.callKey ?? defaultTomariCallKey(MAC)
  const enabled = view.settings.enabled
  const agent = agentDescriptor(view.agentId)
  const agentRefusal = agent ? tomariAgentRefusal(agent.capabilities) : null

  return (
    <Card className="space-y-4 p-5">
      <div data-tomari-settings ref={loadRef} className="space-y-4">
        <SubHeading>{WATCH_NAME}</SubHeading>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p id="tomari-enabled-label" className="text-body font-medium text-text">とまりを使う</p>
            <p id="tomari-enabled-note" className="mt-1 text-small leading-relaxed text-text-muted">
              切ると、とまりの会話・受け箱の「とまりに話しかける」・呼ぶキー・頼んだこと・とまりからの通知が出なくなります。とまりが覚えていることは消えません。この設定はあなただけのもので、このパソコンの中にあります。
            </p>
          </div>
          <Switch on={enabled} label="とまりを使う" describedBy="tomari-enabled-note" disabled={busy} onToggle={() => void change({ enabled: !enabled })} className="" />
        </div>
        {enabled && agentRefusal && <p data-tomari-agent-refusal className="text-small text-text-muted">{agentRefusal}</p>}
        {!(enabled && shown) ? (error && <Callout tone="danger" role="alert">{error}</Callout>) : <>
        <div className="border-t border-[color:var(--color-border)] pt-4">
          <p id="tomari-length-label" className="text-body font-medium text-text">とまりが覚え直すまでの長さ</p>
          <p className="mt-1 text-small leading-relaxed text-text-muted">
            会話が長くなると、AI の頭の中だけを自動でまとめ直します。画面の会話とあなたの言葉は、全部そのまま残ります。頼んだことの一覧と、ほかの相談に伝えたことは、まとめ直したあとも、そのまま AI に渡し直します。この設定はあなただけのもので、このパソコンの中にあります。
          </p>
        </div>
        <div role="radiogroup" aria-labelledby="tomari-length-label" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {CONTEXT_COMPACTION_LENGTHS.map(id => (
            <button key={id} type="button" role="radio" aria-checked={length === id} disabled={busy}
              onClick={() => { if (id !== length) void change({ compaction: id }) }}
              className={`rounded-control border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring ${length === id ? 'border-selected-border bg-selected-bg' : 'border-border-control hover:bg-surface-sunken'}`}>
              <span className="block text-body font-strong text-text">{LENGTH_WORDS[id].label}</span>
              <span className="block text-caption text-text-muted">{LENGTH_WORDS[id].note}</span>
            </button>
          ))}
        </div>
        <div data-tomari-compaction-note={note.kind}>
          {note.kind === 'not-in-effect'
            ? <Callout tone="warning" title={note.title}>{note.text}</Callout>
            : note.kind === 'cannot-confirm' || note.kind === 'not-used'
              ? <Callout tone="info" title={note.title}>{note.text}</Callout>
              : <p className="text-caption text-text-subtle">{note.text}</p>}
        </div>
        {error && <Callout tone="danger" role="alert">{error}</Callout>}

        <div className="space-y-1.5 border-t border-[color:var(--color-border)] pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body font-medium text-text">とまりを呼ぶキー</span>
            <button type="button" data-tomari-call-key aria-label={catching ? 'とまりを呼ぶキーを押してください' : `とまりを呼ぶキー ${formatCallKey(callKey, MAC)}（押すと変えられます）`}
              disabled={busy}
              onClick={() => { setCatching(true); setKeyError(null) }}
              onBlur={() => setCatching(false)}
              onKeyDown={event => {
                if (!catching) return
                event.preventDefault()
                event.stopPropagation()
                if (event.key === 'Escape') { setCatching(false); return }
                const caught = catchCallKey({ key: event.key, code: event.code, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, repeat: event.repeat }, voiceKey)
                if (!caught) return
                if ('refused' in caught) { setKeyError(caught.refused); return }
                setCatching(false)
                setKeyError(null)
                void change({ callKey: caught.key })
              }}
              className={`rounded-control border px-3 py-1 font-mono text-small transition-colors focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring ${catching ? 'border-selected-border bg-selected-bg text-text' : 'border-border-control bg-surface-sunken text-text hover:bg-surface-raised'}`}>
              {catching ? 'キーを押してください（Esc でやめる）' : formatCallKey(callKey, MAC)}
            </button>
            {view.settings.callKey && !catching && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setKeyError(null); void change({ callKey: null }) }}>はじめのキーに戻す</Button>
            )}
          </div>
          <p className="text-caption text-text-subtle">キーを押すと、変えられます。まずはアプリの中だけで効きます。</p>
          {keyError && (
            <p role="alert" className="flex items-center gap-1 text-small text-warning-text">
              <WarningCircle size={13} weight="fill" aria-hidden className="shrink-0" />{keyError}
            </p>
          )}
        </div>
        </>}
      </div>
    </Card>
  )
}
