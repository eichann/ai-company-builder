// Settings → 「定期の仕事」 → 「外から届いた仕事」 (server outside-works.md "The responsible member's PC"): the works an outside
// event started for the member, with the server's words for each state. One that stopped or waits for a person offers
// 「片付け」 after the member looked at the outside side. Loaded only when the section opens (lazy: the startup bundle).
// Also under the new 受け箱's 決めること (`inMotionOnly`, usability memo 67): only the works still moving or waiting for
// a person (model.ts `outsideWorksInMotion`), so a member sees what the AI is on without opening Settings.
import { useCallback, useState } from 'react'
import type { MyOutsideWork } from '../../../../shared/jobs'
import { Button, Callout, SubHeading } from '../../../shared/ui/primitives'
import { closeOutsideWork, getMyOutsideWorks } from '../api'
import { outsideWorksInMotion } from '../model'

export default function OutsideWorks({ companyId, inMotionOnly = false }: { companyId: string; inMotionOnly?: boolean }) {
  const [works, setWorks] = useState<MyOutsideWork[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await getMyOutsideWorks(companyId).catch(() => null)
    // Under 決めること a failed read shows nothing (offline is said elsewhere); Settings says it.
    if (inMotionOnly && (!r || !r.success)) { setWorks([]); return }
    if (!r) { setError('読み込めませんでした。'); return }
    if (!r.success) { setError(r.error); return }
    setError(null)
    setWorks(inMotionOnly ? outsideWorksInMotion(r.works, Date.now()) : r.works)
  }, [companyId, inMotionOnly])
  // Read when drawn (a callback ref, not an effect): again on a new company (the section is keyed by it).
  const loadRef = useCallback((node: HTMLDivElement | null) => { if (node) void load() }, [load])

  const close = async (id: string) => {
    setBusy(id)
    const r = await closeOutsideWork(companyId, id).catch(() => null)
    setBusy(null)
    // A refusal stays on screen (the list is read again only after it worked).
    if (!r || !r.success) { setError(r && !r.success ? r.error : '片付けられませんでした。'); return }
    await load()
  }

  // Nothing to show (none, or an older server): the heading is left out too.
  if (!works || works.length === 0) return <div ref={loadRef}>{error && <Callout tone="danger" role="alert">{error}</Callout>}</div>
  return (
    <section className={inMotionOnly ? 'space-y-2 border-t border-border px-3 py-3' : 'space-y-2'} aria-label="外から届いた仕事">
      <SubHeading>外から届いた仕事</SubHeading>
      <p className="text-body text-text-muted">{inMotionOnly
        ? '届いた知らせから始まった仕事のうち、進めているものと人の確認が要るものです（送るのは人です）。'
        : '届いた知らせから始まった仕事です。このアプリが開いていて「自動で進める」が入っていると、AI が問い合わせを読んで返事の下書きを残します（送るのは人です）。'}</p>
      {error && <Callout tone="danger" role="alert">{error}</Callout>}
      <ul className="space-y-1.5">
        {works.map(w => (
          <li key={w.id} className="flex items-center justify-between gap-3 rounded-control border border-border px-3 py-2">
            <div className="min-w-0">
              <div className="truncate text-body">{w.label}（{w.subject}）</div>
              <div className="text-caption text-text-muted">{w.status}</div>
            </div>
            {w.closable && (
              <Button variant="secondary" size="sm" disabled={busy === w.id} onClick={() => void close(w.id)}>片付ける</Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
