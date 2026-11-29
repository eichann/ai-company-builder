import { createElement, useCallback, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

// Generic: a part that stays mounted while the place it is shown in is drawn anew (another arrangement of
// the screen). Its React tree hangs under the caller, rendered into a node of its own; each place only lends
// that node a spot in the page, so what runs inside (a reply being written, an unsaved edit) never unmounts.

export interface KeptPart {
  /** Rendered by the caller anywhere (it adds nothing to the page there). */
  portal: ReactNode
  /** The spot in the page; the part shows in the one mounted last. */
  place: (className?: string) => ReactNode
}

/** `content` kept mounted under the caller and shown where `place()` is drawn. */
export function useKeptPart(content: ReactNode): KeptPart {
  const [node] = useState(() => {
    const element = document.createElement('div')
    element.style.cssText = 'height:100%;width:100%;min-height:0;min-width:0'
    return element
  })
  // appendChild moves the node: the spot drawn last holds it.
  const adopt = useCallback((spot: HTMLDivElement | null) => { if (spot && node.parentElement !== spot) spot.appendChild(node) }, [node])
  return {
    portal: createPortal(content, node),
    place: className => createElement('div', { ref: adopt, className }),
  }
}
