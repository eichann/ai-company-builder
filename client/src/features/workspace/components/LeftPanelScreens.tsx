import { useState } from 'react'
import { shownPanels, type LeftPanel } from '../leftPanels'

/** The chosen panel's screen; the panels opened so far stay mounted (hidden), so switching keeps their state. */
export function LeftPanelScreens({ panels, activeId }: { panels: ReadonlyArray<LeftPanel>; activeId: string | null }) {
  const shown = shownPanels(panels)
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set(activeId ? [activeId] : []))
  if (activeId && !visited.has(activeId)) setVisited(new Set([...visited, activeId]))
  return (
    <div className="flex-1 overflow-hidden min-w-0">
      {shown.map(panel => panel.render && (panel.mount === 'always' || visited.has(panel.id)) && (
        <div key={panel.id} data-left-panel-screen={panel.id} className={`h-full ${panel.className ?? ''} ${panel.id !== activeId ? 'hidden' : ''}`}>
          {panel.render()}
        </div>
      ))}
    </div>
  )
}
