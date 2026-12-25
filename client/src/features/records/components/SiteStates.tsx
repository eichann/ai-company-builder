import { useState } from 'react'
import { Button } from '../../../shared/ui/primitives'
import { Dialog, DialogFooter, DialogTitle } from '../../../shared/ui/Dialog'
import { SEEN_WORDS as W, seenWords, turnWords, type SeenOutcome, type SiteStateRow } from '../../../../shared/seen-on-site'
import { siteLooks, type SiteLooks } from '../api'

type ToConfirm = Extract<SeenOutcome, { kind: 'to-confirm' }>
type Told = { kept: boolean; text: string; site?: string }

/** What the record's site shows of it, each row with ［状況を見る］: opening the site, finding the item and copying its state is what it saves. */
export function SiteStates(props: { companyId: string; recordId: string; rows: SiteStateRow[]; onKept: () => void; looks?: SiteLooks }) {
  return <section aria-label="サイトの状況" className="mt-4 flex flex-col gap-2">{props.rows.map(row => <SiteState key={row.field} row={row} {...props} />)}</section>
}

function SiteState({ companyId, recordId, row, onKept, looks = siteLooks() }: { companyId: string; recordId: string; row: SiteStateRow; onKept: () => void; looks?: SiteLooks }) {
  const [busy, setBusy] = useState(false)
  const [asked, setAsked] = useState<ToConfirm | null>(null)
  const [told, setTold] = useState<Told | null>(null)
  const run = async (call: () => Promise<SeenOutcome>) => {
    setBusy(true)
    setTold(null)
    try {
      const r = await call()
      if (r.kind === 'to-confirm') { setAsked(r); return }
      setTold({ ...seenWords(r), ...(r.kind === 'not-looked' && r.why === 'need-login' && r.site ? { site: r.site } : {}) })
      if (r.kind === 'kept') onKept()
    } catch {
      setTold(seenWords({ kind: 'not-looked', why: 'failed' }))
    } finally {
      setBusy(false)
    }
  }
  const login = async (site: string) => {
    const r = await looks.openBrowserSite(companyId, site)
    setTold(r.ok ? null : { kept: false, text: r.message })
  }
  return (
    <div className="rounded-control border border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-small font-medium">{row.label}</span>
        <span className="min-w-0 flex-1 text-small text-text-muted">{W.last(row)}</span>
        <Button size="sm" disabled={busy} title={W.hint} onClick={() => void run(() => looks.lookOnSite(companyId, recordId, row.field))}>{busy ? W.looking : W.look}</Button>
      </div>
      <p role="status" className="text-small">
        {told?.text}
        {told?.site && <Button size="sm" variant="ghost" onClick={() => void login(told.site!)}>{W.login}</Button>}
      </p>
      {asked && <ConfirmPlace label={row.label} seen={asked}
        onNo={() => { setAsked(null); setTold({ kept: false, text: W.keptNothing }) }}
        onYes={() => { setAsked(null); void run(() => looks.keepSeenOnSite(companyId, asked.id)) }} />}
    </div>
  )
}

/** The first time in a business: the page as it was, the places framed, and one press for the state and whose turn it is. */
function ConfirmPlace({ label, seen, onYes, onNo }: { label: string; seen: ToConfirm; onYes: () => void; onNo: () => void }) {
  const turn = turnWords(seen.turn)
  return (
    <Dialog onClose={onNo} labelledBy="site-place-title" size="lg" closeOnScrim={false}>
      <DialogTitle id="site-place-title">{W.confirmTitle}</DialogTitle>
      <p className="text-body">{W.confirmAsk(label, seen)}{turn && <span className="block">{turn}</span>}</p>
      <div className="my-3 flex max-h-96 flex-col gap-2 overflow-y-auto">
        {seen.pictures.map((src, i) => <img key={i} src={src} alt={W.picture(i, seen.pictures.length)} className="w-full rounded-control border border-border" />)}
      </div>
      {seen.how.headings.number !== null && <p className="text-small text-text-muted">{W.onlyOnce}</p>}
      <DialogFooter>
        <Button variant="ghost" onClick={onNo}>{W.no}</Button>
        <Button variant="primary" onClick={onYes}>{W.yes}</Button>
      </DialogFooter>
    </Dialog>
  )
}
