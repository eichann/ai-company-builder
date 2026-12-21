// 「会議で分かったこと」 under a read meeting's summary, folded: what the AI's reading kept, each with the minutes'
// words it rests on one press away. It draws only what the server answered this member (services/minutes.ts
// `createMeetingFindings`): no list, no speaker, no ［隠す］ or no word of what is hidden, it says nothing of it.
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { Lightbulb } from '@phosphor-icons/react'
import type { MeetingFindingsPressKind, MeetingFindingsView } from '../../../../shared/minutes-app'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'
import { Fold, SMALL_BUTTON } from '../../../shared/ui/RecordPage'
import { getMeetingFindings, pressMeetingFindings } from '../api'

const TITLE = '会議で分かったこと'
const PUT_ALL_BACK = '自分が隠したものを全部元に戻す'
const LINK = 'text-link hover:underline disabled:opacity-50'

export function MeetingFindings({ companyId, meetingId, members }: { companyId: string; meetingId: string; members: ReadonlyArray<{ id: string; name: string }> }) {
  const [view, setView] = useState<MeetingFindingsView | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  // Hidden just now, said where it stood: one (its place in the list), or all of them.
  const [justHid, setJustHid] = useState<{ id: string; at: number } | 'all' | null>(null)
  const latest = useRef(0)

  const read = useCallback(async () => {
    const call = ++latest.current
    const r = await getMeetingFindings(companyId, meetingId).catch(() => ({ success: false as const, error: '会議で分かったことを読み込めませんでした。' }))
    if (call !== latest.current) return
    setFailed(r.success ? null : r.error)
    if (r.success) setView(r.findings)
  }, [companyId, meetingId])
  useEffect(() => {
    void read()
    return () => { latest.current++ }
  }, [read])

  const press = async (kind: MeetingFindingsPressKind, finding: string, hid: typeof justHid = null) => {
    if (!view?.version || busy) return
    setBusy(true)
    setNote(null)
    const call = ++latest.current
    const r = await pressMeetingFindings(companyId, meetingId, kind, view.version, finding).catch(() => ({ success: false as const, error: 'できませんでした。' }))
    if (call !== latest.current) return
    setBusy(false)
    if (r.success) {
      setView(r.findings)
      setJustHid(hid)
      return
    }
    setJustHid(null)
    if ('changed' in r && r.changed) {
      setNote('内容が変わったので、新しくしました。')
      await read()
    } else setNote(r.error)
  }

  if (failed) {
    return (
      <p role="alert" className="text-small text-text-muted">{failed}
        <button type="button" onClick={() => void read()} className={`ml-1 ${LINK}`}>もう一度</button>
      </p>
    )
  }
  if (!view || (view.items.length === 0 && !view.hidden?.length)) return null

  const mine = view.hidden?.filter(h => h.mine) ?? []
  const others = new Map<string, number>()
  for (const h of view.hidden ?? []) if (!h.mine) others.set(h.by, (others.get(h.by) ?? 0) + 1)
  const mayPress = view.version !== null
  const nameOf = (id: string) => { const m = members.find(x => x.id === id); return m ? `${m.name}さん` : 'ほかの人' }
  const hidOne = (id: string) => (
    <li role="status" className="text-small text-text-muted">この会議の人みんなから隠しました。
      <button type="button" disabled={busy} onClick={() => void press('put-back', id)} className={LINK}>元に戻す</button>
    </li>
  )
  return (
    <Fold title={TITLE} icon={<Lightbulb size={13} className="text-text-muted" />} count={view.items.length}>
      <div className="space-y-3 text-body">
        {justHid === 'all' && (
          <p role="status" className="text-small text-text-muted">この会議の人みんなから、全部隠しました。
            <button type="button" disabled={busy} onClick={() => void press('put-back', 'all')} className={LINK}>{PUT_ALL_BACK}</button>
          </p>
        )}
        {(view.items.length > 0 || (justHid && justHid !== 'all')) && (
          <ul className="space-y-1.5">
            {view.items.map((f, i) => (
              <Fragment key={f.id}>
                {justHid && justHid !== 'all' && justHid.at === i && hidOne(justHid.id)}
                <li data-finding={f.id}>
                  <div className="flex items-start gap-2">
                    <button type="button" aria-expanded={opened === f.id} onClick={() => setOpened(o => (o === f.id ? null : f.id))}
                      className="min-w-0 flex-1 text-left hover:text-link">{f.text}</button>
                    {mayPress && <button type="button" disabled={busy} aria-label={`「${f.text}」を隠す`} onClick={() => void press('hide', f.id, { id: f.id, at: i })} className={SMALL_BUTTON}>隠す</button>}
                  </div>
                  {opened === f.id && (
                    <div className="mt-1 border-l border-border pl-3 text-small text-text-muted">
                      <p>{f.quote !== null ? `「${f.quote}」` : '根拠の言葉は、もう残っていません。'}</p>
                      {f.saidBy !== null && <p>言った人：{f.saidBy}（AI の読み取り）</p>}
                    </div>
                  )}
                </li>
              </Fragment>
            ))}
            {justHid && justHid !== 'all' && justHid.at >= view.items.length && hidOne(justHid.id)}
          </ul>
        )}
        {note && <p role="status" className="text-small text-text-muted">{note}</p>}
        {mayPress && view.items.length > 1 && (
          <button type="button" disabled={busy} onClick={() => setAsking(true)} className={`text-small ${LINK}`}>全部隠す</button>
        )}
        {!!view.hidden?.length && (
          <section aria-label="隠したもの" className="space-y-1.5 border-t border-border pt-2 text-small text-text-muted">
            <h3>隠したもの {view.hidden.length}件</h3>
            <ul className="space-y-1">
              {mine.map(h => (
                <li key={h.id}>{h.text ?? '（内容は、もう残っていません）'}
                  <button type="button" disabled={busy} aria-label={h.text ? `「${h.text}」を元に戻す` : undefined} onClick={() => void press('put-back', h.id)} className={`ml-1 ${LINK}`}>元に戻す</button>
                </li>
              ))}
              {[...others].map(([by, n]) => <li key={by}>{nameOf(by)}が {n}件 隠しました</li>)}
            </ul>
            {mine.length > 1 && justHid !== 'all' && (
              <button type="button" disabled={busy} onClick={() => void press('put-back', 'all')} className={LINK}>{PUT_ALL_BACK}</button>
            )}
          </section>
        )}
      </div>
      <ConfirmDialog isOpen={asking} title="全部隠しますか？" message="この会議の人みんなに見えなくなります。あとから元に戻せます。" confirmText="全部隠す" cancelText="やめる"
        onConfirm={() => { setAsking(false); void press('hide', 'all', 'all') }} onCancel={() => setAsking(false)} />
    </Fold>
  )
}
