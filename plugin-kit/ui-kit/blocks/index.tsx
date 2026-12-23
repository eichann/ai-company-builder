// @acb/blocks: the ACB ways of showing an AI's work (trial: names and props may change until two screens share them).
// No business words: a screen passes its values, labels and what a press does. What happens after a press is the
// block's promise: a button cannot be pressed twice while busy, a failed save keeps what was typed, Enter while
// composing Japanese does not save, and focus goes back where it was.
import * as React from 'react'
import { Button } from '../ui/button'
import { Input, Textarea } from '../ui/input'
import { Badge } from '../ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { Icon } from './icon'
import { cn } from '../lib/utils'

/** 押している間は二度押せないボタン（押した後の約束は塊が持つ）。 */
export function BusyButton({ onPress, children, ...p }: Omit<React.ComponentProps<typeof Button>, 'onClick'> & { onPress: () => Promise<unknown> | void }) {
  const [busy, setBusy] = React.useState(false)
  const pressing = React.useRef(false)
  return <Button {...p} disabled={busy || p.disabled} aria-busy={busy || undefined} onClick={async () => {
    if (pressing.current) return
    pressing.current = true
    setBusy(true)
    try { await onPress() } finally { pressing.current = false; setBusy(false) }
  }}>{children}</Button>
}

/** AI の案の帯。押すまで何も変えない。 */
export function AiProposal({ label, children, apply, skip, applyText, skipText }: { label: string; children: React.ReactNode; apply: () => Promise<unknown>; skip: () => Promise<unknown>; applyText: string; skipText: string }) {
  return (
    <div role="group" aria-label={label} className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-dashed border-ai-border bg-ai-bg px-3 py-2 text-small">
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1"><Badge tone="ai"><Icon name="spark" />AI の案</Badge><span>{children}</span></p>
      <div className="flex gap-1"><BusyButton onPress={apply}>{applyText}</BusyButton><BusyButton variant="ghost" onPress={skip}>{skipText}</BusyButton></div>
    </div>
  )
}

/** 前 → 後。変わった時だけ強く。 */
export const BeforeAfter = ({ before, children, changed }: { before?: string | null; children: React.ReactNode; changed: boolean }) => (
  <>{before ? <span className="whitespace-nowrap text-muted-foreground">{before} →</span> : null}{children}<Badge tone={changed ? 'selected' : 'muted'}>{changed ? '変更' : '変わらず'}</Badge></>
)

/** 相談で AI が書き足した印。 */
export const AddedByConsult = ({ text }: { text: string }) => <Badge tone="ai"><Icon name="chat" />{text}</Badge>

/** たたむ。たたんでいる間は要約を出す。 */
export function Fold({ open, onOpenChange, title, summary, label, children, className }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; summary?: string; label?: string; children: React.ReactNode; className?: string }) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className={cn('grid gap-1', className)}>
      <CollapsibleTrigger aria-label={label} className="-ml-1 flex flex-wrap items-center gap-x-1.5 rounded-sm border-0 bg-transparent p-1 text-left text-small text-foreground font-body cursor-pointer hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Icon name={open ? 'down' : 'right'} className="text-muted-foreground" /><span className="font-strong">{title}</span>{!open && summary ? <span className="text-muted-foreground">{summary}</span> : null}
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

/** 見えている値を押すと、その場で入力になる。1行は Enter、複数行は ⌘ / Ctrl + Enter か［直す］。Esc でやめる。変換中の Enter では決めない。失敗したら入れた文を残す。 */
export function EditInPlace({ name, value, shown, long, options, big, empty = 'まだ書いていません', onSave, groupLabel }: {
  name: string; value: string; shown?: string; long?: boolean; options?: readonly (readonly [string, string, string?])[]; big?: boolean; empty?: string; groupLabel?: string
  onSave: (next: string) => Promise<boolean>
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(value)
  const [busy, setBusy] = React.useState(false)
  const back = React.useRef<HTMLButtonElement>(null)
  const field = React.useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  // Back to the value's button once it is drawn again: after React's commit, not on a frame that may come before it.
  const goBack = React.useRef(false)
  React.useEffect(() => {
    if (editing) field.current?.focus()
    else if (goBack.current) { goBack.current = false; back.current?.focus() }
  }, [editing])
  const close = (refocus = true) => { goBack.current = refocus; setEditing(false) }
  // While a save is on its way the editor stays open: a save that came back later must not close a new edit or overwrite it.
  const cancel = () => { if (!busy) close() }
  const save = async (next: string) => {
    if (busy) return
    if (next === value) return close()
    setBusy(true)
    const ok = await onSave(next).catch(() => false).finally(() => setBusy(false))
    if (ok) return close()
    setDraft(next) // 失敗: 入れた文はそのまま、入れていた所へ戻る
    requestAnimationFrame(() => field.current?.focus())
  }
  if (!editing) {
    return (
      <button ref={back} type="button" aria-label={`${name}を直す`} title="押すと、ここで直せます" data-empty={!value || undefined}
        onClick={() => { setDraft(value); setEditing(true) }}
        className={cn('group -mx-1.5 inline-flex max-w-full items-baseline gap-1.5 rounded-sm border border-dashed border-transparent bg-transparent px-1.5 text-left font-body text-body text-foreground whitespace-pre-wrap break-words cursor-text hover:border-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          !value && 'text-text-subtle', big && 'text-heading font-strong')}>
        <span>{shown ?? (value || empty)}</span><Icon name="pen" className="self-center text-text-subtle group-hover:text-link" />
      </button>
    )
  }
  if (options) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span role="group" aria-label={groupLabel ?? name} className="inline-flex flex-wrap gap-1">
          {options.map(([k, label, title]) => (
            <Button key={k} size="sm" variant={k === value ? 'default' : 'outline'} aria-pressed={k === value} title={title} disabled={busy}
              ref={(k === (value || options[0][0])) ? (field as unknown as React.Ref<HTMLButtonElement>) : undefined} onClick={() => void save(k)}>{label}</Button>
          ))}
        </span>
        <Button variant="ghost" onClick={cancel} disabled={busy}>やめる</Button>
      </span>
    )
  }
  const keys = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') { e.preventDefault(); cancel() }
    if (e.key === 'Enter' && (!long || e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(e.currentTarget.value.replace(/\s+$/, '')) }
  }
  return (
    <span className={cn('w-full gap-1.5', long ? 'grid justify-items-start' : 'inline-flex flex-wrap items-center')}>
      {long
        ? <Textarea ref={field} aria-label={name} rows={Math.max(2, draft.split('\n').length + 1)} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={keys} readOnly={busy} aria-busy={busy || undefined} />
        : <Input ref={field} aria-label={name} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={keys} readOnly={busy} aria-busy={busy || undefined} className="flex-1" />}
      <span className="inline-flex gap-1">
        <Button disabled={busy} onClick={() => void save(draft.replace(/\s+$/, ''))}>直す</Button>
        <Button variant="ghost" onClick={cancel} disabled={busy}>やめる</Button>
      </span>
    </span>
  )
}

/** 待ち・空・失敗の一言（言葉は呼び手が渡す。アプリの言葉は thing-words の CALM）。 */
export const Calm = ({ kind, children }: { kind: 'waiting' | 'empty' | 'failed'; children: React.ReactNode }) => (
  <p role={kind === 'failed' ? 'alert' : kind === 'waiting' ? 'status' : undefined}
    className={cn('m-0 text-small', kind === 'failed' ? 'text-danger-text' : 'text-muted-foreground')}>{children}</p>
)

export { Icon, type IconName } from './icon'

/** 貼る文の見本とコピー。コピーできない時の一言は呼び手が出す。 */
export function CopyText({ text, label, hint, onCopied }: { text: string; label: string; hint: string; onCopied: (ok: boolean) => void }) {
  const button = React.useRef<HTMLButtonElement>(null)
  const copy = () => {
    const box = document.createElement('textarea')
    box.value = text
    box.setAttribute('aria-hidden', 'true')
    box.className = 'fixed left-0 top-0 opacity-0 pointer-events-none'
    document.body.append(box)
    box.select()
    let ok = false
    try { ok = document.execCommand('copy') } catch { ok = false }
    box.remove()
    button.current?.focus()
    onCopied(ok)
  }
  return (
    <>
      <div className="w-full max-h-post overflow-y-auto box-border whitespace-pre-wrap break-words rounded-lg border border-solid border-border bg-card px-4 py-3 text-small shadow-card select-text">{text}</div>
      <p className="m-0 text-small text-muted-foreground">{hint}</p>
      <Button ref={button} onClick={copy}><Icon name="copy" />{label}</Button>
    </>
  )
}
