import { useRef, useState } from 'react'
import { ChalkboardTeacher } from '@phosphor-icons/react'
import { Button } from '../../shared/ui/primitives'
import { useWhenVisible } from '../../shared/hooks/useWhenVisible'
import { getBrowserSites, type TeachWorkSites } from './api'

/**
 * ［仕事を AI に教える］ on an empty consultation (owner 2026-12-25), for the company's owner and administrators who may
 * use a site here. It only puts one sentence in the input (`fill`): the member sends it, and the AI asks about the job in
 * the talk (the draft tool's guidance, client/shared/browser-skill-drafts.ts) — no form. Who sees it is for the
 * experience; what the AI may do on a site stays the server's decision.
 */
export function TeachWorkStart({ companyId, fill, hasFullAccess, port }: {
  companyId: string
  fill: (text: string) => void
  /** Whether the member is an owner / admin; null (unknown) shows nothing. */
  hasFullAccess: (companyId: string) => Promise<boolean | null>
  port?: TeachWorkSites
}) {
  const [shown, setShown] = useState(false)
  const asked = useRef(false)
  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current) return
    asked.current = true
    Promise.all([hasFullAccess(companyId), getBrowserSites(companyId, port)])
      .then(([full, r]) => setShown(full === true && r.sites.length > 0), () => { /* not known: not shown */ })
  })
  return (
    <div ref={visibleRef} data-teach-work-start className="min-h-px">
      {shown && <Button size="sm" onClick={() => fill('仕事を教えたいです。')}><ChalkboardTeacher size={14} aria-hidden />仕事を AI に教える</Button>}
    </div>
  )
}
