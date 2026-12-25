/** The nearest box around `element` that scrolls; null: the page itself. */
export function scrollParent(element: Element): Element | null {
  for (let el = element.parentElement; el; el = el.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el
  }
  return null
}

/** The reader has gone down in the box that holds `element`: what they read must not be moved. */
export const scrolledDown = (element: Element | null): boolean => !!element && (scrollParent(element)?.scrollTop ?? 0) > 0
