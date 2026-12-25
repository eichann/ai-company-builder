import { memo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { CheckCircle, CircleNotch, MinusCircle, WarningCircle } from '@phosphor-icons/react'
import { Button, Callout, UsageBar } from '../../../shared/ui/primitives'
import { InfoCard, type InfoCardState, type InfoValue } from '../../../shared/ui/InfoCard'
import { InlineText } from '../../../shared/ui/InlineText'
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
  /** The row whose own card is up is left out. */
  onSkip: () => void
  /** The rows an earlier list sent, once more. */
  onTakeBefore: () => void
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
      ? <span className="text-text">{row.alone ? W.goesAlone : W.goes}</span>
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
  if (unseen.has('below')) { box.scrollTop += box.clientHeight * 0.7; box.scrollLeft = 0 }
  else box.scrollLeft += box.clientWidth * 0.7
  box.scrollIntoView({ block: 'nearest' })
  return true
}

/** The table: every value as it will be sent, put right where it stands. `look` = the row to bring into view. */
function RowsTable({ view, choosing, editable, look, onCell, onGo, unseen, box }: {
  unseen: Unseen; box: RefObject<HTMLDivElement>
  view: ListTableView; choosing: boolean; editable: (row: ListRowView) => boolean; look: number | null; onCell: (row: number, column: number, value: string) => void; onGo: (row: number, go: boolean) => void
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
                <td className="whitespace-nowrap px-2 py-1.5">
                  <RowState row={row} choosing={choosing} />
                  {editable(row) && choosing && <button type="button" aria-label={`${W.rowName(row.row)}：${row.goes ? W.leaveOut : W.putIn}`} onClick={() => onGo(row.row, !row.goes)} className="ml-2 rounded-small text-text-muted underline hover:text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">{row.goes ? W.leaveOut : W.putIn}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div ref={end} aria-hidden className="sticky left-0 h-px w-px" />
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

/** What each part of a list is about to the member. */
const PHASE_STATE: Record<BrowserListView['phase'], InfoCardState> = { first: 'ask', rest: 'ask', running: 'running', each: 'ask', stopped: 'attention', finished: 'done' }

/**
 * A list on one card (owner decision 2026-12-24, 案2): its first rows each looked at, then how many go and what they add up
 * to, the rows unlike the others with why, the whole table with every value put right in place, and one press. Then where
 * each row stands, in words; a stop says which row, why, and what to do.
 * Draws what it is given: the rules are shared/browser-list.ts, what may be sent is the server's.
 */
export const BrowserListCard = memo(function BrowserListCard({ title, siteLabel, verb, table, edits, states, phase, person, ended, stop, first, beside = [], respelled = [], leftOut = [], file, leaving, message, busy = false, onFirst, onSkip, onTakeBefore, onEdits, onPress, onCancel, onPause, onAnswer, onOpenSite, onGoOn, onOpenFile }: BrowserListCardProps) {
  // A first row held for the member's press has gone nowhere yet, whatever the run calls it.
  const view = listTableView(table, edits, first?.places ? { ...states, [first.row]: { state: 'todo' } } : states, person)
  const [unseen] = useState<Unseen>(() => new Set(['below', 'right']))
  const box = useRef<HTMLDivElement>(null)
  const nameOf = (row: number) => W.rowName(row, view.rows[row]?.cells[view.nameColumn]?.text)
  // A row left out (or refused before) that is put right is judged by its values again; a row chosen stays chosen.
  const setCell = (row: number, column: number, value: string) => onEdits({ go: Object.fromEntries(Object.entries(edits.go).filter(([k, go]) => go || Number(k) !== row)), cells: { ...edits.cells, [row]: { ...edits.cells[row], [column]: value } } })
  const setGo = (row: number, go: boolean) => onEdits({ ...edits, go: { ...edits.go, [row]: go } })
  const done = view.rows.filter(r => r.state === 'done').length
  const sentUnseen = view.rows.filter(r => r.unseen).length
  const odd = view.rows.filter(r => r.state === 'todo' && !r.before && (person ? r.alone !== null : r.odds.length > 0 || r.why !== null))
  const before = view.rows.filter(r => r.before).length
  const notIn = view.rows.filter(r => r.state !== 'done' && !r.before)
  const choosing = phase === 'rest'
  const byYou = view.rows.filter(r => states[r.row]?.byPerson).map(r => nameOf(r.row))
  const words = stop ? listStopWords(stop, nameOf) : null
  const tooMany = view.going > BROWSER_REQUEST_PRESSES.list.max
  const ownCard = (phase === 'first' || phase === 'each') && first ? first : null
  const total: InfoValue | null = view.sums[0] ? { label: W.sumOf(view.sums[0].label), value: view.sums[0].text } : view.noSum ? { label: W.sum, value: <span className="text-body">{W.noSum}</span> } : null
  const count: InfoValue = { label: W.count, value: W.countOf(view.going) }
  const whyNotIn = (row: ListRowView) => (row.state !== 'todo' ? [listStateWords(row), row.why] : row.why ? [row.why] : row.odds.length > 0 && !row.goes && edits.go[row.row] === undefined ? [W.notChosen, ...row.odds.map(o => o.why)] : [W.leftOutByYou]).filter(Boolean).join('。')

  const line = phase === 'stopped' ? words?.note
    : phase === 'finished' ? (ended ? `${W.moved}。` : W.finished(view.rows.length, done - sentUnseen, sentUnseen))
      : phase === 'running' ? W.running(done, view.rows.length)
        : ownCard ? (ownCard.of === undefined ? W.first(ownCard.nth, view.rows.length) : W.eachOne(ownCard.nth, ownCard.of)) : choosing ? W.rest(view.going + view.each + view.left) : undefined
  const alerts = [
    ...(message ? [message] : []), ...(leaving ? [T.leaving] : []), ...(phase === 'stopped' && words && stop?.kind !== 'person' ? [words.headline] : []),
    ...(ownCard?.why ? [ownCard.why] : []), ...(ownCard?.of !== undefined ? view.rows[ownCard.row]?.alone ?? [] : []), ...(choosing && byYou.length > 0 ? [W.seenByYou(byYou)] : []), ...(choosing && tooMany ? [W.tooMany] : []),
  ]
  const more = [
    ...(ownCard && ownCard.of === undefined ? [W.firstNote] : []), ...(phase === 'running' ? [W.runningNote] : []), ...(choosing ? [W.editNote] : []),
    ...(respelled.length > 0 ? [W.respelled(respelled)] : []), ...(leftOut.length > 0 ? [W.leftOut(leftOut)] : []),
  ]

  const primary = ownCard ? (ownCard.places ? <PressRows key={ownCard.row} label={W.firstPress(verb)} disabled={busy} onPress={onFirst} /> : undefined)
    : choosing ? <PressRows key={JSON.stringify(edits)} label={view.going === 0 && view.each > 0 ? W.eachPress(view.each) : W.press(view.going, verb)} disabled={busy || view.going + view.each === 0 || tooMany} onPress={onPress} showMore={() => showUnseen(box.current, unseen)} />
      : stop?.kind === 'login' ? <Button variant="primary" disabled={busy} onClick={onOpenSite}>{W.login}</Button>
        : stop && stop.kind !== 'unknown' && stop.kind !== 'each' ? <Button variant="primary" disabled={busy} onClick={onGoOn}>{stop.kind === 'could-not' ? W.again : W.goOn}</Button>
          : phase === 'finished' && notIn.length > 0 && !ended ? <Button variant="primary" disabled={busy} onClick={onGoOn}>{W.retry}</Button> : undefined
  const others = <>
    {ownCard?.places && <Button disabled={busy} onClick={onSkip}>{W.skip}</Button>}
    {(ownCard || phase === 'running') && <Button disabled={busy} onClick={onPause}>{W.pause}</Button>}
    {choosing && <Button disabled={busy} onClick={onCancel}>{W.cancel}</Button>}
    {stop?.kind === 'login' && <Button disabled={busy} onClick={onGoOn}>{W.goOn}</Button>}
    {stop?.kind === 'unknown' && <>
      <Button onClick={onOpenSite}>{W.openSite}</Button>
      <Button disabled={busy} onClick={() => onAnswer(stop.row, true)}>{W.was}</Button>
      <Button disabled={busy} onClick={() => onAnswer(stop.row, false)}>{W.wasNot}</Button>
    </>}
  </>

  return (
    <InfoCard state={phase === 'finished' && notIn.length > 0 ? 'attention' : stop?.kind === 'person' ? 'plain' : PHASE_STATE[phase]} label={title} title={title} where={siteLabel} data={{ 'data-list-phase': phase }}
      line={line} alerts={alerts} primary={primary} others={others} note={choosing ? W.leftNote(view.left - before, view.going) : undefined}
      keyValues={choosing && view.going > 0 ? (total ? [count, total] : [count]) : undefined}
      values={choosing ? view.sums.slice(1).map(s => ({ label: W.sumOf(s.label), value: s.text })) : []}
      more={more.length > 0 ? more.map((m, i) => <p key={i} data-respelled={respelled.length > 0 && m === W.respelled(respelled) ? '' : undefined}>{m}</p>) : undefined}>

      {ownCard && (ownCard.places
        ? (
          <table data-first-row={ownCard.row} aria-label={W.first(ownCard.nth, view.rows.length)} className="mt-3 w-full border-collapse text-body text-text">
            <thead><tr>{W.firstColumns.map(c => <th key={c} scope="col" className="border-b border-border px-2 py-1.5 text-left text-small font-strong text-text-muted">{c}</th>)}</tr></thead>
            <tbody>
              {ownCard.places.map((p, i) => (
                <tr key={i} className="border-b border-border">
                  <td className="px-2 py-1.5 align-top text-small text-text-muted">{p.column ?? W.firstNoColumn}</td>
                  <td className="px-2 py-1.5 align-top text-small">{p.name}</td>
                  <td className="whitespace-pre-wrap break-words px-2 py-1.5 align-top font-strong">{p.value || W.empty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
        : <p role="status" className="mt-2 flex items-center gap-1 text-body text-text"><CircleNotch size={15} weight="bold" aria-hidden className="animate-spin motion-reduce:animate-none" />{W.firstWorking}</p>)}

      {choosing && odd.length > 0 && (
        <Callout tone="warning" title={person ? W.alone(odd.length) : W.oddHeadline(odd.length)} className="mt-3">
          <p className="text-small">{person ? W.aloneNote : W.oddNote}</p>
          <ul className="mt-2 divide-y divide-warning-border">
            {odd.map(row => {
              const hole = row.odds.find(o => o.kind === 'empty')
              const choices = hole ? view.columns[hole.column].choices : null
              return (
                <li key={row.row} data-odd-row={row.row} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 flex-1 text-text">
                    <p className="break-words font-strong">{nameOf(row.row)}</p>
                    {row.why && <p className="break-words text-small text-text-muted">{row.why}</p>}
                    {(row.alone ?? row.odds.map(o => o.why)).map((why, i) => <p key={i} className="break-words text-small text-text-muted">{why}</p>)}
                  </div>
                  {hole && choices
                    ? (
                      <select aria-label={W.choose(view.columns[hole.column].label)} value="" onChange={e => setCell(row.row, hole.column, e.target.value)}
                        className="h-[var(--size-control)] rounded-control border border-border-control bg-surface px-2 text-body text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">
                        <option value="">{W.choose(view.columns[hole.column].label)}</option>
                        {choices.map(c => <option key={c}>{c}</option>)}
                      </select>
                    )
                    : <Button size="sm" aria-pressed={person ? undefined : row.goes} onClick={() => setGo(row.row, !row.goes)}>{person ? (row.goes ? W.leaveOut : W.putIn) : row.goes ? W.taken : W.take}</Button>}
                </li>
              )
            })}
          </ul>
        </Callout>
      )}

      {phase === 'running' && <div className="my-3"><UsageBar value={done} max={view.rows.length} /></div>}

      {phase === 'finished' && !ended && notIn.length > 0 && (
        <Callout tone="warning" title={W.notIn(notIn.length)} className="mt-3">
          <ul className="list-disc space-y-1 pl-5 text-text">
            {notIn.map(row => <li key={row.row} className="break-words">{nameOf(row.row)}：{whyNotIn(row)}</li>)}
          </ul>
          <p className="mt-2 text-small">{W.notInNote}</p>
        </Callout>
      )}

      {before > 0 && !ended && (choosing || phase === 'finished') && (
        <p data-sent-before className="mt-3 text-small text-text-muted">{W.before(before)} <button type="button" disabled={busy} onClick={onTakeBefore} className="rounded-small underline hover:text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">{W.takeBefore}</button></p>
      )}
      {!choosing && phase !== 'finished' && <p className="mt-2 text-small text-text">{W.counts(view.rows)}</p>}
      {file && (
        <p data-list-file className="mt-3 break-words text-small text-text-muted">
          {W.file}{onOpenFile ? <button type="button" onClick={onOpenFile} className="rounded-small underline hover:text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">{file.path}</button> : file.path}{file.byAi && W.fileByAi}
        </p>
      )}
      <RowsTable unseen={unseen} box={box} view={view} choosing={choosing} look={stop && 'row' in stop ? stop.row : null} onCell={setCell} onGo={setGo}
        editable={row => !busy && !ended && ((choosing && row.state === 'todo') || (phase === 'finished' && row.state !== 'done'))} />
      {beside.length > 0 && <p data-beside className="mt-1 break-words text-small text-text">{W.beside(beside)}</p>}
    </InfoCard>
  )
})
