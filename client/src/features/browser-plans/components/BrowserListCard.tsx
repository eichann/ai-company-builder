import { memo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { CheckCircle, CircleNotch, MinusCircle, WarningCircle } from '@phosphor-icons/react'
import { Button, Callout, UsageBar } from '../../../shared/ui/primitives'
import { InfoCard, type InfoCardState, type InfoValue } from '../../../shared/ui/InfoCard'
import { InlineText } from '../../../shared/ui/InlineText'
import { useInView } from '../../../shared/hooks/useInView'
import { useSettledPress } from '../../../shared/hooks/useSettledPress'
import { BROWSER_REQUEST_PRESSES } from '../../../../../shared/core/browser-request'
import { LIST_STATE_WORDS, LIST_WORDS as W, listCounts, listCountsWords, listForeignAtOnce, listProgressWords, listStateWords, listStopWords, listTableView, listVerb, type ListEdits, type ListRowState, type ListRowView, type ListTableView, type ListVerb } from '../../../../shared/browser-list'
import { ALREADY_THERE_WORDS as THERE, type ListLook } from '../../../../shared/browser-already-there'
import { BROWSER_WORK_CARD_WORDS } from '../../../../shared/browser-frame-writes'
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
  /** The member came back from the site's window: whether they signed in there is theirs to say. */
  cameBack?: boolean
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
function RowState({ row, choosing, undecided, v }: { row: ListRowView; choosing: boolean; undecided: boolean; v: ListVerb }) {
  // Before the member was asked about it, nothing is said of an odd row.
  if (undecided && row.is === 'left_out') return <span className={STATE_LOOK.todo.className}>{LIST_STATE_WORDS.todo}</span>
  if (choosing && row.state === 'todo') {
    return row.goes
      ? <span className="text-text">{row.alone ? W.goesAlone : v.goes}</span>
      : <span className="inline-flex items-center gap-1 text-warning-text"><MinusCircle size={13} weight="fill" aria-hidden />{v.never}</span>
  }
  // Taken by the site, and what was read back says otherwise, or nothing.
  const look = row.is === 'person' && row.state === 'done' ? STATE_LOOK.unknown : row.unseen ? { ...STATE_LOOK.done, className: 'text-text-muted' } : STATE_LOOK[row.state]
  return <span className={`inline-flex items-center gap-1 ${look.className}`}>{look.icon}{listStateWords(row, v)}</span>
}

/** Was the table's last corner, its last row's last column, ever on screen? */
type Corner = { seen: boolean }

/**
 * The next part of the table not seen yet, brought into its box; false when its last corner was. First to the right end, then
 * down along it: the last columns of every row pass by, with the row's name beside them.
 */
function showUnseen(box: HTMLElement | null, corner: Corner): boolean {
  if (!box || corner.seen) return false
  const right = box.scrollWidth - box.clientWidth - box.scrollLeft
  // Some of the last part stays in sight, so nothing between the two is jumped over.
  if (right > 1) box.scrollLeft += box.clientWidth * 0.7
  else box.scrollTop += box.clientHeight * 0.7
  box.scrollIntoView({ block: 'nearest' })
  return true
}

/** The table: every value as it will be sent, put right where it stands. `look` = the row to bring into view. */
function RowsTable({ view, rows, v, choosing, undecided, editable, look, onCell, onGo, corner, box }: {
  /** The rows drawn, and what the press's word is; `corner` only with the whole table: some of its rows say nothing of the others. */
  rows: readonly ListRowView[]; v: ListVerb; corner?: Corner; box: RefObject<HTMLDivElement>
  view: ListTableView; choosing: boolean; undecided: boolean; editable: (row: ListRowView) => boolean; look: number | null; onCell: (row: number, column: number, value: string) => void; onGo: (row: number, go: boolean) => void
}) {
  // The table goes on below or beside its box: it fades there until its end is seen.
  const [more, setMore] = useState(false)
  const [beside, setBeside] = useState(false)
  const end = useInView<HTMLDivElement>(seen => setMore(!seen))
  const right = useInView<HTMLSpanElement>(seen => setBeside(!seen))
  const last = useInView<HTMLSpanElement>((seen) => { if (seen && corner) corner.seen = true })
  const bring = (el: HTMLTableRowElement | null) => {
    // Only the table's own box moves, never the conversation around it.
    const box = el?.closest<HTMLElement>('[data-list-table]')
    if (el && box) box.scrollTop = el.offsetTop - box.clientHeight / 2
  }
  return (
    <div className="relative mt-2">
      <div ref={box} data-list-table tabIndex={0} role="region" aria-label={W.tableName} className="relative isolate max-h-48 overflow-auto rounded-control border border-border bg-bg focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">
        <div className="relative inline-block min-w-full align-top">
        <table className="w-full border-collapse text-small text-text">
          <thead className="sticky top-0 z-overlay">
            <tr>
              {[W.rowColumn, ...view.columns.map(c => c.label), W.stateColumn].map((label, i) => (
                <th key={i} scope="col" className={`whitespace-nowrap border-b border-border bg-surface-sunken px-2 py-1.5 font-strong ${i === view.nameColumn + 1 ? 'sticky left-0' : ''} ${i === 0 ? 'text-right' : view.columns[i - 1]?.amount ? 'pr-6 text-right' : 'text-left'}`}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.row} ref={row.row === look ? bring : undefined} data-list-row={row.row} data-state={row.state} data-goes={row.goes || undefined} className={`border-b border-border ${choosing && row.state === 'todo' && !row.goes ? 'text-text-muted' : ''}`}>
                <th scope="row" className="px-2 py-1.5 text-right font-normal tabular-nums text-text-muted">{row.row + 1}</th>
                {row.cells.map((cell, c) => {
                  const shown = <>
                    <span className={cell.odd ? 'rounded-small bg-warning-bg px-1 text-warning-text' : undefined}>{cell.text || W.empty}</span>
                    {cell.edited && <span className="ml-1 text-caption text-text-muted">{W.edited}</span>}
                  </>
                  return (
                    <td key={c} className={`px-2 py-1.5 align-top ${c === view.nameColumn ? 'sticky left-0 min-w-24 bg-bg' : ''} ${view.columns[c].amount ? `whitespace-nowrap text-right tabular-nums ${editable(row) ? '' : 'pr-6'}` : 'max-w-60 whitespace-pre-wrap break-words'}`}>
                      {editable(row)
                        ? <InlineText value={cell.text} label={W.fix(row.row, view.columns[c].label)} fieldLabel={view.columns[c].label} onSave={async draft => { if (draft !== cell.text) onCell(row.row, c, draft); return null }}>{shown}</InlineText>
                        : shown}
                    </td>
                  )
                })}
                <td className="whitespace-nowrap px-2 py-1.5">
                  <RowState row={row} choosing={choosing} undecided={undecided} v={v} />
                  {editable(row) && choosing && <button type="button" aria-label={`${W.rowName(row.row)}：${row.goes ? v.not : v.go}`} onClick={() => onGo(row.row, !row.goes)} className="ml-2 rounded-small text-text-muted underline hover:text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">{row.goes ? v.not : v.go}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {/* As tall as the table: its right end is seen wherever in the table the member is. */}
        <span ref={right} aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-px" />
        <span ref={last} aria-hidden className="pointer-events-none absolute bottom-0 right-0 h-px w-px" />
        </div>
        <div ref={end} aria-hidden className="sticky left-0 h-px w-px" />
      </div>
      {more && <div data-more-below aria-hidden className="pointer-events-none absolute inset-x-px bottom-px h-12 rounded-control bg-gradient-to-t from-bg to-transparent" />}
      {beside && <div data-more-right aria-hidden className="pointer-events-none absolute inset-y-px right-px w-12 rounded-control bg-gradient-to-l from-bg to-transparent" />}
    </div>
  )
}

/** The words taken for the site's choices, each in its own line; `seen` keeps the pairs that were on screen. */
function ChosenPairs({ pairs, seen, first }: { pairs: ReadonlyArray<{ column: string; from: string; to: string }>; seen: Set<string>; first: RefObject<HTMLSpanElement> }) {
  return <span ref={first} data-chosen-pairs>{W.chosen}{pairs.map(p => <ChosenPair key={W.chosenPair(p)} text={W.chosenPair(p)} onSeen={() => seen.add(W.chosenPair(p))} />)}</span>
}

function ChosenPair({ text, onSeen }: { text: string; onSeen: () => void }) {
  // Its end was in view, so a pair longer than the window can be seen too.
  const end = useInView<HTMLSpanElement>((inView) => { if (inView) onSeen() })
  return <span data-chosen-pair={text} className="block">{text}<span ref={end} aria-hidden className="inline-block h-px w-px" /></span>
}

/**
 * The one press: it counts once the button has been in plain sight a moment, for exactly the rows and values shown, and once
 * all of them were on screen (`showMore` brings the next part and says what is still to be seen; nothing is sent then).
 */
function PressRows({ label, disabled = false, onPress, showMore }: { label: string; disabled?: boolean; onPress: () => void; showMore?: () => string | null }) {
  const [early, setEarly] = useState<string | null>(null)
  const press = useSettledPress({ onPress: () => { const unseen = showMore?.() ?? null; if (unseen !== null) setEarly(unseen); else onPress() }, onEarly: () => setEarly(W.tooEarly) })
  return <>
    <Button {...press} variant="primary" disabled={disabled}>{label}</Button>
    {early && <span role="status" className="order-last basis-full text-small font-strong text-warning-text">{early}</span>}
  </>
}

/** How many rows stand open in a list of them; of more than `most`, the first few, the others one press away. */
const OPEN = { most: 3, first: 2, ended: 10 }

/** The rows seen at the site already, each with the site's own line; how far it was seen is always said. `onTake`: absent while a row is up. */
function SeenThere({ rows, any, changed, look, name, busy, onTake }: { rows: readonly ListRowView[]; any: boolean; changed: number; /** Null: looked at anew, and not seen (said above). */ look: Extract<ListLook, { state: 'seen' }> | null; name: (row: number) => string; busy: boolean; onTake?: (row: number) => void }) {
  const [open, setOpen] = useState(false)
  const how = look && THERE.how(look, iso => new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))
  const put = changed > 0 && <span data-there-changed className="block text-text">{THERE.changed(changed)}</span>
  // Some were seen and the member has decided on each: never "none was there".
  if (rows.length === 0) return <p data-there="0" className="mt-3 break-words text-small text-text-muted">{!any && THERE.none}{how}{put}</p>
  return (
    <div data-there={rows.length} className="mt-3 rounded-control border border-border p-3">
      <p className="text-body font-strong text-text">{THERE.there(rows.length)}</p>
      <p className="break-words text-small text-text-muted">{THERE.thereNote}{how}{put}</p>
      <ul className="mt-2 divide-y divide-border">
        {(open || rows.length <= OPEN.most ? rows : rows.slice(0, OPEN.first)).map(row => (
          <li key={row.row} data-there-row={row.row} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0 flex-1">
              <p className="break-words text-body font-strong text-text">{name(row.row)}</p>
              <p className="break-words text-small text-text-muted">{THERE.line(row.there ?? '')}</p>
            </div>
            {onTake && <Button size="sm" disabled={busy} onClick={() => onTake(row.row)}>{THERE.take}</Button>}
          </li>
        ))}
      </ul>
      {!open && rows.length > OPEN.most && <Button size="sm" onClick={() => setOpen(true)}>{W.oddMore(rows.length - OPEN.first)}</Button>}
    </div>
  )
}

/** What each part of a list is about to the member. */
const PHASE_STATE: Record<BrowserListView['phase'], InfoCardState> = { first: 'ask', rest: 'ask', running: 'running', each: 'ask', stopped: 'attention', finished: 'done' }

/**
 * A list on one card (owner decision 2026-12-24, 案2): its first rows each looked at, then how many go and what they add up
 * to, the rows unlike the others with why, the whole table with every value put right in place, and one press. Then where
 * each row stands, in words; a stop says which row, why, and what to do.
 * Draws what it is given: the rules are shared/browser-list.ts, what may be sent is the server's.
 */
export const BrowserListCard = memo(function BrowserListCard({ title, about, siteLabel, verb, table, edits, states, phase, person, ended, stop, first, look, accountUnchecked, cameBack = false, beside = [], respelled = [], chosen = [], leftOut = [], file, checking, leaving, message, busy = false, onFirst, onSkip, onTakeBefore, onEdits, onPress, onCancel, onPause, onAnswer, onOpenSite, onGoOn, onOpenFile }: BrowserListCardProps) {
  // A first row held for the member's press has gone nowhere yet, whatever the run calls it.
  const view = listTableView(table, edits, first?.places ? { ...states, [first.row]: { state: 'todo' } } : states, person)
  const v = listVerb(verb)
  const [corner] = useState<Corner>(() => ({ seen: false }))
  const [pairsSeen] = useState(() => new Set<string>())
  const pairsBox = useRef<HTMLSpanElement>(null)
  // Opened by the member: the whole table in the phase they opened it in, and every row out of the ordinary.
  const [wholeIn, setWholeIn] = useState<BrowserListView['phase'] | null>(null)
  const [oddOpen, setOddOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  /** What the one press stands for and was never on screen: brought into view, and said. */
  const showNext = (): string | null => {
    const pair = chosen.map(W.chosenPair).find(text => !pairsSeen.has(text))
    if (pair !== undefined) {
      const lines = [...(pairsBox.current?.querySelectorAll<HTMLElement>('[data-chosen-pair]') ?? [])]
      lines.find(el => el.dataset.chosenPair === pair)?.scrollIntoView({ block: 'start' })
      return W.chosenUnseen
    }
    return showUnseen(box.current, corner) ? W.unseenRest : null
  }
  const nameOf = (row: number) => W.rowName(row, view.rows[row]?.cells[view.nameColumn]?.text)
  // A row left out (or refused before) that is put right is judged by its values again; a row chosen stays chosen.
  const setCell = (row: number, column: number, value: string) => onEdits({ go: Object.fromEntries(Object.entries(edits.go).filter(([k, go]) => go || Number(k) !== row)), cells: { ...edits.cells, [row]: { ...edits.cells[row], [column]: value } } })
  const setGo = (row: number, go: boolean) => onEdits({ ...edits, go: { ...edits.go, [row]: go } })
  const done = view.rows.filter(r => r.state === 'done').length
  const sentUnseen = view.rows.filter(r => r.state === 'done' && r.is === 'unknown').length
  const onPage = view.rows.flatMap(r => (r.page ? [r.page] : []))
  const notOnPage = view.columns.map(c => c.label).filter(label => onPage.some(p => p.not.includes(label)))
  const pageLine = onPage.length > 0 ? W.onPage(onPage.length, view.columns.map(c => c.label).filter(label => onPage.every(p => p.saw.includes(label)))) : ''
  const alike = view.rows.filter(r => r.alike).map(r => nameOf(r.row))
  const alikeLine = alike.length > 0 ? W.alike(alike) : ''
  const differs = view.rows.filter(r => r.is === 'person' && r.wait === 'unknown_write').map(r => nameOf(r.row))
  const odd = view.rows.filter(r => r.state === 'todo' && !r.before && (r.there === null || r.goes) && (person || r.there !== null ? r.alone !== null : r.odds.length > 0 || r.why !== null))
  const before = view.rows.filter(r => r.before).length
  // Seen at the site: told apart from what went wrong, until the member chose the row or put it right.
  const seenThere = view.rows.filter(r => r.there !== null && !r.before && !r.goes)
  const looking = !ended && phase !== 'stopped' && phase !== 'finished' && look?.state === 'looking'
  // Said once instead of row by row; only what else is odd stays with its row.
  const atOnce = listForeignAtOnce(person, view.rows.filter(r => r.goes).map(r => r.row))
  const whyForeign = (why: string) => why === W.foreign || why.includes(W.changedMark)
  const whyAlone = (row: ListRowView | undefined) => (row?.alone ?? []).filter(why => !(atOnce !== null && whyForeign(why)))
  const oddRows = atOnce !== null ? odd.filter(r => r.why !== null || whyAlone(r).length > 0) : odd
  const notIn = view.rows.filter(r => r.state !== 'done' && !r.before && !(r.there !== null && !r.goes))
  const choosing = phase === 'rest' && !looking
  const byYou = view.rows.filter(r => states[r.row]?.byPerson).map(r => nameOf(r.row))
  const words = stop ? listStopWords(stop, nameOf, listProgressWords(view.rows, v, stop), accountUnchecked) : null
  const tooMany = view.going > BROWSER_REQUEST_PRESSES.list.max
  const ownCard = (phase === 'first' || phase === 'each') && first ? first : null
  const total: InfoValue | null = view.sums[0] ? { label: W.sumOf(view.sums[0].label), value: view.sums[0].text } : view.noSum ? { label: W.sum, value: <span className="text-body">{W.noSum}</span> } : null
  const count: InfoValue = { label: W.count(v), value: W.countOf(view.going) }
  const whyNotIn = (row: ListRowView) => (row.state !== 'todo' ? [listStateWords(row, v), row.why] : row.why ? [row.why] : row.there !== null ? row.alone ?? [] : row.odds.length > 0 && !row.goes && edits.go[row.row] === undefined ? [W.notChosen, ...row.odds.map(o => o.why)] : [W.leftOutByYou(v)]).filter(Boolean).join('。')

  // One row is looked at, or all is over: the table is one press away, but for the rows still to be put right.
  const folds = ownCard !== null || phase === 'finished'
  const whole = !folds || wholeIn === phase
  const rows = whole ? view.rows : phase === 'finished' && !ended ? notIn : []

  const line = phase === 'stopped' ? words && `${stop?.kind === 'person' ? `${words.headline}。` : ''}${words.note}${checking ? W.checking : `${pageLine}${alikeLine}`}`
    : looking ? THERE.looking
    : phase === 'finished' ? [...(ended ? [W.moved] : []), ...(checking ? [W.checking] : pageLine ? [pageLine] : []), ...(sentUnseen > 0 && !checking ? [`${W.finishedUnseen(sentUnseen)}。${alikeLine}`] : []), ...(differs.length > 0 ? [W.finishedDiffers(differs)] : []), ...(byYou.length > 0 ? [W.seenByYou(byYou)] : [])].join('') || undefined
      : phase === 'running' ? W.running(done, view.rows.length, v)
        : ownCard ? (ownCard.of === undefined ? W.first(ownCard.nth, view.rows.length, v) : W.eachOne(ownCard.nth, ownCard.of)) : choosing ? W.rest({ going: view.going, each: view.each, left: view.left - before }, v) : undefined
  const alerts: ReactNode[] = [
    ...(message ? [message] : []), ...(leaving ? [T.leaving] : []), ...(phase === 'stopped' && words && stop?.kind !== 'person' ? [words.headline] : []),
    ...(look?.state === 'not-seen' && (choosing || ownCard) ? [THERE.notSeen] : []), ...(ownCard?.why ? [ownCard.why] : []), ...(person?.byAi && (choosing || ownCard) ? [W.madeByAi] : []), ...(ownCard && atOnce !== null && ownCard.of === undefined ? [atOnce] : []),
    // The first rows say what the others will be like, so theirs are looked at with whatever is odd about them.
    ...(ownCard ? whyAlone(view.rows[ownCard.row]).filter(why => ownCard.of !== undefined || why !== W.otherShape) : []), ...(choosing && byYou.length > 0 ? [W.seenByYou(byYou)] : []), ...(choosing && tooMany ? [W.tooMany] : []),
    ...(chosen.length > 0 && (ownCard || choosing) ? [<ChosenPairs key="chosen" pairs={chosen} seen={pairsSeen} first={pairsBox} />] : []),
  ]
  const more = [
    ...(ownCard && ownCard.of === undefined ? [W.firstNote] : []), ...(phase === 'running' ? [W.runningNote] : []), ...(choosing ? [W.sameOnly, W.editNote] : []),
    ...(respelled.length > 0 ? [W.respelled(respelled)] : []), ...(leftOut.length > 0 ? [W.leftOut(leftOut)] : []), ...(notOnPage.length > 0 ? [BROWSER_WORK_CARD_WORDS.notShown(notOnPage)] : []),
  ]

  // One of the two is the card's main button: the login first, going on once they came back.
  const goOnFirst = accountUnchecked === true && cameBack
  const signIn = <Button variant={goOnFirst ? 'secondary' : 'primary'} disabled={busy} onClick={onOpenSite}>{W.login}</Button>
  const goOnSigned = <Button variant={goOnFirst ? 'primary' : 'secondary'} disabled={busy} onClick={onGoOn}>{accountUnchecked ? W.sameGoOn : W.goOn}</Button>
  const primary = ownCard ? (ownCard.places ? <PressRows key={ownCard.row} label={W.firstPress(v.go)} disabled={busy} onPress={onFirst} /> : undefined)
    : choosing ? <PressRows key={JSON.stringify(edits)} label={view.going === 0 && view.each > 0 ? W.eachPress(view.each) : W.press(view.going, v.go)} disabled={busy || view.going + view.each === 0 || tooMany} onPress={onPress} showMore={showNext} />
      : stop?.kind === 'login' ? (goOnFirst ? goOnSigned : signIn)
        : stop && stop.kind !== 'unknown' && stop.kind !== 'each' ? <Button variant="primary" disabled={busy} onClick={onGoOn}>{stop.kind === 'could-not' ? W.again : W.goOn}</Button>
          : phase === 'finished' && notIn.length > 0 && !ended ? <Button variant="primary" disabled={busy} onClick={onGoOn}>{W.retry}</Button> : undefined
  const others = <>
    {ownCard?.places && <Button disabled={busy} onClick={onSkip}>{W.skip(v)}</Button>}
    {(ownCard || phase === 'running' || looking || checking) && <Button disabled={busy && !looking && !checking} onClick={onPause}>{W.pause}</Button>}
    {choosing && <Button disabled={busy} onClick={onCancel}>{W.cancel}</Button>}
    {stop?.kind === 'login' && (goOnFirst ? signIn : goOnSigned)}
    {stop?.kind === 'could-not' && (stop.account || stop.openSite) && <Button disabled={busy} onClick={onOpenSite}>{W.openSite}</Button>}
    {stop?.kind === 'unknown' && <>
      <Button onClick={onOpenSite}>{W.openSite}</Button>
      <Button disabled={busy} onClick={() => onAnswer(stop.row, true)}>{W.was}</Button>
      <Button disabled={busy} onClick={() => onAnswer(stop.row, false)}>{W.wasNot}</Button>
    </>}
  </>

  return (
    <InfoCard state={phase === 'finished' && notIn.length > 0 ? 'attention' : stop?.kind === 'person' ? 'plain' : PHASE_STATE[phase]} label={title} title={title} where={siteLabel} data={{ 'data-list-phase': phase }}
      line={line} alerts={alerts} primary={primary} others={others} note={choosing && view.going > 0 ? W.pressNote(view.sums[0], view.going) : undefined}
      keyValues={choosing && view.going > 0 ? (total ? [count, total] : [count]) : phase === 'finished' ? [{ label: W.finishedOf(view.rows.length), value: v.wentOf(listCounts(view.rows).done) }] : undefined}
      values={choosing ? view.sums.slice(1).map(s => ({ label: W.sumOf(s.label), value: s.text })) : (ownCard?.places ?? []).map(p => ({
        label: p.name, value: p.value || W.empty, from: p.column === null ? W.firstNoColumn : p.column === p.name ? undefined : W.firstColumn(p.column), data: { 'data-first-place': p.name },
      }))}
      more={more.length > 0 ? more.map((m, i) => <p key={i} data-respelled={respelled.length > 0 && m === W.respelled(respelled) ? '' : undefined}>{m}</p>) : undefined}>

      {about && <p data-for-record className="mt-2 break-words text-body text-text">{about.line}</p>}
      {ownCard && !ownCard.places && <p role="status" className="mt-2 flex items-center gap-1 text-body text-text"><CircleNotch size={15} weight="bold" aria-hidden className="animate-spin motion-reduce:animate-none" />{W.firstWorking}</p>}

      {choosing && odd.length > 0 && (
        <Callout tone="warning" title={!person && !odd.every(r => r.alone) ? W.oddHeadline(odd.length) : view.each > 0 ? W.alone(view.each) : W.allOut(v)} className="mt-3">
          <p className="text-small">{atOnce !== null ? atOnce : person || odd.every(r => r.alone) ? W.aloneNote : odd.some(r => r.alone) ? W.oddAndAlone(v) : W.oddNote(v)}</p>
          <ul className="mt-2 divide-y divide-warning-border">
            {(oddOpen || oddRows.length <= OPEN.most ? oddRows : oddRows.slice(0, OPEN.first)).map(row => {
              const hole = row.odds.find(o => o.kind === 'empty')
              const choices = hole ? view.columns[hole.column].choices : null
              return (
                <li key={row.row} data-odd-row={row.row} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 flex-1 text-text">
                    <p className="break-words font-strong">{nameOf(row.row)}</p>
                    {row.why && <p className="break-words text-small text-text-muted">{row.why}</p>}
                    {(row.alone ? whyAlone(row) : row.odds.map(o => o.why)).map((why, i) => <p key={i} className="break-words text-small text-text-muted">{why}</p>)}
                  </div>
                  {hole && choices
                    ? (
                      <select aria-label={W.choose(view.columns[hole.column].label)} value="" onChange={e => setCell(row.row, hole.column, e.target.value)}
                        className="h-[var(--size-control)] rounded-control border border-border-control bg-surface px-2 text-body text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">
                        <option value="">{W.choose(view.columns[hole.column].label)}</option>
                        {choices.map(c => <option key={c}>{c}</option>)}
                      </select>
                    )
                    : <Button size="sm" aria-pressed={person || row.alone ? undefined : row.goes} onClick={() => setGo(row.row, !row.goes)}>{person || row.alone ? (row.goes ? v.not : v.go) : row.goes ? W.taken(v) : W.take(v)}</Button>}
                </li>
              )
            })}
          </ul>
          {!oddOpen && oddRows.length > OPEN.most && <Button size="sm" onClick={() => setOddOpen(true)}>{W.oddMore(oddRows.length - OPEN.first)}</Button>}
        </Callout>
      )}

      {phase === 'running' && <div className="my-3"><UsageBar value={done} max={view.rows.length} /></div>}

      {phase === 'finished' && notIn.length > 0 && (
        <Callout tone="warning" title={W.notIn(notIn.length)} className="mt-3">
          <ul className="list-disc space-y-1 pl-5 text-text">
            {(ended ? notIn.slice(0, OPEN.ended) : notIn).map(row => <li key={row.row} className="break-words">{ended ? nameOf(row.row) : `${nameOf(row.row)}：${whyNotIn(row)}`}</li>)}
            {ended && notIn.length > OPEN.ended && <li>{W.notInMore(notIn.length - OPEN.ended)}</li>}
          </ul>
          {!ended && <p className="mt-2 text-small">{W.notInNote}</p>}
        </Callout>
      )}

      {(look?.state === 'seen' || (look?.state === 'not-seen' && seenThere.length > 0)) && !ended && (ownCard || choosing || phase === 'finished') && <SeenThere rows={seenThere} any={Object.values(states).some(s => s.there)} changed={view.rows.filter(r => r.there === null && r.state !== 'done' && look.state === 'seen' && r.row in look.changed).length} look={look.state === 'seen' ? look : null} name={nameOf} busy={busy} onTake={choosing || phase === 'finished' ? row => setGo(row, true) : undefined} />}
      {before > 0 && !ended && (choosing || phase === 'finished') && (
        <p data-sent-before className="mt-3 text-small text-text-muted">{W.before(before)} <button type="button" disabled={busy} onClick={onTakeBefore} className="rounded-small underline hover:text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">{W.takeBefore(v)}</button></p>
      )}
      {!choosing && !folds && <p className="mt-2 text-small text-text">{listCountsWords(view.rows, v)}</p>}
      {file && (
        <p data-list-file className="mt-3 break-words text-small text-text-muted">
          {W.file}{onOpenFile ? <button type="button" onClick={onOpenFile} className="rounded-small underline hover:text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">{file.path}</button> : file.path}{file.byAi && W.fileByAi}{person?.copied && !person.byAi && (choosing || ownCard) && <span className="ml-2">{W.lookFirst}</span>}
        </p>
      )}
      {folds && <Button size="sm" className="mt-2" aria-expanded={whole} onClick={() => setWholeIn(whole ? null : phase)}>{whole ? W.fold : W.whole(view.rows.length)}</Button>}
      {rows.length > 0 && <RowsTable key={whole ? 'whole' : 'part'} corner={whole ? corner : undefined} box={box} view={view} rows={rows} v={v} choosing={choosing} undecided={phase === 'first'} look={stop && 'row' in stop ? stop.row ?? null : null} onCell={setCell} onGo={setGo}
        editable={row => !busy && !ended && (((choosing || looking) && row.state === 'todo') || (phase === 'finished' && row.state !== 'done'))} />}
      {beside.length > 0 && !ownCard && <p data-beside className="mt-1 break-words text-small text-text">{W.beside(beside, phase === 'finished')}</p>}
    </InfoCard>
  )
})
