import { memo, useState, type ReactNode } from 'react'
import { CheckCircle, Globe, PencilSimple, WarningCircle } from '@phosphor-icons/react'
import { Button, Callout } from '../../../shared/ui/primitives'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { BROWSER_WRITE_CARD_WORDS as W, type BrowserWriteGetResult, type BrowserWriteView } from '../../../../shared/browser-line-writes'
import type { BrowserInspectionView } from '../../../../shared/browser-inspection'
import { useInterval } from '../../../shared/hooks/useInterval'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { BROWSER_WORK_CARD_WORDS as WW } from '../../../../shared/browser-frame-writes'
import { CARRIED_WORDS } from '../../../../shared/browser-carried'
import { BROWSER_WAITING_WORDS } from '../../../../shared/browser-waiting-cards'
import { allowBrowserWrite, pressBrowserWrite, cancelBrowserWrite, confirmBrowserWrite, confirmBrowserWriteValue, getBrowserWriteCard, openBrowserSite, runBrowserWrite, type BrowserStopDecisions, type BrowserWriteAnswers, type BrowserWriteOutbound, type BrowserWriteReads } from '../api'
import { WRITE_CARD_UNREADABLE, useBrowserWrite } from '../hooks/useBrowserWrite'
import { useCardWait, type CardWaitAround } from '../hooks/useCardWait'
import { putWrite } from '../writeStore'
import { writeCardRefreshMs } from '../model'
import { OperatorTrail } from './OperatorTrail'
import { OpenSiteWindow } from '../../../shared/ui/OpenSiteWindow'
import { BROWSER_WORDS } from '../../../../shared/browser-operation'
import { Folded, PressAsk, SendsTo, SettledButton } from './PressAsk'
import { StopAsk } from './StopAsk'
import { ReminderPanel } from '../../../shared/ui/reminders/ReminderPanel'
import { ReminderEntrust, ReminderPermit } from '../../../shared/ui/reminders/ReminderEntrust'
import { REMINDER_WORDS, type ReminderChoice, type ReminderPorts } from '../../../../shared/reminder-views'
import { FixDraftAsk } from './FixDraftAsk'


// Confirming and awaiting ［任せる］ are amber (the member's turn), a run in doubt is amber too (they check the site),
// all done green, a stop grey (design-system.md 「止まっている」の色).
function frame(view: BrowserWriteView): StateBoxTone {
  if (view.result) return view.result.outcome === 'succeeded' ? 'ok' : view.result.outcome === 'unknown' ? 'warn' : 'plain'
  if (view.phase === 'failed') return 'plain'
  return view.phase === 'running' || view.phase === 'preparing' ? 'info' : 'awaiting'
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

function List({ heading, items, tone }: { heading: string; items: readonly string[]; tone?: 'muted' }) {
  if (items.length === 0) return null
  return (
    <div className="mt-2">
      <p className="text-small font-strong text-text-muted">{heading}</p>
      <ul className={`mt-1 list-disc pl-5 text-body ${tone === 'muted' ? 'text-text-muted' : 'text-text'}`}>
        {items.map((s, i) => <li key={i}>{s}</li>)}
      </ul>
    </div>
  )
}

/** The calls of a card's 催促, each answered with the card as it then is. */
export type ReminderCalls = { press: (seq: number, choice: ReminderChoice) => Promise<BrowserWriteGetResult> }
  & { [K in keyof ReminderPorts]: (...args: Parameters<ReminderPorts[K]>) => Promise<BrowserWriteGetResult> }

type Ports = { reads?: BrowserWriteReads; answers?: BrowserWriteAnswers; outbound?: BrowserWriteOutbound; decisions?: BrowserStopDecisions
  /** 催促 with this card's request (`view.reminders`): `press` is the request's one press, naming the content it entrusts. Absent: no row. */
  reminders?: ReminderCalls
}

/**
 * A 「ブラウザ操作」 write card (agent-browser.md "Writing on the new path"): the values the AI proposed, each a person must
 * confirm one by one; then what main read from the site and what will be done, ［任せる］ once; then the result with the
 * stopped card's four lists and, for a write in doubt, ［済んでいた］［されていなかった］ from its time. No resend anywhere.
 * `readCard` draws what was read (the inspection's body, handed in to keep the two files apart).
 */
export const BrowserWriteCard = memo(function BrowserWriteCard({ companyId, cardId, readCard, ports = {}, say, wait }: {
  companyId: string; cardId: string; ports?: Ports
  /** Draws what was read; `headline` false once this card says its result (the reason is said once). */
  readCard: (view: BrowserInspectionView, o: { headline: boolean }) => ReactNode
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
  const calls = ports.reminders
  const reminders = calls && view?.reminders
    ? { card: view.reminders, ports: { revise: drawn(calls.revise), permit: drawn(calls.permit), entrust: drawn(calls.entrust), stop: drawn(calls.stop) } }
    : undefined
  const sendPress = (seq: number, pressed: boolean, choice?: ReminderChoice) =>
    press(() => (pressed && choice !== undefined && ports.reminders ? ports.reminders.press(seq, choice) : ports.answers ? pressBrowserWrite(companyId, cardId, seq, pressed, ports.answers) : pressBrowserWrite(companyId, cardId, seq, pressed)))
  if (!view) {
    return (
      <section role="group" aria-label="書き込みのカード" className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
        <p className="text-body text-text-muted">{message ?? '読み込んでいます…'}</p>
      </section>
    )
  }
  const result = view.result
  const carried = (view.mine ?? []).filter(v => v.from)
  const given = (view.mine ?? []).filter(v => !v.from)
  const ready = view.phase === 'ready' && !!view.contentHash
  // A write task's card names its site by the domain; an opened line's card by a label, with the domain beside it.
  const seeHost = view.siteHost ?? (cardId.startsWith('bf_') ? view.siteLabel : null)
  const until = wait?.until ? BROWSER_WAITING_WORDS.until(time(wait.until)) : null
  // What the press card already says on top is not said again below it.
  const willDo = view.press ? view.sentences.slice(1) : view.sentences
  return (
    <section ref={ready ? waitRef : undefined} role="group" aria-label={view.title} data-write-phase={view.phase} className={`my-2 rounded-card border p-3 ${STATE_BOX[frame(view)]}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Globe size={15} weight="bold" aria-hidden className="text-text-muted" />
        <span className="text-title text-text">{view.title}</span>
        <span className="text-small text-text-muted">{view.siteLabel}</span>
      </div>

      {/* A stopped run: what it asks first (the operator's question with its two answers), then why it stopped, once. */}
      {/* A write outside the run's promise waits for the person (agent-browser.md "The run's promise"): nothing is sent until they answer. */}
      {view.ask && (
        <div ref={waitRef} data-promise-ask className="mt-2">
          <Callout tone="warning">
            <p className="text-body font-strong text-text">{WW.askHeadline}</p>
            <SendsTo site={view.siteLabel} does={view.ask.does} address={view.ask.address} />
            <ul className="mt-1 list-disc pl-5 text-body text-text">{view.ask.items.map((s, i) => <li key={i} className="whitespace-pre-wrap break-words">{s}</li>)}</ul>
          </Callout>
          <div className="mt-2 flex flex-wrap gap-2">
            <SettledButton key={view.ask.items.join('\n')} size="sm" disabled={busy} onPress={() => press(() => (ports.answers ? allowBrowserWrite(companyId, cardId, true, ports.answers) : allowBrowserWrite(companyId, cardId, true)))}>{WW.askAllow}</SettledButton>
            <Button size="sm" disabled={busy} onClick={() => press(() => (ports.answers ? allowBrowserWrite(companyId, cardId, false, ports.answers) : allowBrowserWrite(companyId, cardId, false)))}>{WW.askDeny}</Button>
          </div>
          {until && <p className="mt-1 text-small text-text-muted">{until}</p>}
        </div>
      )}

      {/* A write the person sends from ACB (confirm: person): what will be sent, row by row as the page holds it, the
          AI-entered rows marked; nothing is sent until they press. The card is the confirmation (owner 12-23 §8-3: one
          press): the press names the registration it shows (a card replaced meanwhile is never pressed), and main sends
          only the write whose fingerprint is the one pressed. */}
      {view.press && (
        <PressAsk key={view.press.seq} press={view.press} site={view.siteLabel} what={view.sentences[0]} written={wait?.written() ?? null} until={until} busy={busy} blockRef={waitRef} reminders={reminders}
          onAnswer={(pressed, choice) => sendPress(view.press!.seq, pressed, choice)} />
      )}

      {result && view.next && view.next.kind !== 'login' && <StopAsk next={view.next} companyId={companyId} cardId={cardId} host={view.siteLabel} say={say} screen={view.screen} decisions={ports.decisions} blockRef={stopRef} />}
      {result && <p role="status" className="mt-1 text-body font-strong text-text">{result.headline}</p>}
      {result && view.next?.kind === 'login' && <StopAsk next={view.next} companyId={companyId} cardId={cardId} host={view.siteLabel} say={say} screen={view.screen} decisions={ports.decisions} blockRef={stopRef} />}
      {result && view.fixDraft && <FixDraftAsk say={say} />}

      {/* The request went: its 催促 as they go on, or what is still missing to entrust them. */}
      {result?.outcome === 'succeeded' && reminders && (
        <div className="mt-2">
          {reminders.card.is === 'on' && <ReminderPanel reminder={reminders.card.reminder} ports={reminders.ports} />}
          {reminders.card.is === 'offer' && <ReminderEntrust key={reminders.card.offer.hash} offer={reminders.card.offer} lead={REMINDER_WORDS.later} label={REMINDER_WORDS.laterButton} ports={reminders.ports} />}
          {reminders.card.is === 'permit' && <><p className="text-body text-text">{REMINDER_WORDS.later}</p><ReminderPermit via={reminders.card.via} needs={reminders.card.needs} permit={reminders.ports.permit} /></>}
        </div>
      )}

      {view.phase === 'confirming' && (
        <div className="mt-2">
          <p className="text-small font-strong text-text-muted">{W.confirmHeading}</p>
          <dl className="mt-1">
            {view.values.map(v => (
              <div key={v.name} className="flex flex-wrap items-center gap-2 py-1">
                <dt className="w-36 shrink-0 text-small text-text-muted">{v.label}</dt>
                <dd className="min-w-0 flex-1 text-body text-text">
                  {v.needsConfirm && <span className="mr-1 text-small text-warning-text">{W.aiProposed}：</span>}
                  <span className="break-words">{v.value}</span>
                  {v.needsConfirm && (v.confirmed
                    ? <span className="ml-2 inline-flex items-center gap-1 text-small text-success-text"><CheckCircle size={13} weight="fill" aria-hidden />{W.confirmed}</span>
                    : <Button size="sm" className="ml-2" disabled={busy} onClick={() => press(() => (ports.answers ? confirmBrowserWriteValue(companyId, cardId, v.name, ports.answers) : confirmBrowserWriteValue(companyId, cardId, v.name)))}>{W.confirm}</Button>)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {cardId.startsWith('bf_') && view.values.length > 0 && (
        <div className="mt-2">
          <p className="text-small font-strong text-text-muted">{W.previewValues}</p>
          <dl className="mt-1">
            {view.values.map(v => (
              <div key={v.name} className="flex flex-wrap gap-2 py-1">
                <dt className="w-36 shrink-0 text-small text-text-muted">{v.label}</dt>
                <dd className="min-w-0 flex-1 break-words text-body text-text">{v.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {/* Values the app carried from a site: whole and in sight, each with where it was read. */}
      {carried.length > 0 && (
        <div data-carried-values className="mt-2">
          <p className="text-small font-strong text-text-muted">{CARRIED_WORDS.cardHeading}</p>
          <dl className="mt-1">
            {carried.map((v, i) => (
              <div key={i} className="flex flex-wrap gap-2 py-1">
                <dt className="w-36 shrink-0 text-small text-text-muted">{v.label}</dt>
                <dd className="min-w-0 flex-1 break-words text-body text-text">
                  {v.value}
                  <p className="text-small text-text-muted">{CARRIED_WORDS.cardFrom(v.from!, dayTime(v.from!.at))}</p>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {/* The member's own values, whole: each label with its length, opening to the full text (line breaks kept). */}
      {given.length > 0 && (
        <div data-own-values className="mt-2">
          <p className="text-small font-strong text-text-muted">{W.ownValues}</p>
          <dl className="mt-1">
            {given.map((v, i) => (
              <div key={i} className="flex flex-wrap gap-2 py-1">
                <dt className="w-36 shrink-0 text-small text-text-muted">{v.label}</dt>
                <dd className="min-w-0 flex-1 text-body text-text">
                  <details>
                    <summary className="cursor-pointer text-small text-text-muted hover:text-text">{W.ownValueLength([...v.value].length)}</summary>
                    <p className="mt-1 whitespace-pre-wrap break-words">{v.value}</p>
                  </details>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {willDo.length > 0 && <div className="mt-2">
        <p className="text-small font-strong text-text-muted">{W.willDo}</p>
        <ul className="mt-1 space-y-1">
          {willDo.map((s, i) => (
            <li key={i} className="flex items-start gap-1.5 text-body text-text"><PencilSimple size={14} aria-hidden className="mt-0.5 shrink-0 text-text-muted" />{s}</li>
          ))}
        </ul>
      </div>}
      {view.addresses && <Folded label={W.planAddresses}>{view.addresses.join('\n')}</Folded>}

      {view.phase === 'preparing' && <p role="status" className="mt-2 text-body text-text-muted">{W.preparing}</p>}
      {/* What was read; a card left with nothing to say once its headline is this card's (a stop before any write) is not drawn. */}
      {view.card && (view.card.headline !== result?.headline || view.card.sections.length > 0 || view.card.checks.length > 0 || view.card.notes.length > 0 || view.card.account)
        && readCard({ card: view.card, readAt: view.readAt ?? '', siteLabel: view.siteLabel }, { headline: view.card.headline !== result?.headline })}

      {view.phase === 'ready' && view.contentHash && (
        <div className="mt-2 flex items-center gap-2">
          <SettledButton key={view.contentHash} disabled={busy} onPress={() => press(() => (ports.outbound ? runBrowserWrite(companyId, cardId, view.contentHash as string, ports.outbound) : runBrowserWrite(companyId, cardId, view.contentHash as string)))}>
            {busy ? W.entrusting : W.entrust}
          </SettledButton>
          {view.cancellable && (
            <Button disabled={busy} onClick={() => press(() => (ports.outbound ? cancelBrowserWrite(companyId, cardId, ports.outbound) : cancelBrowserWrite(companyId, cardId)))}>
              {W.cancel}
            </Button>
          )}
        </div>
      )}
      {view.phase === 'ready' && view.contentHash && until && <p className="mt-1 text-small text-text-muted">{until}</p>}
      {view.phase === 'running' && !view.press && !view.ask && <p role="status" className="mt-2 text-body text-text-muted">{W.entrusting}</p>}

      {result && (
        <div className="mt-2">
          <List heading={W.doneList} items={result.done} />
          <List heading={W.notDoneList} items={result.notDone} tone="muted" />
          <List heading={W.unknownList} items={result.unknown} />
          <List heading={W.byHandList} items={result.byHand} />
          {/* However it ended, the site's own screen is one press away (what a stop asks has its own button). */}
          {seeHost && !view.next && <div data-see-site className="mt-2 flex flex-wrap items-center gap-2"><OpenSiteWindow label={BROWSER_WORDS.see} open={() => openBrowserSite(companyId, seeHost)} /></div>}
          {result.confirm && (
            <div className="mt-2">
              <p className="text-small text-text-muted">{W.confirmUnknown}</p>
              {result.confirm.canNow
                ? (
                  <div className="mt-1 flex gap-2">
                    <Button size="sm" disabled={busy} onClick={() => press(() => (ports.answers ? confirmBrowserWrite(companyId, cardId, 'done', ports.answers) : confirmBrowserWrite(companyId, cardId, 'done')))}>{W.confirmDone}</Button>
                    <Button size="sm" disabled={busy} onClick={() => press(() => (ports.answers ? confirmBrowserWrite(companyId, cardId, 'not_done', ports.answers) : confirmBrowserWrite(companyId, cardId, 'not_done')))}>{W.confirmNotDone}</Button>
                  </div>
                )
                : result.confirm.from && <p className="mt-1 text-small text-text-muted">{W.confirmAt(time(result.confirm.from))}</p>}
            </div>
          )}
          {/* The question's note under its buttons already says nothing done is sent again: said once. */}
          {view.next?.kind !== 'decide' && <p className="mt-2 text-small text-text-muted">{W.noResend}</p>}
        </div>
      )}

      {view.trail && <OperatorTrail trail={view.trail} asked={view.next && view.next.kind !== 'login' ? view.next.question : null} />}

      {(view.message || message) && (
        <Callout tone="warning" className="mt-2"><span className="inline-flex items-start gap-1"><WarningCircle size={14} weight="fill" aria-hidden className="mt-0.5" />{view.message ?? message}</span></Callout>
      )}
    </section>
  )
})
