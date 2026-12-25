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
import { companyDayText, parseCompanyDay } from '../../../shared/core/company-day'
import { yenFromDigits, yenText } from '../../../shared/core/money'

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

/** 金額と日付の書き方：23100 →「23,100円」、2027-01-22 →「2027年1月22日（金）」。読めない形は、推し量らず元のまま。 */
export function yen(v: unknown): string {
  const read = typeof v === 'number' ? yenFromDigits(v) : null
  return read === null ? (v == null ? '' : String(v)) : yenText(read)
}
export function day(v: string | null | undefined): string {
  const read = parseCompanyDay(v)
  return read === null ? (v ?? '') : `${companyDayText(read)}（${'日月火水木金土'[new Date(`${read}T00:00Z`).getUTCDay()]}）`
}

export interface InfoValue { label: string; value: React.ReactNode; /** 値の出どころ */ from?: React.ReactNode; /** 見てもらう値（色が付く） */ look?: boolean; /** 長い文（項目名が上） */ long?: boolean }
export interface InfoPress { label: string; onPress: () => Promise<unknown> | void; /** 赤。消す時だけ */ danger?: boolean; disabled?: boolean }
const isThere = (v: InfoValue) => v.value !== null && v.value !== undefined && v.value !== '' && v.value !== false
const MARKS = { ask: ['bg-primary', '›'], running: ['border-2 border-dotted border-primary', ''], done: ['bg-success-icon', '✓'], awaiting: ['bg-awaiting-icon', '…'], attention: ['bg-warning-icon', '!'], failed: ['bg-failed-icon', '×'] } as const

/** 1件を強弱を付けて見せる：いまの状態1行 → いつもと違う事 → 大事な値（多くて2つ）→ 項目と値 → 中身 → 青いボタン1つ → くわしく。アプリの InfoCard と同じ名前と並び。金額は yen()、日付は day() で書く。値が無い項目は出さない。いつもと違う事・相手・金額・送り先は more に入れない。 */
export function InfoCard({ state = 'plain', title, where, alerts = [], keyValues = [], values = [], children, primary, others = [], note, more, className, ...rest }: {
  state?: 'ask' | 'running' | 'done' | 'awaiting' | 'attention' | 'failed' | 'plain'; title: string; where?: React.ReactNode
  alerts?: React.ReactNode[]; keyValues?: [] | [InfoValue] | [InfoValue, InfoValue]; values?: InfoValue[]
  primary?: InfoPress; others?: InfoPress[]; note?: React.ReactNode; more?: React.ReactNode; children?: React.ReactNode
} & Omit<React.HTMLAttributes<HTMLElement>, 'title'>) {
  const said = alerts.filter(a => a !== null && a !== undefined && a !== false && a !== '')
  const big = (keyValues as InfoValue[]).filter(isThere)
  const lines = values.filter(isThere)
  const quiet = 'text-small text-muted-foreground'
  return (
    <section className={cn('min-w-0 break-words rounded-lg border border-solid border-border bg-card p-4 text-body text-foreground shadow-card', className)} {...rest}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {state === 'plain' ? null : <span aria-hidden="true" className={cn('inline-flex size-4 shrink-0 items-center justify-center rounded-pill text-caption text-primary-foreground', MARKS[state][0])}>{MARKS[state][1]}</span>}
        <h2 className="m-0 min-w-0 text-title">{title}</h2>
        {where ? <span className={cn('ml-auto', quiet)}>{where}</span> : null}
      </div>
      {said.length ? <div role="note" className="mt-3 grid gap-1 rounded-md bg-warning-bg px-3 py-2 font-medium text-warning-text">{said.map((a, i) => <p key={i} className="m-0">{a}</p>)}</div> : null}
      {big.length ? <dl className="m-0 mt-3 flex flex-wrap gap-x-8 gap-y-2">{big.map(v => <div key={v.label}>
        <dt className={quiet}>{v.label}</dt><dd className="m-0 text-page tabular-nums">{v.value}</dd>{v.from ? <dd className={cn('m-0', quiet)}>{v.from}</dd> : null}</div>)}</dl> : null}
      {lines.length ? <dl className="m-0 mt-3 grid gap-1.5">{lines.map(v => <div key={v.label} className={v.long ? undefined : 'flex items-baseline gap-3'}>
        <dt className="w-24 shrink-0 text-muted-foreground">{v.label}</dt>
        <dd className="m-0 min-w-0 flex-1 whitespace-pre-wrap"><span className={v.look ? 'rounded-sm bg-warning-bg px-1 font-medium text-warning-text' : undefined}>{v.value}</span>{v.from ? <span className={cn('ml-2', quiet)}>{v.from}</span> : null}</dd></div>)}</dl> : null}
      {children ? <div className="mt-3">{children}</div> : null}
      {primary || others.length || note ? <div className="mt-4 flex flex-wrap items-center gap-2">
        {primary ? <BusyButton onPress={primary.onPress} disabled={primary.disabled}>{primary.label}</BusyButton> : null}
        {others.map(o => <BusyButton key={o.label} variant={o.danger ? 'destructive' : 'outline'} onPress={o.onPress} disabled={o.disabled}>{o.label}</BusyButton>)}
        {note ? <span className={quiet}>{note}</span> : null}</div> : null}
      {more ? <details className={cn('mt-3 border-0 border-t border-solid border-border pt-2', quiet)}><summary className="cursor-pointer">くわしく</summary><div className="mt-2 grid gap-2 pl-4">{more}</div></details> : null}
    </section>
  )
}

/** 一番上の1件のほかを、1件1行で：名前の下に「次にすること」、右に大事な値を1つ、ふつうのボタンを1つ。 */
export const InfoRows = ({ label, rows }: { label: string; rows: { id: string; title: string; next?: React.ReactNode; value?: React.ReactNode; action?: InfoPress; /** 名前を押した時 */ open?: () => void }[] }) => (
  <ul aria-label={label} className="m-0 list-none rounded-lg border border-solid border-border bg-card p-0 text-body text-foreground">
    {rows.map((r, i) => <li key={r.id} data-record={r.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2', i > 0 && 'border-0 border-t border-solid border-border')}>
      <div className="grid min-w-0 flex-1">{r.open ? <button type="button" onClick={r.open} className="justify-self-start border-0 bg-transparent p-0 text-left font-body text-body font-strong text-foreground cursor-pointer hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{r.title}</button> : <strong className="font-strong">{r.title}</strong>}{r.next ? <span className="text-small text-muted-foreground">{r.next}</span> : null}</div>
      {r.value ? <span className="font-strong tabular-nums">{r.value}</span> : null}
      {r.action ? <BusyButton variant={r.action.danger ? 'destructive' : 'outline'} aria-label={`${r.title}: ${r.action.label}`} onPress={r.action.onPress} disabled={r.action.disabled}>{r.action.label}</BusyButton> : null}
    </li>)}
  </ul>
)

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
