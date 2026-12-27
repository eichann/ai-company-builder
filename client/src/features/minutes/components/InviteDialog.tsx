// ［招待する］ on a meeting (records.md "Members-only records"): the member chooses people — and, when the
// server says they may (the record's 責任者, a 部署の管理役, an owner / admin), groups and departments — and is
// told first what they will see, that it cannot be taken back, and that the list stays strict. The server
// checks the member is on the meeting's list, who may add a group or a department, and adds only members.
import { useId, useState } from 'react'
import { UserPlus } from '@phosphor-icons/react'
import { Dialog, DialogCloseButton, DialogFooter, DialogTitle } from '../../../shared/ui/Dialog'
import { INVITE_SETS_NOTE, type InviteSet } from '../../../../shared/minutes-app'
import { inviteToMeeting } from '../api'
import { useInviteChoices } from '../hooks/useInviteChoices'
import { invitedText, inviteSetLabel, offeredSets } from '../model'
import { Button } from '../../../shared/ui/primitives'

export const INVITE_NOTE = '招待した人は会議の記録と要約・決めたこと・やることを見られます。Google の議事録そのものは、Google で共有されていないと読めません。一度招待すると、取り消すことはできません。'

interface Props {
  /** Another record of the same kind of list than a meeting: what the window is called, and what who is invited will see. */
  of?: { title: string; note: string }
  companyId: string
  meetingId: string
  version: number
  members: ReadonlyArray<{ id: string; name: string }>
  /** Closed: what to tell the member (null = nothing was done). */
  onDone: (said: string | null) => void
}

const setKey = (s: InviteSet) => `${s.type}:${s.id}`

export function InviteDialog({ of = { title: '会議に人を招待する', note: INVITE_NOTE }, companyId, meetingId, version, members, onDone }: Props) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [chosenSets, setChosenSets] = useState<ReadonlySet<string>>(new Set())
  const choices = useInviteChoices(companyId, meetingId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const titleId = useId()
  const offered = offeredSets(choices)
  const toggle = (set: (f: (s: ReadonlySet<string>) => ReadonlySet<string>) => void, key: string, on: boolean) =>
    set(s => { const next = new Set(s); if (on) next.add(key); else next.delete(key); return next })
  const invite = async () => {
    setBusy(true)
    setError(null)
    const sets = offered.filter(s => chosenSets.has(setKey(s))).map(s => ({ type: s.type, id: s.id }))
    const r = await inviteToMeeting(companyId, meetingId, [...chosen], version, sets)
    setBusy(false)
    if (!r.success) { setError(r.error); return }
    onDone(invitedText(r.added, r.addedSets, members, choices))
  }
  const listedText = (choices?.listed ?? []).filter(l => l.name !== '').map(l => inviteSetLabel(l, l.name)).join('、')
  return (
    <Dialog onClose={() => onDone(null)} labelledBy={titleId} dismissible={!busy}>
        <div className="mb-2 flex items-center">
          <DialogTitle id={titleId} className="flex-1">{of.title}</DialogTitle>
          <DialogCloseButton onClick={() => onDone(null)} />
        </div>
        <p className="mb-3 text-small leading-relaxed text-text-muted">{of.note}</p>
        {listedText !== '' && <p className="mb-2 text-small text-gray-600 dark:text-zinc-300">いま見られる人には、{listedText}も入っています。</p>}
        <ul className="max-h-[240px] space-y-1 overflow-auto">
          {members.map(p => (
            <li key={p.id}>
              <label className="flex items-center gap-2 rounded-md px-2 py-1.5 text-body hover:bg-gray-50 dark:hover:bg-zinc-700/50">
                <input type="checkbox" checked={chosen.has(p.id)} disabled={busy} onChange={e => toggle(setChosen, p.id, e.target.checked)} />
                {p.name}さん
              </label>
            </li>
          ))}
        </ul>
        {offered.length > 0 && (
          <div className="mt-3 border-t border-gray-100 pt-3 dark:border-zinc-700">
            <h3 className="mb-1 text-body font-semibold">まとまりや部署で招待する</h3>
            <p className="mb-2 text-small leading-relaxed text-gray-600 dark:text-zinc-300">{INVITE_SETS_NOTE}</p>
            <ul className="max-h-[180px] space-y-1 overflow-auto">
              {offered.map(s => (
                <li key={setKey(s)}>
                  <label className="flex items-center gap-2 rounded-md px-2 py-1.5 text-body hover:bg-gray-50 dark:hover:bg-zinc-700/50">
                    <input type="checkbox" checked={chosenSets.has(setKey(s))} disabled={busy} onChange={e => toggle(setChosenSets, setKey(s), e.target.checked)} />
                    {s.label}
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && <p role="alert" className="mt-2 text-small text-red-600 dark:text-red-400">{error}</p>}
        <DialogFooter>
          <Button onClick={() => onDone(null)}>やめる</Button>
          <Button variant="primary" disabled={busy || chosen.size + chosenSets.size === 0} onClick={() => void invite()}><UserPlus size={13} />招待する</Button>
        </DialogFooter>
    </Dialog>
  )
}
