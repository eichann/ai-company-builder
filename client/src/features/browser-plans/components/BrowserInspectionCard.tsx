import { memo } from 'react'
import { CheckCircle, Hourglass, WarningCircle, XCircle } from '@phosphor-icons/react'
import { Facts, InfoCard, KeyValues, type InfoCardState } from '../../../shared/ui/InfoCard'
import { BROWSER_STOP_WORDS } from '../../../../shared/browser-operator-trail'
import { splitHeadline } from '../model'
import { BROWSER_CARD_CHECKED_BY_WORDS, BROWSER_CARD_MARK_WORDS, type BrowserCard, type BrowserCardMark, type BrowserCardRow, type BrowserCardValue } from '../../../../../shared/core/browser-card'
import { BROWSER_INSPECTION_CARD_WORDS as W, type BrowserInspectionView } from '../../../../shared/browser-inspection'
import { BROWSER_LIST_REF_RE } from '../../../../shared/browser-list-card'
import type { BrowserInspectionReads } from '../api'
import { useBrowserInspection } from '../hooks/useBrowserInspection'
import { useCardWait, type CardWaitAround } from '../hooks/useCardWait'
import { BrowserWriteCard } from './BrowserWriteCard'
import { BrowserListWork } from './BrowserListWork'
import { OperatorTrail } from './OperatorTrail'
import { OpenSiteWindow } from '../../../shared/ui/OpenSiteWindow'
import { BROWSER_WORDS } from '../../../../shared/browser-operation'
import { openBrowserSite } from '../api'
import { StopAsk } from './StopAsk'
import { FixDraftAsk } from './FixDraftAsk'
import { SiteReadingPart, SiteReadingRest } from './SiteReadingPart'

// Everything ✓ is green; a ✗ or something unread asks the member to look at the site, so amber.
const STATE: Record<BrowserCard['state'], InfoCardState> = { all_ok: 'done', ng: 'attention', not_read: 'attention' }

const MARK: Record<BrowserCardMark, { icon: typeof CheckCircle; className: string }> = {
  ok: { icon: CheckCircle, className: 'text-success-text' },
  ng: { icon: XCircle, className: 'text-danger-text' },
  unreadable: { icon: WarningCircle, className: 'text-warning-text' },
  later: { icon: Hourglass, className: 'text-text-muted' },
}

const time = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
}

/** A value as the site showed it, or 「読み取れませんでした」 in amber — never a stand-in. */
function Value({ value }: { value: BrowserCardValue }) {
  if (value.status === 'read') return <span className="whitespace-pre-wrap break-words">{value.text}</span>
  return (
    <span data-value="unreadable" className="inline-flex items-center gap-1 text-warning-text">
      <WarningCircle size={13} weight="fill" aria-hidden className="text-warning-icon" />{W.unreadable}
    </span>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 py-1">
      <dt className="w-36 shrink-0 text-small text-text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 text-body text-text">{children}</dd>
    </div>
  )
}

/**
 * A 「ブラウザ操作」 inspection's card (agent-browser.md "The inspection in the chat"): what main read from the site, the
 * checks' ✓ / ✗ / 「読み取れませんでした」 and the site's notes. Only the member sees these values (the AI gets the marks
 * only); main keeps them in memory, so after a restart the card says the result is gone. Nothing here can act on the site.
 */
export const BrowserInspectionCard = memo(function BrowserInspectionCard({ companyId, planId, reads, say, wait }: {
  companyId: string; planId: string; reads?: BrowserInspectionReads
  /** The conversation's send of the member's own message (a stopped card's answer buttons); absent: no such button. */
  say?: (text: string) => void
  /** What the conversation knows while a write card waits for the member. */
  wait?: CardWaitAround
}) {
  // A write card (`wp_…`, generalization PR 5c) shares the chat's reference; it draws what was read with this body.
  // A write run's card (`bf_…`, step ⑤b) is a write card too.
  if (planId.startsWith('wp_') || planId.startsWith('bf_')) {
    return <BrowserWriteCard companyId={companyId} cardId={planId} say={say} wait={wait} readCard={v => <InspectionDetails view={v} inWriteCard />} />
  }
  if (BROWSER_LIST_REF_RE.test(planId)) return <BrowserListWork companyId={companyId} cardId={planId} />
  return <InspectionCardOf companyId={companyId} planId={planId} reads={reads} say={say} wait={wait} />
})

function InspectionCardOf({ companyId, planId, reads, say, wait }: { companyId: string; planId: string; reads?: BrowserInspectionReads; say?: (text: string) => void; wait?: CardWaitAround }) {
  const { stopRef } = useCardWait(wait)
  const { view, message } = useBrowserInspection(companyId, planId, reads)
  if (!view) {
    return <InfoCard label="点検のカード" state="plain" title={message ?? W.loading} />
  }
  return <InspectionBody view={view} companyId={companyId} cardId={planId} say={say} askRef={stopRef} />
}

/**
 * A write's row: before → after, and — on the after-read card (step ⑤b) — what it is compared to and who checked it
 * (機械で確かめた / AI が確かめた / 確かめていない), with ✓ / ✗ when someone did. Both sides always shown (bug 1).
 */
function BeforeAfter({ row }: { row: Extract<BrowserCardRow, { before: BrowserCardValue }> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5" data-checked-by={row.by}>
      <span><Value value={row.before} /> → <Value value={row.after} /></span>
      {row.compared && <span className="text-small text-text-muted">（比べ元：<Value value={row.compared} />）</span>}
      {row.mark && <span className={`font-strong ${MARK[row.mark].className}`}>{BROWSER_CARD_MARK_WORDS[row.mark]}</span>}
      {row.by && <span className="text-small text-text-muted">{BROWSER_CARD_CHECKED_BY_WORDS[row.by]}</span>}
    </span>
  )
}

/** What was read: the checks with their marks, then the values as the site showed them and who checked each. No frame of its own. */
function InspectionDetails({ view, inWriteCard = false }: { view: BrowserInspectionView; inWriteCard?: boolean }) {
  const { card } = view
  const checkedBy = card.sections.some(s => s.rows.some(r => 'before' in r && r.by !== undefined))
  return (
    <div {...(inWriteCard ? { role: 'group', 'aria-label': card.title, 'data-inspection-state': card.state } : {})} className="mt-3">
      {card.checks.length > 0 && <>
        <p className="text-small text-text-muted">{W.checks}</p>
        <ul className="mt-1 space-y-1">
          {card.checks.map((c, i) => {
            const m = MARK[c.mark]
            const Icon = m.icon
            return (
              <li key={i} data-mark={c.mark} className="flex items-start gap-1.5 text-body text-text">
                <Icon size={15} weight="fill" aria-hidden className={`mt-0.5 shrink-0 ${m.className}`} />
                <span className="min-w-0 flex-1">
                  <span>{c.label}</span>
                  <span className={`ml-1.5 font-strong ${m.className}`}>{BROWSER_CARD_MARK_WORDS[c.mark]}</span>
                  {c.mark === 'ng' && c.fields.length > 0 && <span className="ml-1 text-small text-text-muted">（違う・同じままの項目：{c.fields.join('、')}）</span>}
                </span>
              </li>
            )
          })}
        </ul>
      </>}

      {/* A card with nothing read (a write task's stopped preview) shows no empty heading. */}
      {(card.sections.length > 0 || card.account) && <div className="mt-3">
        <p className="text-small text-text-muted">{W.siteValues}</p>
        <dl className="mt-1">
          {card.account && <Row label={card.account.label}><Value value={card.account.value} /></Row>}
        </dl>
        {card.sections.map((s, i) => (
          <div key={i} className="mt-2">
            <p className="text-small font-strong text-text">{s.heading}</p>
            <dl>
              {s.rows.map((r, j) => (
                <Row key={j} label={r.label}>
                  {'value' in r ? <Value value={r.value} /> : <BeforeAfter row={r} />}
                </Row>
              ))}
            </dl>
          </div>
        ))}
        {view.readAt && <dl className="mt-1"><Row label={W.readAt}>{time(view.readAt)}</Row></dl>}
        {/* Who checked each row is its own mark; what the three marks mean is said once, folded. */}
        {checkedBy && (
          <details data-checked-by-note className="mt-1 text-small text-text-muted">
            <summary className="cursor-pointer select-none">{W.checkedBy.open}</summary>
            <p className="mt-1">{W.checkedBy.note}</p>
          </details>
        )}
      </div>}
      {inWriteCard && card.notes.map((n, i) => <p key={i} className="mt-2 text-body text-text">{n}</p>)}
    </div>
  )
}

/** A file's numbers, large, and right under them how its rows were taken: never behind ［くわしく］, the number turns on it. */
const value = (v: { label: string; text: string }) => ({ label: v.label, value: v.text })
function Counted({ file }: { file: NonNullable<BrowserInspectionView['counted']> }) {
  const [first, second, ...rest] = file.values
  return (
    <div data-counted-file>
      {first && <KeyValues values={second ? [value(first), value(second)] : [value(first)]} />}
      {rest.length > 0 && <Facts values={rest.map(value)} />}
      <div className="mt-2 space-y-1 text-body text-text">
        {file.how.map((h, i) => <p key={i}>{h}</p>)}
        {file.others.map((h, i) => <p key={i} data-other-reading className="font-medium">{h}</p>)}
        <p className="text-small text-text-muted">{file.by}</p>
      </div>
    </div>
  )
}

/**
 * A card of what was read, in the app's one form. A write task's stopped preview puts what it asks first (`view.next`: the
 * operator's question with its two answers, or the window), then its fixed reason once.
 */
export function InspectionBody({ view, companyId, cardId, say, askRef }: { view: BrowserInspectionView; companyId: string; cardId: string; say?: (text: string) => void; askRef?: (el: HTMLElement | null) => void }) {
  const { card, next, counted } = view
  const asks = next && next.kind !== 'login'
  // Nothing read: the card is its reason alone, so the reason is its title.
  const empty = card.sections.length === 0 && card.checks.length === 0 && !card.account
  const said = empty ? splitHeadline(card.headline) : { title: card.title, rest: card.headline }
  const see = cardId.startsWith('bo_') && !next
  const unsure = view.reading?.asked === true && view.reading.answer === null
  // The reading is of the last page alone. The summary of all that was looked at is behind ［くわしく］ only when one of the
  // asker's answers is certain, or when the reading's own part shows it; so are the headings, with nothing left unread.
  // A note is about the headings' values, unless none was asked for (the summary is then the only section): it is no reason to say the summary twice.
  const behind = !!view.reading && (view.reading.answer !== null || !!view.reading.soFar) && card.state === 'all_ok' && (card.notes.length === 0 || card.sections.length === 1)
  return (
    <InfoCard label={card.title} data={{ 'data-inspection-state': card.state }} state={next ? 'ask' : empty ? 'plain' : unsure ? 'attention' : STATE[card.state]} title={asks ? BROWSER_STOP_WORDS.decide : counted ? W.counted : said.title} where={view.siteLabel}
      line={asks || counted || (unsure && behind) ? undefined : said.rest || undefined} alerts={card.notes}
      primary={see ? <OpenSiteWindow size="md" label={BROWSER_WORDS.see} open={() => openBrowserSite(companyId, view.siteLabel)} /> : undefined}
      more={view.trail || behind || unsure || card.asides || counted ? <>
        {counted?.proof.map((p, i) => <p key={i}>{p}</p>)}
        {view.reading && unsure && <SiteReadingRest reading={view.reading} />}
        {unsure && behind && <p>{card.headline}</p>}
        {(behind || counted) && <InspectionDetails view={view} />}
        {card.asides?.map((n, i) => <p key={i} className="mt-1">{n}</p>)}
        {view.trail && <OperatorTrail trail={view.trail} asked={next && next.kind !== 'login' ? next.question : null} />}
      </> : undefined}>
      {next && <StopAsk next={next} companyId={companyId} cardId={cardId} host={view.siteLabel} say={say} screen={view.screen} blockRef={askRef} />}
      {asks && <p role="status" className="mt-3 text-body text-text-muted">{card.headline}</p>}
      {view.fixDraft && <FixDraftAsk say={say} beside={!!next} />}
      {counted && <Counted file={counted} />}
      {view.reading && <SiteReadingPart reading={view.reading} />}
      {!empty && !behind && !counted && <InspectionDetails view={view} />}
    </InfoCard>
  )
}
