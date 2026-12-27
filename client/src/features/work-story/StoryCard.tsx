/**
 * A 「仕事の説明」 on its record's page: the one of its contents that matters to this person now, and the one next press —
 * hand it over, propose, or agree. What stands on the page is what goes, so there is no window to check it again; nothing is
 * said to have gone before the server said so.
 */
import { useId, useRef, useState, type ReactNode } from 'react'
import { lazyPart } from '../../shared/ui/lazyPart'
import { Button } from '../../shared/ui/primitives'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { STATE_BOX } from '../../shared/ui/stateStyles'
import { useIpcEvent } from '../../shared/hooks/useIpcEvent'
import { useSettledPress } from '../../shared/hooks/useSettledPress'
import { useWhenVisible } from '../../shared/hooks/useWhenVisible'
import { monthDay, type InviteSet } from '../../../shared/minutes-app'
import { lastReceiver, openDraft, proposalWaiting, STORY_WORDS as W, type StoryCardNow, type StoryPress } from '../../../shared/work-story-card'
import type { StoryVersionLine } from '../../../../shared/types/work-stories'
import { useAppStore } from '../../stores/appStore'
import { onStoriesChanged, receiverSets, storyCard } from './api'

const WorkStoryView = lazyPart(() => import('./WorkStoryView').then(m => m.WorkStoryView))

type Sets = NonNullable<Awaited<ReturnType<typeof receiverSets>>>
interface Props {
  companyId: string
  storyId: string
  members: ReadonlyArray<{ id: string; name: string }>
  /** ［見る人を足す］, drawn by the screen; `done` closes it. */
  renderInvite: (recordVersion: number, done: (said: string | null) => void) => ReactNode
  /** The story went with the draft: its page ends. */
  onGone: () => void
}

const TextButton = ({ onClick, children, danger = false }: { onClick: () => void; children: ReactNode; danger?: boolean }) => (
  <button type="button" onClick={onClick} className={`shrink-0 rounded-small text-small hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${danger ? 'text-danger-text' : 'text-link'}`}>{children}</button>
)

/** The one press: keyed by what it sends, so that other content is a new button. */
function Main({ disabled, onPress, onEarly, children }: { disabled: boolean; onPress: () => void; onEarly: () => void; children: ReactNode }) {
  return <Button {...useSettledPress({ onPress, onEarly })} variant="primary" disabled={disabled}>{children}</Button>
}

const SELECT = `max-w-full rounded-control border ${STATE_BOX.plain} bg-surface px-2 py-1 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring`

export function StoryCard({ companyId, storyId, members, renderInvite, onGone }: Props) {
  const isDark = useAppStore(s => s.theme) === 'dark'
  const [now, setNow] = useState<StoryCardNow | null | undefined>(undefined)
  const [said, setSaid] = useState<{ text: string; good?: true } | null>(null)
  const [busy, setBusy] = useState(false)
  /** A version chosen to be read; else what matters now. */
  const [asked, setAsked] = useState<number | undefined>(undefined)
  const [receiver, setReceiver] = useState('')
  const [looker, setLooker] = useState('')
  const [sets, setSets] = useState<Sets | null>(null)
  const [open, setOpen] = useState<'versions' | 'invite' | 'pass' | null>(null)
  /** The draft that is asked about: the very one, whatever is saved over it meanwhile. */
  const [discarding, setDiscarding] = useState<number | null>(null)
  const running = useRef<Promise<void> | null>(null)
  const pressing = useRef(false)
  /** The last read asked for while another was on its way. */
  const readAfter = useRef<StoryPress | null>(null)
  /** One id for one press of one content to one person: pressed again when no answer came, it is the same press. */
  const request = useRef<{ of: string; id: string }>({ of: '', id: '' })
  const to = useId()
  const looks = useId()

  const run = async (press: StoryPress, done?: string, untold = done) => {
    if (press.kind === 'read' && running.current) { readAfter.current = press; return }
    if (press.kind !== 'read') {
      if (pressing.current) return
      pressing.current = true
      setBusy(true)
      // It names what stood on the page: read anew meanwhile, the server refuses it.
      while (running.current) await running.current
    }
    let over = () => {}
    running.current = new Promise(resolve => { over = resolve })
    try {
      const r = await storyCard(companyId, storyId, press)
      if (r.now !== undefined || r.ok) setNow(r.now)
      if (!r.ok) setSaid({ text: r.said })
      else if (done) { setSaid({ text: r.untold ? untold ?? done : done, good: true }); setAsked(undefined); if (readAfter.current) readAfter.current = { kind: 'read' }; setReceiver(''); setLooker(''); setOpen(null); if (r.removed) onGone() }
    } catch {
      setSaid({ text: W.failed })
    } finally {
      running.current = null
      over()
      if (press.kind !== 'read') { pressing.current = false; setBusy(false) }
      const next = readAfter.current
      readAfter.current = null
      // Behind a press that waited for this one.
      if (next) void Promise.resolve().then(() => run(next))
    }
  }
  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (now !== undefined) return
    void run({ kind: 'read' })
    void receiverSets(companyId, storyId).then(setSets)
  })
  useIpcEvent(onStoriesChanged, change => { if (change.companyId === companyId && now !== null) void run({ kind: 'read', version: asked }) })
  const look = (version?: number) => { setAsked(version); setSaid(null); void run({ kind: 'read', version }) }

  const alert = said && <p role={said.good ? 'status' : 'alert'} className={`rounded-control border px-3 py-2 text-body ${STATE_BOX[said.good ? 'ok' : 'warn']}`}>{said.text}</p>
  const wrap = (children: ReactNode) => <div ref={visibleRef} data-story-card className="space-y-3">{children}</div>
  if (now === undefined) return wrap(said ? <>{alert}<Button onClick={() => { setSaid(null); void run({ kind: 'read' }) }}>{W.again}</Button></> : <p className="text-body text-text-muted">{W.loading}</p>)
  if (now === null) return wrap(<p className="text-body text-text-muted">{W.gone}</p>)

  const { view, me, choice, story, against } = now
  const nameOf = (id: string) => { const m = members.find(p => p.id === id); return m ? `${m.name}さん` : '会社にいない人' }
  const lineOf = (v: StoryVersionLine) => [`${v.version}版`, v.kind === 'proposal' ? W.proposal : W.now, nameOf(v.madeBy), monthDay(v.madeAt)].join('・')
  const shown = choice?.version ? view.versions.find(v => v.version === choice.version) : undefined
  const draft = view.draft
  const waiting = proposalWaiting(view, me)
  const others = members.filter(m => m.id !== me)
  const offered: Array<InviteSet & { name: string }> = sets?.maySets ? [...sets.groups.map(g => ({ type: 'group' as const, ...g })), ...sets.departments.map(d => ({ type: 'department' as const, ...d }))] : []
  const before = lastReceiver(view, me)
  const passing = choice?.press === 'pass' && open === 'pass' && shown
  // Passed on as it is, it goes to one more person: whom it was given to last has it already.
  const chosen = receiver || (!passing && before && others.some(m => m.id === before) ? before : '')
  const group = offered.find(s => `${s.type}:${s.id}` === chosen)
  const assignee = group ? looker : chosen
  const idFor = (of: string) => {
    if (request.current.of !== of) request.current = { of, id: crypto.randomUUID() }
    return request.current.id
  }
  const early = () => setSaid({ text: W.tooEarly })

  let press: ReactNode = null
  const speakerHere = view.speaker === me || members.some(m => m.id === view.speaker)
  if (passing || (choice?.press === 'handOver' && draft)) {
    const from = passing ? { of: { version: passing.version }, hash: passing.hash } : { of: { rev: draft!.rev }, hash: draft!.hash }
    const who = group ? group.name : assignee ? nameOf(assignee) : ''
    const what = `handOver:${JSON.stringify(from)}:${chosen}:${assignee}`
    press = <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="flex items-center gap-2"><label htmlFor={to} className="text-body text-text-muted">{W.to}</label>
          <select id={to} value={chosen} disabled={busy} onChange={e => { setReceiver(e.target.value); setLooker('') }} className={SELECT}>
            <option value="">{W.choose}</option>
            <optgroup label={W.people}>{others.map(m => <option key={m.id} value={m.id}>{m.name}さん</option>)}</optgroup>
            {offered.length > 0 && <optgroup label={W.sets}>{offered.map(s => <option key={`${s.type}:${s.id}`} value={`${s.type}:${s.id}`}>{s.name}</option>)}</optgroup>}
          </select></span>
        {group && <span className="flex items-center gap-2"><label htmlFor={looks} className="text-body text-text-muted">{W.looks}</label>
          <select id={looks} value={looker} disabled={busy} onChange={e => setLooker(e.target.value)} className={SELECT}>
            <option value="">{W.choose}</option>
            {others.map(m => <option key={m.id} value={m.id}>{m.name}さん</option>)}
          </select></span>}
        {who && assignee ? <Main key={what} disabled={busy} onEarly={early} onPress={() => void run({
          kind: 'handOver', requestId: idFor(what), recordVersion: view.recordVersion, ...from, assignee,
          ...(group ? { to: { type: group.type, id: group.id } } : {}),
        }, W.handed(who))}>{W.handOver(who)}</Main> : <Button variant="primary" disabled>{W.hand}</Button>}
      </div>
      <p className="text-small text-text-muted">{who ? W.goesTo(who, !!group) : W.goes}{view.versions.length > 0 && W.earlier}</p>
    </>
  } else if (choice?.press === 'propose' && !speakerHere) {
    press = <p className="text-body">{W.speakerGone}</p>
  } else if (choice?.press === 'propose' && draft) {
    const what = `propose:${draft.hash}:${draft.rev}`
    press = <>
      <Main key={what} disabled={busy} onEarly={early} onPress={() => void run({ kind: 'propose', requestId: idFor(what), recordVersion: view.recordVersion, rev: draft.rev, hash: draft.hash }, W.proposed(nameOf(view.speaker)))}>{W.propose(nameOf(view.speaker))}</Main>
      <p className="text-small text-text-muted">{W.goes}</p>
    </>
  } else if (choice?.press === 'agree' && shown) {
    const what = `agree:${shown.version}`
    press = <>
      <Main key={what} disabled={busy} onEarly={early} onPress={() => void run({ kind: 'agree', version: shown.version, requestId: idFor(what), recordVersion: view.recordVersion, hash: shown.hash }, W.agreed(nameOf(shown.madeBy)), W.agreedUntold(nameOf(shown.madeBy)))}>{W.agree}</Main>
      <p className="text-small text-text-muted">{W.agreeing}</p>
    </>
  }

  // 「今の仕事」 is said of the newest only: a proposal read later stands beside what was then.
  const isNow = choice?.against === view.versions.filter(v => v.kind === 'now').at(-1)?.version
  const names = { before: isNow ? W.nowSide : W.thenSide, now: shown || choice?.press === 'propose' ? W.proposalSide : W.draftSide }

  const readable = view.versions.filter(v => !v.erased)
  return wrap(<>
    {alert}
    {waiting && waiting.version !== shown?.version && <p className="flex flex-wrap items-center gap-2 text-body">{W.came(nameOf(waiting.madeBy))}<TextButton onClick={() => look(waiting.version)}>{W.see}</TextButton></p>}
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <p data-story-shown className="mr-auto text-body text-text-muted">{shown ? lineOf(shown) : choice ? W.mine : W.empty}</p>
      {asked !== undefined && <TextButton onClick={() => look()}>{W.newest}</TextButton>}
      {readable.length > (shown ? 1 : 0) && <TextButton onClick={() => setOpen(open === 'versions' ? null : 'versions')}>{W.versions}</TextButton>}
      {choice?.press === 'pass' && <TextButton onClick={() => setOpen(open === 'pass' ? null : 'pass')}>{W.pass}</TextButton>}
      {view.writable && <TextButton onClick={() => setOpen('invite')}>{W.invite}</TextButton>}
      {view.writable && openDraft(view) && !shown && <TextButton danger onClick={() => setDiscarding(draft!.rev)}>{W.discard}</TextButton>}
    </div>
    {open === 'versions' && <ul className="space-y-1 rounded-control bg-surface-sunken px-3 py-2">{[...readable].reverse().map(v => (
      <li key={v.version}><button type="button" aria-current={v.version === shown?.version || undefined} onClick={() => look(v.version)} className="rounded-small text-body text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">{lineOf(v)}</button></li>
    ))}</ul>}
    {press && <div className={`space-y-2 rounded-control border bg-surface-raised p-3 ${STATE_BOX.plain}`}>{press}</div>}
    {story && <div className="h-screen max-h-screen"><WorkStoryView key={`${choice?.version ?? 'draft'}`} story={story} base={against ?? undefined} names={names} heading={false} isDark={isDark} /></div>}
    {open === 'invite' && renderInvite(view.recordVersion, text => { setOpen(null); if (text) { setSaid({ text, good: true }); void run({ kind: 'read', version: asked }) } })}
    <ConfirmDialog isOpen={discarding !== null} danger title={W.discardAsk} message={W.discardLine} confirmText={W.discard} onCancel={() => setDiscarding(null)}
      onConfirm={() => { setDiscarding(null); if (discarding !== null) void run({ kind: 'discard', rev: discarding }, W.discarded) }} />
  </>)
}
