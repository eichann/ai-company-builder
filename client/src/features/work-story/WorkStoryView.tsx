/**
 * 「仕事の説明」 on one page: its picture, and beside it what was said at each number, with what is not settled there right
 * under it. A box of the picture leads to its explanation, and an explanation's number to its box. With `base`, the flow
 * before stands beside the flow now, what changed comes first and the rest waits behind one press. It shows a story; it
 * saves, sends and asks nothing.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import { CaretRight, Question } from '@phosphor-icons/react'
import type { WorkStory } from '../../../../shared/core/work-story'
import { useIsNarrowerThan } from '../../shared/hooks/useIsNarrowerThan'
import { StatusBadge } from '../../shared/ui/primitives'
import { FlowPictures } from './FlowPictures'
import { CHANGE_WORD, counted, numberOf, storyView, type StepArrow, type StepChange, type StepText, type StoryStep, type StoryView } from './storySteps'

/** Narrower than this, the picture stands above the explanations. */
const SIDE_BY_SIDE = 760
/** A larger flow is first shown with its groups closed: all of them, or those where nothing changed. */
const OPEN_AT_FIRST = 40
const NOTHING = { ids: new Set<string>(), show: null }

/** It fills the height it is given. */
export function WorkStoryView({ story, base, isDark }: { story: WorkStory; base?: WorkStory; isDark: boolean }) {
  const view = useMemo(() => storyView(story, base), [story, base])
  const list = useRef<HTMLDivElement>(null)
  const [measure, narrow] = useIsNarrowerThan<HTMLDivElement>(SIDE_BY_SIDE)
  const [picked, setPicked] = useState<{ ids: ReadonlySet<string>; show: string | null }>(NOTHING)
  const [all, setAll] = useState(false)
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => {
    const groups = (steps: readonly StoryStep[]) => steps.flatMap(s => s.groups.map(g => g.id))
    const open = new Set(groups(view.steps.filter(s => s.change)))
    return new Set(view.steps.length > OPEN_AT_FIRST ? groups(view.steps).filter(g => !open.has(g)) : [])
  })
  const look = useMemo(() => {
    const at = (...changes: StepChange[]) => new Map(view.steps.flatMap(s => (s.change && changes.includes(s.change) ? [[s.at, s.change] as const] : [])))
    return {
      marked: { now: at('added', 'changed'), before: at('gone', 'changed') },
      bare: new Set(view.steps.filter(s => s.bare).map(s => s.at)),
    }
  }, [view])
  const withRelated = useCallback((at: string) => new Set([at, ...(view.steps.find(s => s.at === at)?.related ?? [])]), [view])
  const toRow = (row: string) => requestAnimationFrame(() => {
    const element = list.current?.querySelector<HTMLElement>(row)
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    element?.focus({ preventScroll: true })
  })
  const toStep = (at: string) => {
    setPicked({ ids: withRelated(at), show: null })
    // An unchanged step waits behind the press: the box opens it.
    if (base && !view.steps.some(s => s.at === at && s.change)) setAll(true)
    toRow(`[data-story-step="${CSS.escape(at)}"]`)
  }
  const turned = (group: string) => { const next = new Set(closed); if (!next.delete(group)) next.add(group); return next }
  const toBox = useCallback((at: string) => {
    const around = view.steps.filter(s => s.at === at).flatMap(s => s.groups.map(g => g.id))
    setClosed(now => (around.some(g => now.has(g)) ? new Set([...now].filter(g => !around.includes(g))) : now))
    setPicked({ ids: withRelated(at), show: at })
  }, [view, withRelated])

  const shown = base && !all ? view.steps.filter(s => s.change) : view.steps
  const hidden = view.steps.length - shown.length
  const more = !!base && !all && (hidden > 0 || view.whole.some(w => !w.changed))
  const beside = !narrow && !base
  return (
    <div ref={measure} data-work-story className={`text-body text-text ${narrow ? '' : 'flex h-full min-h-0 flex-col'}`}>
      <h2 className="text-page text-text">{story.title}</h2>
      {view.titleWas && <p className="text-small text-text-muted">前は「{view.titleWas}」</p>}
      <p role="status" className="mt-1 text-body text-text-muted">{statusOf(view, !!base)}</p>
      {(story.trouble || view.troubleWas) && (
        <div className="mt-3">
          <p className="text-small text-text-muted">困っていること</p>
          {view.troubleWas && <p className="whitespace-pre-wrap text-text-muted line-through">{view.troubleWas}</p>}
          <p className="whitespace-pre-wrap">{story.trouble}</p>
        </div>
      )}
      <div className={`mt-4 ${narrow ? 'space-y-4' : `flex min-h-0 flex-1 gap-4 ${beside ? '' : 'flex-col'}`}`}>
        <div className={narrow ? 'h-96' : beside ? 'min-w-0 flex-1' : 'min-h-0 flex-[3]'}>
          <FlowPictures flow={story.flow} base={base?.flow} title={story.title} {...look} closed={closed} onClosed={setClosed} picked={picked} onPick={toStep} onGroup={group => { setClosed(turned(group)); toRow(`[data-story-group="${CSS.escape(group)}"]`) }} isDark={isDark} />
        </div>
        <div ref={list} className={narrow ? '' : beside ? 'w-5/12 overflow-y-auto' : 'min-h-0 flex-[2] overflow-y-auto'}>
          <ol className="divide-y divide-[color:var(--color-border)] border-y border-[color:var(--color-border)]">
            {rowsOf(shown, closed).map(row => ('step' in row
              ? <Step key={`${row.step.change === 'gone' ? 'gone:' : ''}${row.step.at}`} step={row.step} picked={picked.ids.has(row.step.at)} onNumber={toBox} />
              : <Group key={`group:${row.at}`} {...row} onPress={() => { setClosed(turned(row.id)); setPicked({ ids: new Set(), show: row.id }) }} />))}
            {view.whole.filter(w => !base || all || w.changed).map(w => (
              <li key={w.at} className="py-3">
                <p className="font-strong">{w.at === 'all' ? '仕事の全体' : 'いつでも起きること'}</p>
                <Texts notes={w.notes} open={w.open} />
              </li>
            ))}
            {view.loose.length > 0 && (
              <li className="py-3" data-story-loose>
                <p className="font-strong">どの段の話か、まだ分からないこと</p>
                <Texts notes={[]} open={view.loose} />
              </li>
            )}
          </ol>
          {more && (
            <button type="button" onClick={() => setAll(true)} className="mt-3 text-body text-link hover:text-link-hover">変わっていない{hidden > 0 ? counted(hidden) : '説明'}も見る</button>
          )}
        </div>
      </div>
    </div>
  )
}

/** One line: how far it is, or what changed. */
function statusOf({ counts, pictureChanged }: StoryView, compared: boolean): string {
  if (compared) {
    if (counts.changed > 0) return `前の説明から、${counts.changed}か所が変わりました`
    return pictureChanged ? '前の説明から、図の流れが変わりました' : '前の説明から、変わった所はありません'
  }
  const left = counts.boxes - counts.explained
  const said = counts.boxes === 0 ? 'まだ図になっていません' : left > 0 ? `${counted(counts.boxes)}のうち、${counted(counts.explained)}を聞きました` : `${counted(counts.boxes)}を、全部聞きました`
  return counts.open > 0 ? `${said}。分からないことが${counts.open}${counts.open < 10 ? 'つ' : '個'}あります` : said
}

type Row = { step: StoryStep } | { at: string; id: string; words: string; holds: number; open: boolean; deep: number }
/** The steps under their groups' names; of a closed group, the name alone. */
function rowsOf(steps: readonly StoryStep[], closed: ReadonlySet<string>): Row[] {
  const rows: Row[] = []
  let around: string[] = []
  steps.forEach((step, i) => {
    const ids = step.groups.map(g => g.id)
    const shut = ids.findIndex(g => closed.has(g))
    ids.slice(0, shut < 0 ? ids.length : shut + 1).forEach((id, deep) => {
      if (around[deep] === id && ids.slice(0, deep).every((g, d) => around[d] === g)) return
      const rest = steps.slice(i)
      const end = rest.findIndex(s => s.groups[deep]?.id !== id)
      rows.push({ at: `${id}:${step.at}`, id, words: step.groups[deep].words, holds: end < 0 ? rest.length : end, open: shut < 0 || deep < shut, deep })
    })
    if (shut < 0) rows.push({ step })
    around = ids
  })
  return rows
}

function Group({ id, words, holds, open, deep, onPress }: { id: string; words: string; holds: number; open: boolean; deep: number; onPress: () => void }) {
  return (
    <li>
      <button type="button" aria-expanded={open} data-story-group={id} onClick={onPress}
        className={`flex w-full items-center gap-2 rounded-small py-2.5 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring ${deep > 0 ? 'pl-4' : ''}`}>
        <CaretRight size={12} aria-hidden className={`shrink-0 text-text-muted transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="font-strong">{words}</span><span className="text-small text-text-muted">{counted(holds)}</span>
      </button>
    </li>
  )
}

function Step({ step, picked, onNumber }: { step: StoryStep; picked: boolean; onNumber: (at: string) => void }) {
  const gone = step.change === 'gone'
  const { bare } = step
  return (
    <li data-story-step={step.at} tabIndex={-1} className={`flex gap-3 rounded-small py-3 outline-none ${picked ? 'bg-selected-bg' : ''}`}>
      {step.number === null ? <Number number={step.number} faint /> : (
        <button type="button" onClick={() => onNumber(step.at)} aria-label={`${step.number}を図で見る`} title="図で見る"
          className="self-start rounded-full hover:ring-2 hover:ring-border-strong focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">
          <Number number={step.number} faint={bare || gone} />
        </button>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2">
          <span className={gone ? 'text-text-muted line-through' : bare ? 'text-text-muted' : 'font-strong'}>{step.words}</span>
          {step.change && <StatusBadge variant={gone ? 'neutral' : 'selected'} icon={null}>{CHANGE_WORD[step.change]}</StatusBadge>}
        </p>
        {step.wasWords && <p className="text-small text-text-muted">前は「{step.wasWords}」</p>}
        {step.related.length > 0 && <p className="text-small text-text-muted">{relatedLine(step)}</p>}
        {bare && step.change !== 'added' && <p className="text-small text-text-muted">まだ聞いていません</p>}
        {gone ? (step.notes.length + step.open.length > 0 && <More label="前の説明を見る"><Texts notes={step.notes} open={step.open} /></More>) : <Texts notes={step.notes} open={step.open} />}
        {step.arrows.map(arrow => (
          <div key={arrow.to} className="mt-2 border-l-2 border-[color:var(--color-border)] pl-3">
            <p className="flex flex-wrap items-center gap-x-2 text-small text-text-muted">
              <span className={arrow.change === 'gone' ? 'line-through' : ''}>{arrowLine(arrow)}</span>
              {arrow.change && <StatusBadge variant={arrow.change === 'gone' ? 'neutral' : 'selected'} icon={null}>{CHANGE_WORD[arrow.change]}</StatusBadge>}
              {arrow.wasWords && <span>前は「{arrow.wasWords}」</span>}
            </p>
            <Texts notes={arrow.notes} open={arrow.open} />
          </div>
        ))}
      </div>
    </li>
  )
}

function relatedLine(step: StoryStep): string {
  const numbers = step.related.map(at => numberOf(at) ?? at).join('と')
  return step.change === 'gone' ? `今の${numbers}にあたります` : `前の${numbers}にあたります`
}

function arrowLine({ to, words }: StepArrow): string {
  const next = numberOf(to)
  return `${words ? `「${words}」の時` : '終わったら'}${next ? `、${next}へ` : ''}`
}

function Number({ number, faint }: { number: string | null; faint: boolean }) {
  return (
    <span aria-hidden={number === null} className={`flex h-5 min-w-5 shrink-0 items-center px-0.5 justify-center rounded-full text-caption tabular-nums ${
      number === null ? '' : faint ? 'border border-border-control text-text-muted' : 'bg-primary text-on-primary'}`}>{number}</span>
  )
}

/** What was said, then what is not settled: always both, so that one is never read without the other. */
function Texts({ notes, open }: { notes: readonly StepText[]; open: readonly StepText[] }) {
  const look = (t: StepText) => (t.change === 'gone' ? 'text-text-muted line-through' : t.change === 'added' ? 'bg-selected-bg' : '')
  return (
    <>
      {notes.map((n, i) => <p key={i} className="mt-1 whitespace-pre-wrap break-words"><span className={look(n)}>{n.text}</span></p>)}
      {open.map((o, i) => (
        <p key={i} data-story-open className="mt-1.5 flex gap-1.5 whitespace-pre-wrap break-words text-warning-text">
          <Question size={16} aria-label="まだ分からないこと" className="mt-0.5 shrink-0 text-warning-icon" />
          <span className={`min-w-0 ${look(o)}`}>{o.text}</span>
        </p>
      ))}
    </>
  )
}

function More({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details className="group mt-3">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-body text-text-muted hover:text-text">
        <CaretRight size={12} aria-hidden className="transition-transform group-open:rotate-90" />{label}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  )
}
