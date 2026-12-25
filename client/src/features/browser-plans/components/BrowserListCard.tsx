import { memo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { CheckCircle, CircleNotch, Globe, MinusCircle, WarningCircle } from '@phosphor-icons/react'
import { Button, Callout, UsageBar } from '../../../shared/ui/primitives'
import { InlineText } from '../../../shared/ui/InlineText'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import { useInView } from '../../../shared/hooks/useInView'
import { useSettledPress } from '../../../shared/hooks/useSettledPress'
import { BROWSER_REQUEST_PRESSES } from '../../../../../shared/core/browser-request'
import { LIST_WORDS as W, listStateWords, listStopWords, listTableView, type ListEdits, type ListRowState, type ListRowView, type ListTableView } from '../../../../shared/browser-list'
import { BROWSER_LIST_TOOL_WORDS as T, type BrowserListView } from '../../../../shared/browser-list-card'

export interface BrowserListCardProps extends Omit<BrowserListView, 'leftOut' | 'busy'> {
  busy?: boolean
  leftOut?: readonly string[]
  /** A first row's own press: exactly what its places show. */
  onFirst: () => void
  onEdits: (edits: ListEdits) => void
  /** The one press for every row that goes. */
  onPress: () => void
  onCancel: () => void
  onPause: () => void
  /** A row in doubt: was it in? */
  onAnswer: (row: number, was: boolean) => void
  onOpenSite: () => void
  /** Goes on with the rows left (after a stop, after a login, or with the rows not in). */
  onGoOn: () => void
  /** Opens the file the table came from; absent where nothing can. */
  onOpenFile?: () => void
}

const STATE_LOOK: Record<ListRowState, { className: string; icon: ReactNode }> = {
  todo: { className: 'text-text-muted', icon: null },
  sending: { className: 'text-text', icon: <CircleNotch size={13} weight="bold" aria-hidden className="animate-spin motion-reduce:animate-none" /> },
  done: { className: 'text-success-text', icon: <CheckCircle size={13} weight="fill" aria-hidden /> },
  refused: { className: 'font-strong text-warning-text', icon: <WarningCircle size={13} weight="fill" aria-hidden /> },
  'not-sent': { className: 'text-warning-text', icon: <MinusCircle size={13} weight="fill" aria-hidden /> },
  unknown: { className: 'font-strong text-warning-text', icon: <WarningCircle size={13} weight="fill" aria-hidden /> },
}

/** Where a row stands, in words with an icon: before the press whether it goes, afterwards what became of it. */
function RowState({ row, choosing }: { row: ListRowView; choosing: boolean }) {
  if (choosing && row.state === 'todo') {
    return row.goes
      ? <span className="text-text">{W.goes}</span>
      : <span className="inline-flex items-center gap-1 text-warning-text"><MinusCircle size={13} weight="fill" aria-hidden />{W.stays}</span>
  }
  const look = row.unseen ? { ...STATE_LOOK.done, className: 'text-text-muted' } : STATE_LOOK[row.state]
  return <span className={`inline-flex items-center gap-1 ${look.className}`}>{look.icon}{listStateWords(row)}</span>
}

/** What of the table was never on screen: its last row, its last column. */
type Unseen = Set<'below' | 'right'>

/** The next part of the table not seen yet, brought into its box; false when all of it was. */
function showUnseen(box: HTMLElement | null, unseen: Unseen): boolean {
  if (!box || unseen.size === 0) return false
  // Some of the last part stays in sight, so nothing between the two is jumped over.
  if (unseen.has('below')) box.scrollTop += box.clientHeight * 0.7
  else box.scrollLeft += box.clientWidth * 0.7
  box.scrollIntoView({ block: 'nearest' })
  return true
}

/** The table: every value as it will be sent, put right where it stands. `look` = the row to bring into view. */
function RowsTable({ view, choosing, editable, look, onCell, unseen, box }: {
  unseen: Unseen; box: RefObject<HTMLDivElement>
  view: ListTableView; choosing: boolean; editable: (row: ListRowView) => boolean; look: number | null; onCell: (row: number, column: number, value: string) => void
}) {
  // The table goes on below or beside its box: it fades there until its end is seen.
  const [more, setMore] = useState(false)
  const [beside, setBeside] = useState(false)
  const end = useInView<HTMLDivElement>(seen => { setMore(!seen); if (seen) unseen.delete('below') })
  const right = useInView<HTMLSpanElement>(seen => { setBeside(!seen); if (seen) unseen.delete('right') })
  const bring = (el: HTMLTableRowElement | null) => {
    // Only the table's own box moves, never the conversation around it.
    const box = el?.closest<HTMLElement>('[data-list-table]')
    if (el && box) box.scrollTop = el.offsetTop - box.clientHeight / 2
  }
  return (
    <div className="relative mt-2">
      <div ref={box} data-list-table tabIndex={0} role="region" aria-label={W.tableName} className="relative max-h-80 overflow-auto rounded-control border border-border bg-bg focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">
        <table className="w-full border-collapse text-small text-text">
          <thead>
            <tr>
              {[W.rowColumn, ...view.columns.map(c => c.label), W.stateColumn].map((label, i) => (
                <th key={i} scope="col" className={`sticky top-0 whitespace-nowrap border-b border-border bg-surface-sunken px-2 py-1.5 font-strong ${i === 0 ? 'text-right' : view.columns[i - 1]?.amount ? 'pr-6 text-right' : 'text-left'}`}>{label}{i > view.columns.length && <span ref={right} aria-hidden className="absolute inset-y-0 right-0 w-px" />}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.rows.map(row => (
              <tr key={row.row} ref={row.row === look ? bring : undefined} data-list-row={row.row} data-state={row.state} data-goes={row.goes || undefined} className={`border-b border-border ${choosing && row.state === 'todo' && !row.goes ? 'text-text-muted' : ''}`}>
                <th scope="row" className="px-2 py-1.5 text-right font-normal tabular-nums text-text-muted">{row.row + 1}</th>
                {row.cells.map((cell, c) => {
                  const shown = <>
                    <span className={cell.odd ? 'rounded-small bg-warning-bg px-1 text-warning-text' : undefined}>{cell.text || W.empty}</span>
                    {cell.edited && <span className="ml-1 text-caption text-text-muted">{W.edited}</span>}
                  </>
                  return (
                    <td key={c} className={`px-2 py-1.5 align-top ${view.columns[c].amount ? `whitespace-nowrap text-right tabular-nums ${editable(row) ? '' : 'pr-6'}` : 'max-w-60 whitespace-pre-wrap break-words'}`}>
                      {editable(row)
                        ? <InlineText value={cell.text} label={W.fix(row.row, view.columns[c].label)} fieldLabel={view.columns[c].label} onSave={async draft => { if (draft !== cell.text) onCell(row.row, c, draft); return null }}>{shown}</InlineText>
                        : shown}
                    </td>
                  )
                })}
                <td className="whitespace-nowrap px-2 py-1.5"><RowState row={row} choosing={choosing} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div ref={end} aria-hidden className="h-px" />
      </div>
      {more && <div data-more-below aria-hidden className="pointer-events-none absolute inset-x-px bottom-px h-12 rounded-control bg-gradient-to-t from-bg to-transparent" />}
      {beside && <div data-more-right aria-hidden className="pointer-events-none absolute inset-y-px right-px w-12 rounded-control bg-gradient-to-l from-bg to-transparent" />}
    </div>
  )
}

/**
 * The one press: it counts once the button has been in plain sight a moment, for exactly the rows and values shown, and once
 * all of them were on screen (`showMore` brings the next part and says so; nothing is sent then).
 */
function PressRows({ label, disabled = false, onPress, showMore }: { label: string; disabled?: boolean; onPress: () => void; showMore?: () => boolean }) {
  const [early, setEarly] = useState<string | null>(null)
  const press = useSettledPress({ onPress: () => { if (showMore?.()) setEarly(W.unseenRest); else onPress() }, onEarly: () => setEarly(W.tooEarly) })
  return <>
    <Button {...press} variant="primary" disabled={disabled}>{label}</Button>
    {early && <span role="status" className="order-last basis-full text-small font-strong text-warning-text">{early}</span>}
  </>
}

/**
 * The rest of a list, on one card (owner decision 2026-12-24, 案2): after its first rows were each looked at, the rows
 * unlike the others on top with why, the whole table with every value put right in place, what goes and what it adds up
 * to, and one press. Then where each row stands, in words; a stop says which row, why, and what to do.
 * Draws what it is given: the rules are shared/browser-list.ts, what may be sent is the server's.
 */
export const BrowserListCard = memo(function BrowserListCard({ title, siteLabel, verb, table, edits, states, phase, stop, first, beside = [], respelled = [], leftOut = [], file, leaving, message, busy = false, onFirst, onEdits, onPress, onCancel, onPause, onAnswer, onOpenSite, onGoOn, onOpenFile }: BrowserListCardProps) {
  const view = listTableView(table, edits, states)
  const [unseen] = useState<Unseen>(() => new Set(['below', 'right']))
  const box = useRef<HTMLDivElement>(null)
  const nameOf = (row: number) => W.rowName(row, view.rows[row]?.cells[view.nameColumn]?.text)
  // A row left out (or refused before) that is put right is judged by its values again; a row chosen stays chosen.
  const setCell = (row: number, column: number, value: string) => onEdits({ go: Object.fromEntries(Object.entries(edits.go).filter(([k, go]) => go || Number(k) !== row)), cells: { ...edits.cells, [row]: { ...edits.cells[row], [column]: value } } })
  const setGo = (row: number, go: boolean) => onEdits({ ...edits, go: { ...edits.go, [row]: go } })
  const done = view.rows.filter(r => r.state === 'done').length
  const sentUnseen = view.rows.filter(r => r.unseen).length
  const odd = view.rows.filter(r => r.state === 'todo' && (r.odds.length > 0 || r.row in edits.go))
  const notIn = view.rows.filter(r => r.state !== 'done')
  const choosing = phase === 'rest'
  const byYou = view.rows.filter(r => states[r.row]?.byPerson).map(r => nameOf(r.row))
  const words = stop ? listStopWords(stop, nameOf) : null
  const tooMany = view.going > BROWSER_REQUEST_PRESSES.list.max
  const press = W.press(view.going, verb)
  return (
    <section role="group" aria-label={title} data-list-phase={phase} className={`my-2 rounded-card border p-3 ${STATE_BOX[phase === 'running' ? 'info' : phase === 'finished' ? (notIn.length > 0 ? 'plain' : 'ok') : 'plain']}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Globe size={15} weight="bold" aria-hidden className="text-text-muted" />
        <span className="text-title text-text">{title}</span>
        <span className="text-small text-text-muted">{siteLabel}</span>
      </div>
      {file && (
        <p data-list-file className="mt-1 break-words text-small text-text-muted">
          {W.file}{onOpenFile ? <button type="button" onClick={onOpenFile} className="underline hover:text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">{file.path}</button> : file.path}{file.byAi && W.fileByAi}
        </p>
      )}
      {leaving && <p className="mt-2 text-small font-strong text-warning-text">{T.leaving}</p>}
      {respelled.length > 0 && <p data-respelled className="mt-1 text-small text-text-muted">{W.respelled(respelled)}</p>}

      {phase === 'first' && first && <>
        <p className="mt-2 text-body font-strong text-text">{W.first(first.nth, view.rows.length)}</p>
        {first.why && <p className="text-small font-strong text-warning-text">{first.why}</p>}
        <p className="text-small text-text-muted">{W.firstNote}</p>
        {first.places
          ? (
            <table data-first-row={first.row} aria-label={W.first(first.nth, view.rows.length)} className="mt-2 w-full border-collapse text-body text-text">
              <thead><tr>{W.firstColumns.map(c => <th key={c} scope="col" className="border-b border-border px-2 py-1.5 text-left text-small font-strong text-text-muted">{c}</th>)}</tr></thead>
              <tbody>
                {first.places.map((p, i) => (
                  <tr key={i} className="border-b border-border">
                    <td className="px-2 py-1.5 align-top text-small text-text-muted">{p.column ?? W.firstNoColumn}</td>
                    <td className="px-2 py-1.5 align-top text-small">{p.name}</td>
                    <td className="whitespace-pre-wrap break-words px-2 py-1.5 align-top font-strong">{p.value || W.empty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
          : <p role="status" className="mt-2 flex items-center gap-1 text-body text-text"><CircleNotch size={15} weight="bold" aria-hidden className="animate-spin motion-reduce:animate-none" />{W.firstWorking}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {first.places && <PressRows key={first.row} label={W.firstPress(verb)} disabled={busy} onPress={onFirst} />}
          <Button disabled={busy} onClick={onPause}>{W.pause}</Button>
        </div>
      </>}

      {phase === 'rest' && <>
        <p className="mt-2 text-body font-strong text-text">{W.rest(view.going + view.left)}</p>
        {byYou.length > 0 && <p data-seen-by-you className="mt-1 text-small text-text-muted">{W.seenByYou(byYou)}</p>}
        {odd.length > 0 && (
          <Callout tone="warning" title={W.oddHeadline(odd.length)} className="mt-2">
            <p className="text-small">{W.oddNote}</p>
            <ul className="mt-2 divide-y divide-warning-border">
              {odd.map(row => {
                const hole = row.odds.find(o => o.kind === 'empty')
                const choices = hole ? view.columns[hole.column].choices : null
                return (
                  <li key={row.row} data-odd-row={row.row} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0 flex-1 text-text">
                      <p className="break-words font-strong">{nameOf(row.row)}</p>
                      {row.why && <p className="break-words text-small text-text-muted">{row.why}</p>}
                      {row.odds.map((o, i) => <p key={i} className="break-words text-small text-text-muted">{o.why}</p>)}
                    </div>
                    {hole && choices
                      ? (
                        <select aria-label={W.choose(view.columns[hole.column].label)} value="" onChange={e => setCell(row.row, hole.column, e.target.value)}
                          className="h-[var(--size-control)] rounded-control border border-border-control bg-surface px-2 text-body text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">
                          <option value="">{W.choose(view.columns[hole.column].label)}</option>
                          {choices.map(c => <option key={c}>{c}</option>)}
                        </select>
                      )
                      : <Button size="sm" aria-pressed={row.goes} onClick={() => setGo(row.row, !row.goes)}>{row.goes ? W.taken : W.take}</Button>}
                  </li>
                )
              })}
            </ul>
          </Callout>
        )}
      </>}

      {phase === 'running' && (
        <div role="status" className="mt-2">
          <p className="text-body font-strong text-text">{W.running(done, view.rows.length)}</p>
          <div className="my-2"><UsageBar value={done} max={view.rows.length} /></div>
          <p className="text-small text-text-muted">{W.runningNote}</p>
          <Button size="sm" className="mt-2" disabled={busy} onClick={onPause}>{W.pause}</Button>
        </div>
      )}

      {phase === 'stopped' && stop && words && (
        <Callout tone={stop.kind === 'person' ? 'paused' : 'warning'} title={words.headline} className="mt-2">
          <p className="text-text">{words.note}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {stop.kind === 'unknown' && <>
              <Button size="sm" onClick={onOpenSite}>{W.openSite}</Button>
              <Button size="sm" disabled={busy} onClick={() => onAnswer(stop.row, true)}>{W.was}</Button>
              <Button size="sm" disabled={busy} onClick={() => onAnswer(stop.row, false)}>{W.wasNot}</Button>
            </>}
            {stop.kind === 'login' && <Button size="sm" variant="primary" disabled={busy} onClick={onOpenSite}>{W.login}</Button>}
            {stop.kind !== 'unknown' && stop.kind !== 'each' && <Button size="sm" variant={stop.kind === 'login' ? undefined : 'primary'} disabled={busy} onClick={onGoOn}>{stop.kind === 'could-not' ? W.again : W.goOn}</Button>}
          </div>
        </Callout>
      )}

      {phase === 'finished' && <>
        <p role="status" className="mt-2 text-body font-strong text-text">{W.finished(view.rows.length, done - sentUnseen, sentUnseen)}</p>
        {notIn.length > 0 && (
          <Callout tone="warning" title={W.notIn(notIn.length)} className="mt-2">
            <ul className="list-disc space-y-1 pl-5 text-text">
              {notIn.map(row => <li key={row.row} className="break-words">{nameOf(row.row)}：{row.state === 'todo' ? [W.notChosen, ...row.odds.map(o => o.why)].join('。') : [listStateWords(row), row.why].filter(Boolean).join('。')}</li>)}
            </ul>
            <p className="mt-2 text-small">{W.notInNote}</p>
            <Button size="sm" className="mt-2" disabled={busy} onClick={onGoOn}>{W.retry}</Button>
          </Callout>
        )}
      </>}

      {!choosing && phase !== 'finished' && <p className="mt-2 text-small text-text">{W.counts(view.rows)}</p>}
      <RowsTable unseen={unseen} box={box} view={view} choosing={choosing} look={stop && 'row' in stop ? stop.row : null} onCell={setCell}
        editable={row => !busy && ((choosing && row.state === 'todo') || (phase === 'finished' && row.state !== 'done'))} />

      {beside.length > 0 && <p data-beside className="mt-1 break-words text-small text-text">{W.beside(beside)}</p>}
      {leftOut.length > 0 && <p className="mt-1 text-small text-text-muted">{W.leftOut(leftOut)}</p>}
      {message && <p role="alert" className="mt-2 text-small font-strong text-warning-text">{message}</p>}

      {choosing && <>
        <p className="mt-1 text-small text-text-muted">{W.editNote}</p>
        <p className="mt-3 text-body font-strong text-text">{W.total(view.going, view.sums)}</p>
        <p className="text-small text-text-muted">{W.leftNote(view.left, view.going)}</p>
        {tooMany && <p role="status" className="mt-1 text-small font-strong text-warning-text">{W.tooMany}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <PressRows key={JSON.stringify(edits)} label={press} disabled={busy || view.going === 0 || tooMany} onPress={onPress} showMore={() => showUnseen(box.current, unseen)} />
          <Button disabled={busy} onClick={onCancel}>{W.cancel}</Button>
        </div>
      </>}
    </section>
  )
})
