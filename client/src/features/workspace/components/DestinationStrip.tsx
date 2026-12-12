import { Fragment, useState } from 'react'
import { NewDot } from '../../../shared/ui/primitives'
import { shownPanels, type LeftPanel } from '../leftPanels'

interface Props {
  /** The destinations in the frame's order. */
  panels: ReadonlyArray<LeftPanel>
  /** The destination shown (already resolved: a remembered id without a panel is the first one). */
  activeId: string | null
  onSelect: (id: string) => void
  /** The group a destination is in (the frame's): a thin line is drawn where it changes. Absent = one group. */
  groupOf?: (id: string) => number
}

/**
 * The destination frame's strip at the far left (fixed width, `DESTINATION_STRIP_WIDTH`): one button
 * per destination, its name always shown under its icon (cut with … only past the strip's width), a thin line between
 * the frame's groups.
 */
export function DestinationStrip({ panels, activeId, onSelect, groupOf }: Props) {
  const shown = shownPanels(panels)
  const [peeking, setPeeking] = useState<string | null>(null)
  return (
    <nav aria-label="行き先" data-destination-strip
      className="flex-shrink-0 w-20 flex flex-col gap-0.5 overflow-y-auto overflow-x-hidden border-r border-[color:var(--color-border)] bg-surface-sunken py-1">
      {shown.map((panel, i) => {
        const active = panel.id === activeId
        const Icon = panel.icon
        const mark = panel.mark ? null : panel.badgeCount ? (
          <span className="absolute right-1.5 top-1 block min-w-5 px-1 rounded-full bg-primary text-on-primary text-caption text-center">
            {panel.badgeCount}
          </span>
        ) : panel.dot ? <span className="absolute right-3 top-1.5"><NewDot label="新しいものがあります" /></span> : null
        const groupStarts = !!groupOf && i > 0 && groupOf(shown[i - 1].id) !== groupOf(panel.id)
        return (
          <Fragment key={panel.id}>
          {groupStarts && <hr data-destination-gap className="mx-3 my-1 border-t border-[color:var(--color-border)]" />}
          <div className="relative px-1" data-peek-for={panel.peek ? panel.id : undefined}
            onMouseEnter={panel.peek ? () => setPeeking(panel.id) : undefined}
            onMouseLeave={panel.peek ? () => setPeeking(p => (p === panel.id ? null : p)) : undefined}
            onFocus={panel.peek ? () => setPeeking(panel.id) : undefined}
            onBlur={panel.peek ? e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPeeking(null) } : undefined}
            onKeyDown={panel.peek ? e => { if (e.key === 'Escape') setPeeking(null) } : undefined}>
            <button type="button" title={panel.title} data-destination={panel.id} aria-current={active ? 'page' : undefined}
              onClick={() => { setPeeking(null); onSelect(panel.id); panel.onOpen?.() }}
              className={`relative flex w-full flex-col items-center gap-0.5 rounded-control px-1 pb-1.5 pt-2 text-caption transition-colors
                ${active ? 'bg-selected-bg text-selected-text font-strong' : 'text-text-muted hover:bg-surface-raised hover:text-text'}`}>
              <Icon size={20} weight={active ? 'fill' : 'regular'} className="flex-shrink-0" />
              <span data-destination-name className="block max-w-full truncate whitespace-nowrap">{panel.title}</span>
              {panel.mark && <span data-destination-mark className="flex max-w-full items-center gap-0.5 overflow-hidden font-normal">{panel.mark}</span>}
              {mark}
            </button>
            {panel.peek && peeking === panel.id && <div className="absolute left-full top-0 z-menu pl-1">{panel.peek()}</div>}
          </div>
          </Fragment>
        )
      })}
    </nav>
  )
}
