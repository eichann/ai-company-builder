import { memo, useState, type ReactNode } from 'react'
import { CheckCircle } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { Facts, InfoCard, KeyValues, MoreSection, type InfoCardState, type InfoValue } from '../../../shared/ui/InfoCard'
import { BROWSER_WRITE_CARD_WORDS as W, type BrowserWriteGetResult, type BrowserWriteView } from '../../../../shared/browser-line-writes'
import type { BrowserInspectionView } from '../../../../shared/browser-inspection'
import { useInterval } from '../../../shared/hooks/useInterval'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { UNSEEN_WORDS as UW } from '../../../../shared/browser-entered'
import { BROWSER_WORK_CARD_WORDS as WW, pressMoneyText, writeLineSaid } from '../../../../shared/browser-frame-writes'
import { CARRIED_WORDS, computedTimes } from '../../../../shared/browser-carried'
import { BROWSER_WAITING_WORDS } from '../../../../shared/browser-waiting-cards'
import { cardReminderCalls, type ReminderCalls, allowBrowserWrite, pressBrowserWrite, cancelBrowserWrite, confirmBrowserWrite, confirmBrowserWriteValue, getBrowserWriteCard, openBrowserSite, runBrowserWrite, type BrowserStopDecisions, type BrowserWriteAnswers, type BrowserWriteOutbound, type BrowserWriteReads } from '../api'
import { WRITE_CARD_UNREADABLE, useBrowserWrite } from '../hooks/useBrowserWrite'
import { useCardWait, type CardWaitAround } from '../hooks/useCardWait'
import { putWrite } from '../writeStore'
import { cardChecks, splitHeadline, writeCardRefreshMs } from '../model'
import { CarriedValues } from './CarriedValues'
import { OperatorTrail } from './OperatorTrail'
import { OpenSiteWindow } from '../../../shared/ui/OpenSiteWindow'
import { BROWSER_WORDS } from '../../../../shared/browser-operation'
import { FilledPicture } from './FilledPicture'
import { PressAsk, SettledButton } from './PressAsk'
import { TextValue } from './TextValue'
import { inPieces, useAllSeen } from './SeenPieces'
import { StopAsk } from './StopAsk'
import { BROWSER_STOP_WORDS as STOP } from '../../../../shared/browser-operator-trail'
import { ReminderPanel } from '../../../shared/ui/reminders/ReminderPanel'
import { ReminderEntrust, ReminderPermit } from '../../../shared/ui/reminders/ReminderEntrust'
import { REMINDER_WORDS, type ReminderChoice } from '../../../../shared/reminder-views'
import { FixDraftAsk } from './FixDraftAsk'

/** Whose turn it is and how it ended; green only where the site took it and nothing read back differs or is still open. */
function stateOf(view: BrowserWriteView): InfoCardState {
  const { result, card, next } = view
  if (!result && view.phase === 'finished') return card && card.state !== 'all_ok' ? 'attention' : 'plain'
  if (!result) return view.phase === 'failed' ? 'plain' : view.phase === 'running' || view.phase === 'preparing' ? 'running' : 'ask'
  if (next) return 'ask'
  if (result.unknown.length > 0 || result.confirm || result.outcome === 'partial') return 'attention'
  if (result.outcome !== 'succeeded') return 'plain'
  // Sent, and neither read back nor answered with a number: the member looks at the site.
  return card?.state === 'ng' || (card?.state === 'not_read' && !result.receipts?.length) ? 'attention' : 'done'
}

const time = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
}

const dayTime = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${time(iso)}`
}

function List({ heading, items }: { heading: string; items: readonly string[] }) {
  if (items.length === 0) return null
  return (
    <div className="mt-3">
      <p className="text-small text-text-muted">{heading}</p>
      <ul className="mt-1 list-disc pl-5 text-body text-text">{items.map((s, i) => <li key={i} className="break-words">{s}</li>)}</ul>
    </div>
  )
}

/**
 * A text the AI wrote or a value it would send, in the pieces a press waits for (`useAllSeen`); a long one or one of several
 * lines in a frame of its own, so no line of it passes for another row or for where it goes.
 */
const LONG_WRITTEN = 80
const isWritten = (text: string) => text.includes('\n') || text.length > LONG_WRITTEN
const writtenValue = (text: string) => isWritten(text)
  ? <span data-written-value className="block whitespace-pre-wrap rounded-control border border-[color:var(--color-border)] px-2 py-1">{inPieces(text)}</span>
  : inPieces(text)

/** Values under one line that says whose they are. */
function Headed({ heading, values, data }: { heading: string; values: readonly InfoValue[]; data?: Readonly<Record<`data-${string}`, string>> }) {
  if (values.length === 0) return null
  return <div {...data} className="mt-3"><p className="text-small text-text-muted">{heading}</p><Facts label={heading} values={values} /></div>
}

type Ports = { reads?: BrowserWriteReads; answers?: BrowserWriteAnswers; outbound?: BrowserWriteOutbound; decisions?: BrowserStopDecisions
  /** 催促 with this card's request (`view.reminders`): `press` is the request's one press, naming the content it entrusts. */
  reminders?: ReminderCalls
}

/**
 * A 「ブラウザ操作」 write card, in the app's one form (`InfoCard`): the values the AI proposed, each a person must confirm one
 * by one; then what will be done and ［任せる］ once; the write a person sends (`PressAsk`); then what came of it and, for a
 * write in doubt, ［済んでいた］［されていなかった］ from its time. No resend anywhere. In sight: where it goes, the values and
 * where they come from, what differs, could not be checked or was asked. Behind ［くわしく］: the addresses, what was read
 * back and by whom, the AI's memo. `readCard` draws what was read (handed in to keep the two files apart).
 */
export const BrowserWriteCard = memo(function BrowserWriteCard({ companyId, cardId, readCard, ports = {}, say, wait }: {
  companyId: string; cardId: string; ports?: Ports
  /** Draws what was read. */
  readCard: (view: BrowserInspectionView) => ReactNode
  /** The conversation's send of the member's own message (the stopped card's answers); absent: no such button. */
  say?: (text: string) => void
  /** What the conversation around the card knows while it waits for the member; absent outside one. */
  wait?: CardWaitAround
}) {
  const { waitRef, stopRef } = useCardWait(wait)
  const { view, message, key } = useBrowserWrite(companyId, cardId, ports.reads)
  const [busy, setBusy] = useState(false)
  // Read again while a run goes on or answer buttons are up (an answer given in the card's other window shows here too),
  // backing off; the window coming to the front starts the count again.
  const [reads, setReads] = useState(0)
  const { ref: entrusted, goToUnseen } = useAllSeen()
  useEventListener(window, 'focus', () => setReads(0))
  useInterval(() => {
    if (view?.result?.confirm) setReads(n => n + 1)
    void (ports.reads ? getBrowserWriteCard(companyId, cardId, ports.reads) : getBrowserWriteCard(companyId, cardId))
      .then(r => putWrite(key, r, WRITE_CARD_UNREADABLE)).catch(() => {})
  }, writeCardRefreshMs(cardId, view ?? null, busy, reads))
  const press = (call: () => Promise<BrowserWriteGetResult>) => {
    setBusy(true)
    void call()
      .catch((): BrowserWriteGetResult => ({ ok: false, message: WRITE_CARD_UNREADABLE }))
      .then(r => putWrite(key, r, WRITE_CARD_UNREADABLE))
      .finally(() => setBusy(false))
  }
  // A refused one leaves the card as it stands and says why at the row.
  const drawn = <A extends unknown[]>(call: (...args: A) => Promise<BrowserWriteGetResult>) => async (...args: A): Promise<string | null> => {
    const r = await call(...args)
    if (!r.ok) return r.message
    putWrite(key, r, WRITE_CARD_UNREADABLE)
    return null
  }
  const calls = ports.reminders ?? cardReminderCalls(companyId, cardId)
  const reminders = view?.reminders
    ? { card: view.reminders, ports: { revise: drawn(calls.revise), permit: drawn(calls.permit), entrust: drawn(calls.entrust), stop: drawn(calls.stop) } }
    : undefined
  const sendPress = (seq: number, pressed: boolean, choice?: ReminderChoice) =>
    press(() => (pressed && choice !== undefined ? calls.press(seq, choice) : ports.answers ? pressBrowserWrite(companyId, cardId, seq, pressed, ports.answers) : pressBrowserWrite(companyId, cardId, seq, pressed)))
  if (!view) {
    return <InfoCard label="書き込みのカード" state="plain" title={message ?? '読み込んでいます…'} />
  }
  const { result, next } = view
  const mine = view.mine ?? []
  const given = mine.flatMap((v): InfoValue[] => (v.from ? [] : [{ label: v.label, value: <TextValue text={v.money ? pressMoneyText(v.value) : v.value} /> }]))
  const preview = cardId.startsWith('bf_') ? view.values.map((v): InfoValue => ({ label: v.label, value: writtenValue(v.value), long: isWritten(v.value) })) : []
  const ready = view.phase === 'ready' && !!view.contentHash
  // A write task's card names its site by the domain; an opened line's card by a label, with the domain beside it.
  const seeHost = view.siteHost ?? (cardId.startsWith('bf_') ? view.siteLabel : null)
  const until = wait?.until ? BROWSER_WAITING_WORDS.until(time(wait.until)) : null
  const problem = view.message ?? message
  const checks = view.card && (result || view.phase === 'finished') ? cardChecks(view.card) : { alerts: [], differs: [] }
  // What was read before any write is what ［任せる］ is pressed on: in sight. After it, who checked what is a closer look.
  const read = view.card && (view.card.headline !== result?.headline || view.card.sections.length > 0 || view.card.checks.length > 0 || view.card.notes.length > 0 || view.card.account)
    ? readCard({ card: view.card, readAt: view.readAt ?? '', siteLabel: view.siteLabel }) : null
  const values = <>
    <CarriedValues values={mine.map(v => (v.money && v.from && !('calc' in v.from) ? { ...v, value: pressMoneyText(v.value) } : v))} readAt={dayTime} written={wait?.written() ?? null} after={!!result} draw={inPieces} />
    <Headed heading={W.ownValues} values={given} data={{ 'data-own-values': '' }} />
  </>
  const trail = view.trail ? <OperatorTrail trail={view.trail} asked={next && next.kind !== 'login' ? next.question : null} /> : null
  const times = computedTimes(mine, dayTime)
  const addresses = view.addresses || times ? <>{times && <MoreSection title={CARRIED_WORDS.cardCalcTimes}>{times}</MoreSection>}{view.addresses && <MoreSection title={W.planAddresses}>{view.addresses.join('\n')}</MoreSection>}</> : null
  const plan = view.sentences.length > 0 ? <MoreSection title={result ? W.wasToDo : W.willDo}>{view.sentences.join('\n')}</MoreSection> : null
  const forRecord = view.about ? <p data-for-record className="mt-3 break-words text-body text-text">{view.about.line}</p> : null
  const reminderPorts = reminders?.ports

  // A write the person sends from ACB (confirm: person): what will be sent, row by row as the page holds it, the rows they
  // did not give marked; nothing is sent until they press. The card is the confirmation (owner 12-23 §8-3: one press): the
  // press names the registration it shows (a card replaced meanwhile is never pressed), and main sends only the write whose
  // fingerprint is the one pressed.
  if (view.press) {
    return (
      <PressAsk key={view.press.seq} label={view.title} press={view.press} picture={view.picture} site={view.siteLabel} mine={mine} readAt={dayTime} written={wait?.written() ?? null} until={until} problem={problem} busy={busy} blockRef={waitRef} reminders={reminders} about={forRecord}
        onAnswer={(pressed, choice) => sendPress(view.press!.seq, pressed, choice)}
        more={<>
          {view.sentences[0] && <MoreSection title={W.aiWords}>{view.sentences[0]}</MoreSection>}
          {view.sentences.length > 1 && <MoreSection title={W.willDo}>{view.sentences.slice(1).join('\n')}</MoreSection>}
          {preview.length > 0 && <Headed heading={W.previewValues} values={preview} />}
          {addresses}{trail}
        </>} />
    )
  }

  // A write outside the run's promise waits for the person: nothing is sent until they answer.
  if (view.ask) {
    const { seq, unseen = [], items } = view.ask
    // Values nobody was shown and nothing else: the line and the values, the rest folded.
    const alone = unseen.length > 0 && items.length === 0
    const answer = (yes: boolean) => press(() => (ports.answers ? allowBrowserWrite(companyId, cardId, seq, yes, ports.answers) : allowBrowserWrite(companyId, cardId, seq, yes)))
    // ［書いてよい］ lets these go: like ［任せる］, the press counts once all of them has been on screen.
    return (
      <div key={seq} ref={entrusted}><InfoCard cardRef={waitRef} label={view.title} data={{ 'data-write-phase': view.phase, 'data-promise-ask': '' }} state="attention"
        title={view.ask.afterReply ? WW.askAfterReply : !alone ? WW.askTitle : UW.title(unseen)}
        // Where it goes stands above every value.
        line={<>{`${W.sendsTo}　`}<span className="text-text">{view.siteLabel}</span>（{view.ask.does}）</>}
        alerts={[...(problem ? [problem] : []), ...items.map((s, i) => <span key={i} className="whitespace-pre-wrap">{writtenValue(s)}</span>)]}
        values={unseen.map((u): InfoValue => { const text = UW.change(u.shown, u.value); return { label: u.label, value: writtenValue(text), long: isWritten(text), look: true } })}
        primary={<SettledButton key={seq} disabled={busy} goToUnseen={goToUnseen} onPress={() => answer(true)}>{WW.askAllow}</SettledButton>}
        others={<Button disabled={busy} onClick={() => answer(false)}>{WW.askDeny}</Button>}
        note={`${items.length === 0 ? UW.waits : WW.askNote}${until ?? ''}`}
        more={<><MoreSection title={W.address}>{`${view.siteLabel}${view.ask.address}`}</MoreSection>{plan}{addresses}{trail}</>}>
        {forRecord}
        <FilledPicture picture={view.picture} />
        {values}
      </InfoCard></div>
    )
  }

  if (result) {
    const state = stateOf(view)
    const asks = next && next.kind !== 'login'
    const said = splitHeadline(result.headline)
    // The numbers stand large: the same ones are not said again in the line.
    const receipts = result.receipts ?? []
    const rest = receipts.length > 0 && result.headline === WW.doneReceipt(receipts) ? '' : said.rest
    const big = receipts.slice(0, 2).map((r): InfoValue => ({ label: r.label, value: r.value, from: r.asSent ? W.receiptAsSent : W.receiptFrom }))
    // The card's one blue button: what it asks (the draft's mending, the 催促) before a look at the site.
    const asksElse = view.fixDraft || (result.outcome === 'succeeded' && !!reminders)
    const site = seeHost && !next ? <OpenSiteWindow size="md" variant={state === 'attention' && !asksElse ? 'primary' : undefined} label={BROWSER_WORDS.see} open={() => openBrowserSite(companyId, seeHost)} /> : null
    const confirm = result.confirm
    // Some went and some did not: which is which stands in sight. Else the addresses are a closer look.
    const split = result.outcome === 'partial' || (result.outcome !== 'succeeded' && result.done.length > 0)
    const lists = <><List heading={W.doneList} items={result.done} /><List heading={W.notDoneList} items={result.notDone} /></>
    // The answer is of one write; the others in doubt stay in sight, never as if it were of them too.
    const about = confirm?.line === undefined ? result.unknown : [confirm.line]
    const at = confirm?.line === undefined ? -1 : result.unknown.indexOf(confirm.line)
    const others = confirm?.line === undefined ? [] : result.unknown.filter((_, i) => i !== at)
    const settle = (answer: 'done' | 'not_done') => press(() => (ports.answers ? confirmBrowserWrite(companyId, cardId, answer, ports.answers) : confirmBrowserWrite(companyId, cardId, answer)))
    const seen = !asks && state === 'attention' && rest !== ''
    return (
      <InfoCard label={view.title} data={{ 'data-write-phase': view.phase }} state={state} title={asks ? STOP.decide : said.title} where={asks || seeHost === null ? view.siteLabel : undefined}
        line={asks || seen || rest === '' ? undefined : rest}
        alerts={[...(problem ? [problem] : []), ...(seen ? [<span key="said" role="status">{rest}</span>] : []), ...checks.alerts, ...(result.unknown.length > 0 && (result.outcome !== 'unknown' || (!confirm && result.done.length + result.notDone.length > 0)) ? [W.unknownCount(result.unknown.length)] : [])]}
        primary={site ?? undefined}
        others={confirm?.canNow ? <>
          <Button disabled={busy} onClick={() => settle('done')}>{W.confirmDone}</Button>
          <Button disabled={busy} onClick={() => settle('not_done')}>{W.confirmNotDone}</Button>
        </> : undefined}
        note={confirm ? (confirm.canNow ? W.confirmUnknown : confirm.from ? W.confirmAt(time(confirm.from)) : undefined) : undefined}
        more={<>{!split && lists}{!confirm && <List heading={W.unknownList} items={result.unknown} />}<List heading={W.byHandList} items={result.byHand} />{plan}{preview.length > 0 && <Headed heading={W.previewValues} values={preview} />}{read}{addresses}{trail}</>}>
        {forRecord}
        {/* A stopped run: what it asks first (the operator's question with its two answers), then why it stopped, once. */}
        {next && <StopAsk next={next} companyId={companyId} cardId={cardId} host={view.siteLabel} say={say} screen={view.screen} decisions={ports.decisions} blockRef={stopRef} />}
        {asks && <p role="status" className="mt-3 text-body text-text-muted">{result.headline}</p>}
        {view.fixDraft && <FixDraftAsk say={say} beside={!!next} />}
        {receipts.length > 0 && <KeyValues values={big as [InfoValue]} />}
        {receipts.length > 2 && <Facts values={receipts.slice(2).map(r => ({ label: r.label, value: r.value, from: r.asSent ? W.receiptAsSent : W.receiptFrom }))} />}
        {result.afterSend && <List heading={W.afterSend} items={result.afterSend} />}
        {checks.differs.length > 0 && <Facts label={W.differs} values={checks.differs} />}
        {split && lists}
        {result.tried && <List heading={W.tried} items={result.tried} />}
        {/* Asked of the member: which write it is about stands with the question. */}
        {confirm && <><List heading={W.confirmList} items={about.map(writeLineSaid)} /><List heading={W.otherUnknownList} items={others.map(writeLineSaid)} /></>}
        {values}
        {/* The request went: its 催促 as they go on, or what is still missing to entrust them. */}
        {result.outcome === 'succeeded' && reminders && reminderPorts && (
          <div className="mt-3">
            {reminders.card.is === 'on' && <ReminderPanel reminder={reminders.card.reminder} ports={reminderPorts} />}
            {reminders.card.is === 'offer' && <ReminderEntrust key={reminders.card.offer.hash} offer={reminders.card.offer} lead={REMINDER_WORDS.later} label={REMINDER_WORDS.laterButton} ports={reminderPorts} />}
            {reminders.card.is === 'permit' && <><p className="text-body text-text">{REMINDER_WORDS.later}</p><ReminderPermit via={reminders.card.via} needs={reminders.card.needs} permit={reminderPorts.permit} /></>}
          </div>
        )}
        {/* What a stop asks says itself how the work goes on: said once. */}
        {result.outcome !== 'succeeded' && !next && <p className="mt-3 text-small text-text-muted">{W.noResend}</p>}
      </InfoCard>
    )
  }

  const confirming = view.phase === 'confirming'
  const title = confirming ? W.confirmHeading : view.phase === 'preparing' ? W.preparing : ready ? W.readyTitle : view.phase === 'running' ? W.runningTitle : view.title
  return (
    <InfoCard cardRef={ready ? waitRef : undefined} label={view.title} data={{ 'data-write-phase': view.phase }} state={stateOf(view)} title={title} where={ready ? undefined : view.siteLabel}
      line={view.sentences[0]} alerts={[...(problem ? [problem] : []), ...checks.alerts]}
      values={ready ? [{ label: W.sendsTo, value: view.siteLabel }] : []}
      primary={ready ? <SettledButton key={view.contentHash} disabled={busy} goToUnseen={goToUnseen} onPress={() => press(() => (ports.outbound ? runBrowserWrite(companyId, cardId, view.contentHash as string, ports.outbound) : runBrowserWrite(companyId, cardId, view.contentHash as string)))}>
        {busy ? W.entrusting : W.entrust}
      </SettledButton> : undefined}
      others={ready && view.cancellable ? <Button disabled={busy} onClick={() => press(() => (ports.outbound ? cancelBrowserWrite(companyId, cardId, ports.outbound) : cancelBrowserWrite(companyId, cardId)))}>{W.cancel}</Button> : undefined}
      note={ready ? until ?? undefined : undefined}
      more={addresses || trail ? <>{addresses}{trail}</> : undefined}>
      {forRecord}
      {view.sentences.length > 1 && <ul aria-label={W.willDo} className="mt-3 space-y-1 text-body text-text">{view.sentences.slice(1).map((s, i) => <li key={i} className="break-words">{s}</li>)}</ul>}
      {confirming && <>
        <p className="mt-3 text-small text-text-muted">{W.aiProposed}</p>
        <Facts values={view.values.map(v => ({
          label: v.label, value: v.value, look: v.needsConfirm && !v.confirmed,
          from: v.needsConfirm && (v.confirmed
            ? <span className="inline-flex items-center gap-1 text-success-text"><CheckCircle size={13} weight="fill" aria-hidden />{W.confirmed}</span>
            : <Button size="sm" disabled={busy} onClick={() => press(() => (ports.answers ? confirmBrowserWriteValue(companyId, cardId, v.name, ports.answers) : confirmBrowserWriteValue(companyId, cardId, v.name)))}>{W.confirm}</Button>),
        }))} />
      </>}
      {/* What ［任せる］ lets go: like ［申請する］, the press counts once all of it has been on screen. */}
      <div key={view.contentHash} ref={entrusted}>
        {preview.length > 0 && <Headed heading={W.previewValues} values={preview} />}
        {values}
      </div>
      {read}
    </InfoCard>
  )
})
