// Settings → 「ブラウザ操作」: the sites the company allowed, each opened in a window of its own where
// the member logs in themselves. Shown only while the member's policy is on with at least one site.
import { useCallback, useRef, useState } from 'react'
import { Button, Card, SectionHeader } from '../../../shared/ui/primitives'
import { BROWSER_WORDS, type BrowserSiteView } from '../../../../shared/browser-operation'
import { BROWSER_PC_WORDS, type BrowserPcView, type BrowserSiteReadinessView } from '../../../../shared/browser-device'
import { askAdminsForBrowserSite, clearBrowserLogin, getBrowserSiteReadiness, openBrowserSite } from '../api'
import { BrowserPcSection } from './BrowserPcSection'
import { BrowserRecordingSection } from './BrowserRecordingSection'

export function BrowserSection({ companyId, sites }: { companyId: string; sites: BrowserSiteView[] }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ host: string; text: string } | null>(null)
  /** This PC's state as 「この PC」 last read it: a site's next thing is read again when it changes (registered, withdrawn). */
  const [pcState, setPcState] = useState<BrowserPcView['state'] | null>(null)

  const act = async (host: string, action: 'open' | 'clear') => {
    setBusy(true)
    setMessage(null)
    try {
      const r = action === 'open' ? await openBrowserSite(companyId, host) : await clearBrowserLogin(companyId, host)
      if (!r.ok) setMessage({ host, text: r.message })
      else if (action === 'clear') setMessage({ host, text: BROWSER_WORDS.cleared })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5 px-8 pb-8 pt-7">
      <SectionHeader title={BROWSER_WORDS.section} description={BROWSER_WORDS.intro} />
      {sites.length === 0 && <p className="text-body text-zinc-500 dark:text-zinc-400">{BROWSER_WORDS.none}</p>}
      <Card className="divide-y divide-zinc-100 p-0 dark:divide-white/[0.06]">
        {sites.map(site => (
          <div key={site.host} className="space-y-2 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-mono text-body text-zinc-900 dark:text-zinc-100">{site.host}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(site.host, 'open')}>{BROWSER_WORDS.open}</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(site.host, 'clear')}>{BROWSER_WORDS.clearLogin}</Button>
              </div>
            </div>
            <p className="text-small text-zinc-500 dark:text-zinc-400">
              {site.kept ? BROWSER_WORDS.loginKept : site.notKeptBySandbox ? BROWSER_WORDS.loginNotKeptBySandbox : BROWSER_WORDS.loginNotKept}
            </p>
            <SiteReadiness companyId={companyId} host={site.host} pcState={pcState} />
            {message?.host === site.host && <p role="status" className="text-small text-zinc-600 dark:text-zinc-300">{message.text}</p>}
          </div>
        ))}
      </Card>
      {sites.length > 0 && <BrowserRecordingSection companyId={companyId} sites={sites} />}
      <BrowserPcSection companyId={companyId} onState={setPcState} />
    </div>
  )
}

/**
 * Under a site: the one thing still missing before the AI may write there from this PC (UX check 12-23), in plain words,
 * and — when it is the admins' part — ［管理者に頼む］, one press that leaves the request in their inbox instead of the
 * member passing it on by word of mouth. Nothing when ready, or when the server did not answer.
 */
function SiteReadiness({ companyId, host, pcState }: { companyId: string; host: string; pcState: BrowserPcView['state'] | null }) {
  const [view, setView] = useState<BrowserSiteReadinessView>({ kind: 'quiet' })
  const [asked, setAsked] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Read when the slot mounts and again whenever this PC's state changes (a callback ref whose identity follows
  // `pcState`, not an effect: the renderer's effect count is capped). Only the newest read may land; the element
  // changing as the line appears or goes is no reason to read again.
  const reads = useRef(0)
  const readFor = useRef<string | null>(null)
  const loadRef = useCallback((el: HTMLElement | null) => {
    const key = `${companyId}\n${host}\n${pcState ?? ''}`
    if (!el || readFor.current === key) return
    readFor.current = key
    const n = ++reads.current
    void getBrowserSiteReadiness(companyId, host).then(v => { if (n === reads.current && v) setView(v) }).catch(() => {})
  }, [companyId, host, pcState])
  if (view.kind !== 'next') return <span ref={loadRef} hidden />
  const ask = () => {
    setBusy(true)
    setFailed(null)
    void askAdminsForBrowserSite(companyId, host)
      // Asked: the button goes (asking twice says nothing new). Not asked: the words say why, the button stays to try again.
      .then(r => (r.ok ? setAsked(r.message) : setFailed(r.message)))
      .catch(() => setFailed(BROWSER_PC_WORDS.askFailed))
      .finally(() => setBusy(false))
  }
  return (
    <div ref={loadRef} data-site-readiness className="space-y-1">
      <p className="text-small text-text-muted">{view.words}</p>
      {view.ask && asked === null && <Button size="sm" disabled={busy} onClick={ask}>{BROWSER_PC_WORDS.ask}</Button>}
      {(asked ?? failed) !== null && <p role="status" className="text-small text-text-muted">{asked ?? failed}</p>}
    </div>
  )
}
