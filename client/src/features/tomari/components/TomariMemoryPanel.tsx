import { useState, type ReactNode } from 'react'
import { Trash, X } from '@phosphor-icons/react'
import { InlineText } from '../../../shared/ui/InlineText'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'
import { Button, Callout } from '../../../shared/ui/primitives'
import { TOMARI_MEMORY_TITLE, type MemoRow } from '../model'

interface Props {
  rows: MemoRow[]
  /** Records of the memo the member can no longer read (only counted, never named). */
  unreadable: number
  /** A newer app's file: shown, not changed here. */
  readOnly: boolean
  /** The file did not read as saved (restored from its backup, or started empty). */
  health: 'ok' | 'restored' | 'unreadable'
  face: ReactNode
  /** What the last press did, or why it did not. */
  said: { text: string; ok: boolean } | null
  onClose: () => void
  /** A line fixed in place: null when saved, else why not (shown under the field). */
  onFix: (lineId: string, text: string) => Promise<string | null>
  onForget: (lineId: string) => void
  onForgetAll: () => void
}

/**
 * 「とまりが覚えていること」 (とまり design §4-2): とまり's memo, one line each, fixed by pressing its words (edit in place),
 * ［忘れて］ for one line, 「全部忘れる…」 after a confirmation. The records a line is about show by their titles as the
 * member reads them now; one they cannot read any more is only counted.
 */
export function TomariMemoryPanel({ rows, unreadable, readOnly, health, face, said, onClose, onFix, onForget, onForgetAll }: Props) {
  const [askAll, setAskAll] = useState(false)
  return (
    <section aria-label={TOMARI_MEMORY_TITLE} data-tomari-memory className="absolute inset-0 overflow-auto border-t border-[color:var(--color-border)] bg-surface-raised p-4 shadow-dialog">
      <div className="mb-2 flex items-center gap-2">
        {face}
        <h3 className="text-title font-strong text-text">{TOMARI_MEMORY_TITLE}</h3>
        <span className="flex-1" />
        <button type="button" aria-label="閉じる" onClick={onClose} className="rounded-control p-1 text-text-muted hover:bg-surface-sunken hover:text-text"><X size={14} /></button>
      </div>
      <p className="mb-3 text-small text-text-muted">このパソコンの中だけにあります。文字を押すと、その場で直せます。</p>
      {health !== 'ok' && (
        <Callout tone="warning" className="mb-3">
          {health === 'restored' ? 'とまりの記録の一部が読めなかったため、ひとつ前に保存した分から戻しました。' : 'とまりの記録が読めなかったため、はじめから覚え直しています。'}
        </Callout>
      )}
      {readOnly && <Callout tone="info" className="mb-3">新しい版のアプリで保存されているため、ここでは直せません。</Callout>}
      {said && <p role="status" className={`mb-2 text-small ${said.ok ? 'text-success-text' : 'text-danger-text'}`}>{said.text}</p>}
      {rows.length === 0
        ? <p className="text-small text-text-muted" data-memo-empty>まだ覚えていることはありません。話すうちに、とまりが覚えます。</p>
        : <ul className="space-y-1.5">
          {rows.map(row => (
            <li key={row.id} data-memo-line={row.id} className="rounded-control border border-[color:var(--color-border)] bg-bg px-2 py-1.5">
              <div className="flex items-start gap-2">
                {readOnly
                  ? <span className="min-w-0 flex-1 text-small text-text">{row.text}</span>
                  : <InlineText value={row.text} label="覚えていることを直す" fieldLabel="覚えていること" multiline maxLength={500}
                    className="min-w-0 flex-1 text-small text-text" onSave={draft => onFix(row.id, draft)}>{row.text}</InlineText>}
                {!readOnly && (
                  <button type="button" onClick={() => onForget(row.id)}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-control px-1.5 py-0.5 text-caption text-text-muted hover:bg-surface-sunken hover:text-text">
                    <Trash size={11} aria-hidden />忘れて
                  </button>
                )}
              </div>
              {row.records.length > 0 && (
                <p className="mt-1 flex flex-wrap gap-1 text-caption font-normal text-text-subtle">
                  {row.records.map(r => <span key={r.id} className="rounded-small bg-surface-sunken px-1">{r.title}</span>)}
                </p>
              )}
            </li>
          ))}
        </ul>}
      {unreadable > 0 && <p className="mt-2 text-caption font-normal text-text-subtle" data-memo-unreadable>見られなくなった記録が{unreadable}件あります（件名は出しません）</p>}
      <div className="mt-4 space-y-1 rounded-control bg-surface-sunken p-2.5 text-caption font-normal text-text-muted">
        <p>「忘れて」のあと、とまりは頭の中を新しくして、直したメモと頼んだことの一覧だけを持って続けます。</p>
        <p>画面の会話には、あなたが言ったことが残ります。</p>
        <p>「いつまでに・誰の返事を待つ」などの約束ごとは、サーバーの記録（あなただけに見えるもの）なので、ここで忘れても記録は残ります。</p>
      </div>
      {!readOnly && <Button size="sm" variant="ghost" className="mt-3" onClick={() => setAskAll(true)}>全部忘れる…</Button>}
      <ConfirmDialog isOpen={askAll} title="とまりが覚えていることを全部忘れますか？" danger confirmText="全部忘れる"
        message="会話・メモ・頼んだことの一覧を、このパソコンから消します。やること・返事のお願いなどの記録は消えません。"
        onConfirm={() => { setAskAll(false); onForgetAll() }} onCancel={() => setAskAll(false)} />
    </section>
  )
}
