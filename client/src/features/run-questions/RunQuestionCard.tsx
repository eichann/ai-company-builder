import { useId, useRef, useState, type ReactNode } from 'react'
import { Button } from '../../shared/ui/primitives'
import { InfoCard, MoreSection } from '../../shared/ui/InfoCard'
import { STATE_BOX } from '../../shared/ui/stateStyles'
import { useIpcEvent } from '../../shared/hooks/useIpcEvent'
import { useSettledPress } from '../../shared/hooks/useSettledPress'
import { useWhenVisible } from '../../shared/hooks/useWhenVisible'
import { backWithPerson, othersToAsk, RUN_QUESTION_WORDS as W, type RunQuestionPress, type ShownQuestion } from '../../../shared/run-questions'
import { wentBack } from '../../../shared/ai-turn-steps/ask-person'
import { monthDay } from '../../../shared/minutes-app'
import { RUN_ANSWER_MAX } from '../../../../shared/core/run-questions'
import { onQuestionsChanged, runQuestion } from './api'

type Done = { title: string; line?: string }

/** One press that goes at once: the card comes up by itself above the work, so a click meant for what stood there sends nothing. */
function Press({ main = false, disabled, onPress, onEarly, children }: { main?: boolean; disabled: boolean; onPress: () => void; onEarly: () => void; children: ReactNode }) {
  return <Button {...useSettledPress({ onPress, onEarly })} variant={main ? 'primary' : 'ghost'} disabled={disabled}>{children}</Button>
}

const TextButton = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className="shrink-0 rounded-small text-small text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">{children}</button>
)

/** Whom to ask instead, chosen from a button that opens the members' names (a list as long as the company). Nothing is sent by choosing. */
function AskAnother({ variant, members, disabled, onChoose }: { variant: 'primary' | 'ghost'; members: ReadonlyArray<{ id: string; name: string }>; disabled: boolean; onChoose: (id: string) => void }) {
  return (
    <span className="relative inline-flex">
      <select aria-label={W.another} value="" disabled={disabled} onChange={e => onChoose(e.target.value)} className="peer absolute inset-0 w-full cursor-pointer opacity-0">
        <option value="">{W.another}</option>
        {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
      <Button aria-hidden tabIndex={-1} variant={variant} disabled={disabled}
        className={`peer-focus-visible:ring-focus peer-focus-visible:ring-focus-ring peer-focus-visible:ring-offset-focus peer-focus-visible:ring-offset-bg ${variant === 'primary' ? 'peer-enabled:peer-hover:bg-primary-hover' : 'peer-enabled:peer-hover:bg-surface-sunken peer-enabled:peer-hover:text-text'}`}>
        {W.another}
      </Button>
    </span>
  )
}

/** A longer question than this reads as a paragraph: larger than the rest still, not bold. */
const SHORT_QUESTION = 100

/** What is asked: the one thing on the card to read first. */
const Question = ({ children }: { children: string }) => (
  <p data-question className={`mt-2 whitespace-pre-wrap break-words text-text ${children.length > SHORT_QUESTION ? 'text-title font-normal' : 'text-heading'}`}>{children}</p>
)
/** Who asks whom, or what became of it: over the question, quieter. */
const Over = ({ children }: { children: ReactNode }) => <span className="text-body font-normal text-text-muted">{children}</span>

interface CardProps {
  companyId: string
  /** The company's members, for its person to ask another than whom the AI named. */
  members: ReadonlyArray<{ id: string; name: string }>
  onOpenRecord: (recordId: string) => void
}

/**
 * One question of 「人に聞いて続ける」, for the one it is asked of (from the 受け箱) or the person of the work that waits for
 * it (at the top of the work's page): what it is now, and the one next press. The server decides every press, on what is
 * on the card; what the member wrote stays until it was taken.
 */
export function RunQuestionCard({ companyId, questionId, members, onOpenRecord, className }: CardProps & { questionId: string; className?: string }) {
  const [shown, setShown] = useState<ShownQuestion | null | undefined>(undefined)
  const [done, setDone] = useState<Done | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [writing, setWriting] = useState(false)
  /** 「田中さんから聞いた」, once the member touched it; else as the card proposes it. */
  const [heard, setHeard] = useState<boolean | null>(null)
  /** Whom its person chose to ask instead. */
  const [another, setAnother] = useState<string | null>(null)
  const running = useRef(false)
  const readAfter = useRef(false)
  /** Pressed while the card was only being read again: goes right after it, never dropped. */
  const pressAfter = useRef<(() => void) | null>(null)

  const run = async (press: RunQuestionPress, after?: (used?: boolean) => Done) => {
    if (running.current) {
      if (press.kind === 'read') readAfter.current = true
      else if (!busy) { setBusy(true); pressAfter.current = () => { void run(press, after) } }
      return
    }
    running.current = true
    if (press.kind !== 'read') setBusy(true)
    try {
      const r = await runQuestion(companyId, questionId, press)
      if (r.now !== undefined) setShown(r.now)
      // A read says nothing of a refusal still being read, unless the question itself went; it does end 「つながりませんでした」.
      if (!r.ok) setSaid(r.said)
      else if (press.kind !== 'read' || !r.now) setSaid(null)
      else setSaid(was => (was === W.failed ? null : was))
      if (r.ok && press.kind !== 'read') setWriting(false)
      // Gone from the member with this press; one that is still theirs (now with a colleague) shows as it is.
      if (r.ok && after && !r.now) setDone(after(r.used))
    } catch {
      setSaid(W.failed)
    } finally {
      running.current = false
      const pressed = pressAfter.current
      pressAfter.current = null
      if (!pressed) setBusy(false)
      if (pressed) pressed()
      else if (readAfter.current) { readAfter.current = false; void run({ kind: 'read' }) }
    }
  }
  const visibleRef = useWhenVisible<HTMLDivElement>(() => { if (shown === undefined) void run({ kind: 'read' }) })
  useIpcEvent(onQuestionsChanged, change => { if (change.companyId === companyId && shown) void run({ kind: 'read' }) })

  const field = useId()
  const alert = said && <div role="alert" className={`mt-3 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{said}</div>
  const wrap = (children: ReactNode) => <div ref={visibleRef} data-run-question className={className}>{children}</div>
  const written = text.trim() !== '' ? [{ label: W.written, value: text, long: true }] : []

  if (shown === undefined) return wrap(<InfoCard label={W.label} state="plain" title={W.label} line={said ? undefined : W.loading} primary={said && <Button onClick={() => { void run({ kind: 'read' }) }}>{W.again}</Button>}>{alert}</InfoCard>)
  if (done) return wrap(<InfoCard label={W.label} state="done" title={done.title} line={done.line} />)
  if (!shown) return wrap(<InfoCard label={W.label} state="plain" title={W.gone} line={W.goneLine} values={written}>{alert}</InfoCard>)

  const early = () => setSaid(W.tooEarly)
  const writable = text.trim() !== ''
  const answered = (used?: boolean): Done => ({ title: W.answered, line: used === false ? W.unusedLine : W.answeredLine })
  const box = (below?: ReactNode) => (
    <div className="mt-3">
      <label htmlFor={field} className="block text-small text-text-muted">{W.field}</label>
      <textarea id={field} value={text} rows={3} maxLength={RUN_ANSWER_MAX} disabled={busy} onChange={e => setText(e.target.value)}
        className="mt-1 w-full rounded-control border border-border-control bg-bg p-2 text-body text-text focus:border-focus-border focus:outline-none" />
      {below}
    </div>
  )

  if (shown.side === 'asked') {
    const { q } = shown
    const { work } = q
    const from = W.someone(q.fromName)
    const back = (): Done => ({ title: W.handedBack(from) })
    return wrap(
      <InfoCard label={W.label} state="ask" title={<Over>{W.asked(from)}</Over>}
        primary={<Button variant="primary" disabled={busy || !writable} onClick={() => { void run({ kind: 'answer', text }, answered) }}>{busy ? W.busy : W.answer}</Button>}
        others={<>
          <Press disabled={busy} onEarly={early} onPress={() => { void run({ kind: 'handBack', why: 'unknown' }, back) }}>{W.dontKnow}</Press>
          <Press disabled={busy} onEarly={early} onPress={() => { void run({ kind: 'handBack', why: 'not_mine' }, back) }}>{W.notMyPart}</Press>
        </>}
        note={W.whoReads}>
        <Question>{q.question}</Question>
        {work && <p className="mt-2 flex min-w-0 items-baseline gap-2 text-small text-text-muted"><span className="min-w-0 break-words">{W.work}：{work.title}</span><TextButton onClick={() => onOpenRecord(work.id)}>{W.open}</TextButton></p>}
        {box()}
        {alert}
      </InfoCard>)
  }

  const { q } = shown
  const to = W.someone(q.toName)
  const named = q.to !== null
  const takeBack = (label: string = W.takeBack, main = false) => <Press key={label} main={main} disabled={busy} onEarly={early} onPress={() => { void run({ kind: 'takeBack' }, () => ({ title: label === W.stop ? W.stopped : W.tookBack })) }}>{busy && main ? W.busy : label}</Press>
  const { question } = q
  const stopReminding = q.reminders === 'on' && <Press disabled={busy} onEarly={early} onPress={() => { void run({ kind: 'stopReminders' }) }}>{W.stopReminding}</Press>
  if (question === null) return wrap(<InfoCard label={W.label} state="attention" title={W.withheld} line={W.withheldLine} primary={takeBack(W.takeBack, true)} others={stopReminding}>{alert}</InfoCard>)

  // Said before it is sent, and only then asked for.
  const reminds = q.reminders === 'offered'
  const reminders = reminds ? { reminders: true as const } : {}
  const asks = (more: ReactNode) => (reminds || more) && <>{reminds && <span data-reminders className="block">{W.willRemind}</span>}{more}</>

  // What it does when it is not what one expects is in sight; else behind ［くわしく］, where the card has the press.
  const goesOn = (press: string) => q.aiGoesOn && W.aiGoesOn(press)
  const sofar = q.soFar !== null && <MoreSection title={W.soFar}>{q.soFar}</MoreSection>
  const withStays = q.aiGoesOn ? sofar : <>{sofar}<MoreSection title={W.ifTakenBack}>{W.staysStopped}</MoreSection></>
  // Asked by themselves: what they put in is what they heard, unless they say otherwise. After 「分からない」 it is not.
  const byThemselves = q.state === 'proposed' && !q.canSend
  const fromThem = heard ?? byThemselves
  const putIn = (
    <Button variant="primary" disabled={busy || !writable} onClick={() => { void run({ kind: 'answerSelf', text, heard: named && fromThem }, answered) }}>{busy ? W.busy : W.putIn}</Button>
  )
  const answerBox = box(named && (
    <label className="mt-1.5 flex items-start gap-1.5 text-small text-text-muted">
      <input type="checkbox" checked={fromThem} disabled={busy} onChange={e => setHeard(e.target.checked)} className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{W.heard(to)}</span>
    </label>
  ))
  const back = <Button variant="ghost" disabled={busy} onClick={() => { setWriting(false); setAnother(null) }}>{W.back}</Button>
  const own = <Button variant={q.state === 'open' ? 'secondary' : 'ghost'} disabled={busy} onClick={() => setWriting(true)}>{W.answerSelf}</Button>
  const card = ({ title, ...props }: Omit<Parameters<typeof InfoCard>[0], 'label' | 'children'>, children?: ReactNode) =>
    wrap(<InfoCard label={W.label} title={<Over>{title}</Over>} more={sofar} moreOpen={wentBack(question)} {...props}><Question>{question}</Question>{children}{alert}</InfoCard>)

  const others = othersToAsk(q, members)
  const chosen = others.find(m => m.id === another)
  if (chosen) return card({
    state: 'ask', title: W.ask(W.someone(chosen.name)), others: back, note: asks(null),
    primary: <Press key={chosen.id} main disabled={busy} onEarly={early} onPress={() => { void run({ kind: 'sendTo', member: chosen.id, question, ...reminders }, () => ({ title: W.sent })) }}>{busy ? W.busy : W.send}</Press>,
  })

  if (writing && !byThemselves) return card({ state: 'ask', title: W.answerSelf, primary: putIn, others: back, note: W.whoReads }, answerBox)
  if (q.state === 'open') return card({
    ...(backWithPerson(q) ? { state: 'attention', title: W.noAnswer(to) } : { state: 'awaiting', title: W.asking(to) }),
    line: W.since(monthDay(q.sentAt)), others: <>{own}{stopReminding}{takeBack()}</>, note: goesOn(W.takeBack), more: withStays,
  })
  if (q.state !== 'proposed') return card({
    state: 'attention', title: q.state === 'unknown' ? W.unknown(to) : W.notMine(to), note: goesOn(W.takeBack), more: withStays,
    ...(others.length > 0
      ? { primary: <AskAnother variant="primary" members={others} disabled={busy} onChoose={setAnother} />, others: <>{own}{takeBack()}</> }
      : { primary: <Button variant="primary" disabled={busy} onClick={() => setWriting(true)}>{W.answerSelf}</Button>, others: takeBack() }),
  })
  if (q.canSend) return card({
    state: 'ask', title: W.ask(to), others: <>{own}{takeBack(W.stop)}</>, note: asks(goesOn(W.stop)),
    primary: <Press main disabled={busy} onEarly={early} onPress={() => { void run({ kind: 'send', to: q.to, question, ...reminders }, () => ({ title: W.sent })) }}>{busy ? W.busy : W.send}</Press>,
  })
  return card(
    { state: 'ask', title: !named ? W.findOut : q.canCopy ? W.askYourself(to) : W.askInOwnWords(to), primary: putIn, note: q.aiGoesOn ? `${W.whoReads}。${W.aiGoesOn(W.stop)}` : W.whoReads,
      others: <>{others.length > 0 && <AskAnother variant="ghost" members={others} disabled={busy} onChoose={setAnother} />}{takeBack(W.stop)}</> },
    <>{named && q.canCopy && <CopyText text={question} />}{answerBox}</>)
}

function CopyText({ text }: { text: string }) {
  const [state, setState] = useState<'open' | 'copied' | 'failed'>('open')
  const copy = () => { navigator.clipboard.writeText(text).then(() => setState('copied'), () => setState('failed')) }
  return (
    <p className="mt-1 flex items-baseline gap-2 text-small text-text-muted">
      <TextButton onClick={copy}>{W.copy}</TextButton>
      {state !== 'open' && <span role="status">{state === 'copied' ? W.copied : W.copyFailed}</span>}
    </p>
  )
}

/**
 * The question a work waits for, at the top of the work's page. `questionId`: the one the work waits for now; the last one
 * stays while the page is open, so what became of it can still be read.
 */
export function WorkQuestion({ questionId, ...rest }: CardProps & { questionId: string | undefined }) {
  const [last, setLast] = useState(questionId)
  if (questionId && questionId !== last) setLast(questionId)
  const id = questionId ?? last
  return id ? <RunQuestionCard key={id} questionId={id} className="mx-5 mt-5" {...rest} /> : null
}
