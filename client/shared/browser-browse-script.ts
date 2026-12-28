/**
 * The scripts the window runs for the operator's window tools (agent-browser.md "The operator's window tools"), in an
 * **isolated world** of the window's main frame (`executeJavaScriptInIsolatedWorld`): they share the page's DOM but not its
 * JavaScript, so the page's script can neither see the element list kept there nor replace the functions used. Plain
 * strings (never a function's `toString()`, which a bundler may rewrite). Pure: the shell (electron/browser-window.ts)
 * runs them; numbers and texts put into them are checked by the caller and written with `JSON.stringify`.
 *
 * - The snapshot keeps the usable elements in `window.__acbBrowse` (the isolated world's own global) and answers JSON:
 *   the address, the title, the visible text (`innerText`, bounded) and the elements — visible ones only, a password
 *   field's value never read, a text field named by its label / placeholder only (never by what is in it) — and, as role
 *   `item`, elements that act as controls without being one (a click handler, a pointer cursor, a list or tree item under a
 *   clickable list); each with where it is on the screen (`box`) for the numbered marks of the operator's screen image.
 *   **Ordered before the cap** (production 2026-11-27: a row's popup menu, appended last in the page, got no ref): an open
 *   overlay's elements first (a menu, listbox, dialog, popover, a popper / portal container, a floating layer new since the
 *   previous snapshot), then what is on the screen, then the rest in document order, what is behind an open modal last;
 *   an element an open overlay covers (or behind an open modal) gets no mark.
 * - A ref is given once: an element that is still the same (its role, name, row's words, link and the page's address) keeps
 *   it, anything else gets a number never given before, in this document or (`browserSnapshotFrom`) one before it. So a
 *   number remembered from an earlier screen means what it meant then, or nothing.
 * - The element scripts find an element by its number in that list, and answer null when it is gone (another page).
 * - Before acting on a number they check the element is still what the snapshot showed — its role, its name and the words of
 *   the row it sits in — and, for a press, that it is itself on top where it is pressed; a press by position compares the
 *   element at the point the same way (or, with no number, what changed in and around it). Otherwise nothing is done
 *   (`moved` / `covered`). A press then says which element its click reached; typing, what the field holds
 *   (agent-browser.md "What a press did").
 */
import { BROWSER_BROWSE_LIMITS as L } from './browser-browse'

/** The isolated world the window's scripts run in (one number, never the page's own world 0). */
export const BROWSER_BROWSE_WORLD = 1207

/**
 * The words of a one-time-code field (a sign-in's second step) in its name, label or placeholder: the snapshot stops the
 * operator on a page with a visible numeric field named so (`browserPageAsksSignIn`). Not a card's security code
 * (セキュリティコード), an order's confirmation code without digits only, or an id that happens to contain 2fa.
 */
export const BROWSER_ONE_TIME_CODE_WORDS = /認証コード|確認コード|検証コード|ワンタイム|one[-_ ]?time[-_ ]?(?:code|pass)|(?<![a-z])otp(?![a-z])|verification[-_ ]?code|(?<![a-z0-9])(?:2fa|mfa|totp)(?![a-z0-9])/i

export const BROWSER_SNAPSHOT_SCRIPT = `(() => {
  const MAX_TEXT = ${L.pageText}, MAX_EL = ${L.elements}, MAX_NAME = ${L.name}, MAX_OPTIONS = ${L.options}
  const MAX_CLICKABLE = ${L.clickables}, MAX_SCAN = ${L.clickableScan}, MAX_POOL = ${L.elementPool}, SCAN_TAIL = ${L.scanTail}
  const vw = window.innerWidth, vh = window.innerHeight
  // The elements of this snapshot by their number (numberOf): a number not in this one is no element's.
  const refs = {}
  window.__acbBrowse = refs
  const numbers = window.__acbNumbers = window.__acbNumbers || { next: 0, of: new WeakMap() }
  const numberOf = (el, was) => {
    const as = JSON.stringify([was.role, was.name, was.ctx, el.href ? String(el.href) : '', location.href])
    const had = numbers.of.get(el)
    if (had && had.as === as) return had.ref
    const ref = numbers.next++
    numbers.of.set(el, { as, ref })
    return ref
  }
  // The positioned layers the previous snapshot of this document saw (null on its first: nothing counts as new then).
  const seenLayers = window.__acbLayers || null
  const clean = s => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().slice(0, MAX_NAME)
  const visible = el => {
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none'
  }
  const inViewport = el => {
    const r = el.getBoundingClientRect()
    return !(r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh)
  }
  // Where the element can be seen on the screen now (CSS pixels of the viewport), or null when none of it can: the
  // numbered marks drawn on the operator's screen image. What a scrolling box around it cuts off is not there to be
  // pressed: a mark on it would stand over whatever lies beyond the box (a dialog's own scroll, the list behind it).
  const boxOf = el => {
    if (!inViewport(el)) return null
    let { left, top, right, bottom } = el.getBoundingClientRect()
    let position = getComputedStyle(el).position
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p)
      if (cs.display === 'contents' || cs.display === 'inline') continue
      // A box out of the flow is not cut by an ancestor it is not placed in.
      if (position === 'fixed' ? (cs.transform || 'none') === 'none' : position === 'absolute' && cs.position === 'static' && (cs.transform || 'none') === 'none') continue
      position = cs.position
      const cutX = (cs.overflowX || 'visible') !== 'visible', cutY = (cs.overflowY || 'visible') !== 'visible'
      if (!cutX && !cutY) continue
      const q = p.getBoundingClientRect()
      if (cutX) { left = Math.max(left, q.left); right = Math.min(right, q.right) }
      if (cutY) { top = Math.max(top, q.top); bottom = Math.min(bottom, q.bottom) }
      if (right <= left || bottom <= top) return null
    }
    return [Math.round(left), Math.round(top), Math.round(right - left), Math.round(bottom - top)]
  }
  const roleOf = el => {
    const tag = el.tagName.toLowerCase()
    const aria = (el.getAttribute('role') || '').toLowerCase()
    if (tag === 'a') return 'link'
    if (tag === 'select') return 'select'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase()
      if (t === 'password') return 'password'
      if (t === 'checkbox') return 'checkbox'
      if (t === 'radio') return 'radio'
      if (['submit', 'button', 'reset', 'image'].includes(t)) return 'button'
      if (t === 'file') return 'file'
      if (['hidden', 'range', 'color'].includes(t)) return 'other'
      return 'textbox'
    }
    // A tick box, radio or switch drawn on a button is one (its state is what the operator needs before pressing it).
    if (aria === 'switch') return 'checkbox'
    if (aria === 'checkbox' || aria === 'radio') return aria
    if (tag === 'button' || tag === 'summary') return 'button'
    if (['link', 'button', 'tab', 'option'].includes(aria)) return aria
    if (aria === 'menuitem') return 'button'
    if (el.isContentEditable) return 'textbox'
    return 'other'
  }
  // Ticked or chosen, as the page says it (a native field's own state, else its aria-checked / aria-selected — the forms
  // most sites draw themselves, Google Forms among them): true / false, or undefined when the page does not say.
  const stateOf = el => {
    const tag = el.tagName.toLowerCase()
    if (tag === 'input') return !!el.checked
    if (tag === 'option') return !!el.selected
    const said = (el.getAttribute(roleOf(el) === 'option' ? 'aria-selected' : 'aria-checked') || '').toLowerCase()
    return said === 'true' ? true : said === 'false' ? false : undefined
  }
  const labelOf = el => {
    const aria = el.getAttribute('aria-label')
    if (aria) return aria
    const by = el.getAttribute('aria-labelledby')
    if (by) { const t = by.split(/\\s+/).map(id => { const x = document.getElementById(id); return x ? x.innerText : '' }).join(' '); if (t.trim()) return t }
    if (el.labels && el.labels.length > 0) return el.labels[0].innerText
    return ''
  }
  // ── The heading the layout gives a control that says nothing of itself (a column of headings beside the fields, a term, a
  // cell, a line above). A wrong name is worse than none, so only: the words before the control inside the box that holds it
  // (or its group of choices) and no other; else the nearest words before that box, with no other control before them (a
  // term or a cell heading is one however it stands). Words that two fields would share are neither's name. Page words: the
  // operator's alone, never a stored label (logLabelOf does not read it).
  const HEADING_MAX = 60
  // Every control the page shows, the ones past the list's caps too: a field left out of the list still ends a heading.
  let everyControl = []
  let unsure = false
  let heads = null
  const fresh = () => { textCache.clear(); heads = null }
  const kindOf = c => c.tagName + (c.tagName === 'INPUT' ? '|' + c.type + '|' + c.name : '')
  // What a reader of the screen sees of it: nothing hidden, transparent, a pixel wide or off the side.
  const seenWords = node => {
    if (node.nodeType === 3) return node.nodeValue
    if (node.nodeType !== 1 || node.matches('script, style, template, option')) return ''
    const cs = getComputedStyle(node)
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || parseFloat(cs.fontSize) === 0) return ''
    // Clipped away whole or in part: not taken either way.
    if ((cs.clipPath && cs.clipPath !== 'none') || (cs.clip && cs.clip !== 'auto')) return ''
    const r = node.getBoundingClientRect()
    if (cs.display !== 'contents' && (r.width <= 1 || r.height <= 1 || r.right <= 0)) return ''
    let out = ''
    for (const c of node.childNodes) {
      out += seenWords(c)
      if (out.length > HEADING_MAX * 4) break
    }
    return cs.display === 'inline' ? out : ' ' + out + ' '
  }
  // A heading's words: some letters (a counter has none), short enough to be a name; '' none; null too long to take.
  const saidBy = node => {
    const said = clean(seenWords(node))
    if (!/\\p{L}/u.test(said)) return ''
    return said.length <= HEADING_MAX ? said : null
  }
  // Words that are the label of a control outside this box.
  const anothers = (node, own) => node.nodeType === 1 && [node, ...node.querySelectorAll('label')].some(l => l.tagName === 'LABEL' && l.control && !own.includes(l.control))
  // By each node, the outermost controls under it (itself included).
  const controlsUnder = () => {
    const all = new Set(everyControl.filter(c => c.isConnected))
    const under = new Map()
    for (const c of all) {
      let p = c.parentElement
      while (p && !all.has(p)) p = p.parentElement
      if (p) continue
      for (let n = c; n; n = n.parentElement) { const list = under.get(n); if (list) list.push(c); else under.set(n, [c]) }
    }
    return under
  }
  // A child that is one choice and its own words, nothing more.
  const bareChoice = (child, held) => {
    const c = held[0]
    return held.length === 1 && (child === c || Array.from(c.labels || []).includes(child) || clean(seenWords(child)) === clean(seenWords(c)))
  }
  // Whether all under a node is one group of choices, each bare; answered once per node.
  const oneGroup = (p, under, known) => {
    if (!known.has(p)) {
      const held = under.get(p) || []
      known.set(p, held.every(c => kindOf(c) === kindOf(held[0])) && Array.from(p.children).every(k => !under.has(k) || bareChoice(k, under.get(k))))
    }
    return known.get(p)
  }
  // The heading of one control, and the box it is the heading of (one per field, or per group of choices). Siblings are
  // walked backwards from the control and no further than needed: a long list is not read again for each of its rows.
  const headingAt = (el, choice, under, known) => {
    let node = el
    while (node.parentElement && !under.has(node)) node = node.parentElement
    let mine = (under.get(node) || []).length
    let parts = []
    let full = false
    const take = from => {
      for (let s = from; s && !full; s = s.previousSibling) {
        const said = anothers(s, under.get(node) || []) ? null : saidBy(s)
        if (said === '') continue
        if (said === null || [said, ...parts].join(' ').length > HEADING_MAX) { full = true; return }
        parts.unshift(said)
      }
    }
    for (let i = 0; i < 8 && node !== document.body && node.parentElement; i++) {
      const p = node.parentElement
      const held = under.get(p) || []
      if (held.length === mine) take(node.previousSibling)
      else if (choice && oneGroup(p, under, known)) {
        parts = []
        full = false
        mine = held.length
        let first = p.firstElementChild
        while (first && !under.has(first)) first = first.nextElementSibling
        take(first && first.previousSibling)
      } else break
      node = p
    }
    if (parts.length === 0 && !full) {
      for (let s = node.previousSibling; s; s = s.previousSibling) {
        if (s.nodeType === 1 && under.has(s)) break
        const said = anothers(s, under.get(node) || []) ? null : saidBy(s)
        if (said === '') continue
        const term = s.nodeType === 1 && s.matches('dt, th, [role=rowheader]')
        const title = s.nodeType === 1 && s.matches('h1, h2, h3, h4, h5, h6, legend')
        const after = () => { for (let x = s.previousElementSibling; x; x = x.previousElementSibling) if (under.has(x)) return true; return false }
        if (said !== null && (term || ((choice || !title) && !after()))) parts = [said]
        break
      }
    }
    return { words: parts.join(' '), box: node }
  }
  const isChoice = role => role === 'item' || role === 'checkbox' || role === 'radio'
  const headingOf = (el, choice) => {
    if (unsure) return ''
    if (!heads) {
      const under = controlsUnder()
      const at = new Map(), boxes = new Map(), known = new Map()
      for (const c of everyControl) {
        if (!c.isConnected || (!itemSet.has(c) && (labelOf(c) || c.getAttribute('placeholder') || c.getAttribute('title')))) continue
        const role = itemSet.has(c) ? 'item' : roleOf(c)
        if (!isChoice(role) && !['textbox', 'password', 'select', 'file'].includes(role)) continue
        const found = headingAt(c, isChoice(role), under, known)
        at.set(c, found)
        if (!found.words) continue
        const had = boxes.get(found.words)
        if (had) had.add(found.box); else boxes.set(found.words, new Set([found.box]))
      }
      heads = { under, known, at, shared: new Set(Array.from(boxes).filter(([, b]) => b.size > 1).map(([w]) => w)) }
    }
    const found = heads.at.get(el) || headingAt(el, choice, heads.under, heads.known)
    return heads.shared.has(found.words) ? '' : found.words
  }
  // A choice says what it is, not what it is a choice of: its group's heading (a list's own items have their row).
  const groupOf = (el, role) => (role === 'item' || role === 'checkbox' || role === 'radio') && !(el.parentElement && el.parentElement.closest('tr, li, [role=row], [role=listitem], [role=treeitem], [role=option]')) ? headingOf(el, true) : ''
  const nameOf = (el, role) => {
    const label = labelOf(el)
    if (label) return clean(label)
    if (role === 'textbox' || role === 'password' || role === 'select' || role === 'checkbox' || role === 'radio' || role === 'file') {
      return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '') || headingOf(el, role === 'checkbox' || role === 'radio')
    }
    if (el.tagName.toLowerCase() === 'input') return clean(role === 'button' ? (el.value || el.getAttribute('alt') || el.getAttribute('title') || '') : (el.getAttribute('alt') || el.getAttribute('title') || ''))
    return clean(el.innerText || el.getAttribute('title') || el.getAttribute('alt') || '')
  }
  // The run log's label (never what the operator sees as a name): the recording's rules (shared/browser-recorder.ts,
  // BROWSER_RECORDING_SCRIPT, independent review of #846) — a field's own aria-label, <label> words, placeholder or title;
  // a native button's own text only when it holds few elements; anything else only its aria-label or title; nothing from a
  // row, a list item or a cell, or an element holding many others. A page's data never becomes a stored label.
  const SMALL = 8
  const rowLike = el => el.matches('tr, td, th, li, [role=row], [role=gridcell], [role=cell], [role=listitem], [role=option], [role=menuitem], [role=treeitem]')
  const ownText = label => { const c = label.cloneNode(true); c.querySelectorAll('input, select, textarea, option, datalist').forEach(n => n.remove()); return c.textContent || '' }
  const fieldLabel = el => clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && ownText(el.labels[0])) || el.getAttribute('placeholder') || el.getAttribute('title') || '')
  const nativeButton = el => el instanceof HTMLButtonElement || (el instanceof HTMLInputElement && /^(submit|button|reset|image)$/.test(el.type))
  const controlLabel = el => {
    if (el instanceof HTMLInputElement) return nativeButton(el) ? clean(el.getAttribute('aria-label') || el.value || el.getAttribute('title') || '') : fieldLabel(el)
    if (rowLike(el) || el.querySelectorAll('*').length > SMALL) return ''
    if (nativeButton(el)) return clean(el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || '')
    return clean(el.getAttribute('aria-label') || el.getAttribute('title') || '')
  }
  const logLabelOf = (el, role) => {
    if (role === 'link' || role === 'option') return ''
    if (['textbox', 'password', 'select', 'checkbox', 'radio', 'file'].includes(role) && !el.isContentEditable) return fieldLabel(el)
    return controlLabel(el)
  }

  // ── What matters first (production 2026-11-27: a row's popup menu, appended last, got no ref past the cap) ──────────
  // Open overlays — menus, listboxes, dialogs, popovers, a popper or portal container, a positioned layer with a z-index
  // that was not there at the previous snapshot — come first; then what is on the screen; then the rest of the page in
  // document order; what sits behind an open modal last. The cap applies after this order.
  const positioned = cs => cs.position === 'fixed' || cs.position === 'absolute'
  const OVERLAY_ROLE = '[role=menu], [role=listbox], [role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], [popover]'
  const OVERLAY = OVERLAY_ROLE + ', [data-popper-placement], [class*="dropdown-menu"], [class*="popover"], [class*="popper"], [class*="menu__content"], [class*="portal"]'
  // A class-named container counts only when it floats (absolute / fixed): a trigger named like one does not.
  const overlayRoot = r => visible(r) && (r.matches(OVERLAY_ROLE) || positioned(getComputedStyle(r)))
  const overlayCache = new Map()
  const overlayOf = el => {
    if (overlayCache.has(el)) return overlayCache.get(el)
    let found = null
    for (let r = el.closest(OVERLAY); r; r = r.parentElement ? r.parentElement.closest(OVERLAY) : null) if (overlayRoot(r)) { found = r; break }
    overlayCache.set(el, found)
    return found
  }
  // The nearest absolute / fixed ancestor with a z-index above 0 (a floating layer), or null.
  const layerCache = new Map()
  const layerOf = el => {
    const path = []
    let found = null
    for (let p = el; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (layerCache.has(p)) { found = layerCache.get(p); break }
      path.push(p)
      const cs = getComputedStyle(p)
      if (positioned(cs) && cs.zIndex !== 'auto' && Number(cs.zIndex) > 0) { found = p; break }
    }
    for (const q of path) layerCache.set(q, found)
    return found
  }
  const layersNow = new Set()
  // Every shown floating layer the bounded scan met (also one with nothing usable in it): what the screen image shows.
  const floatLayers = new Set()
  const newLayer = el => { const l = layerOf(el); if (l) layersNow.add(l); return !!l && seenLayers !== null && !seenLayers.has(l) }
  const modals = []
  for (const m of document.querySelectorAll('[aria-modal="true"], dialog')) {
    let modal = m.getAttribute('aria-modal') === 'true'
    try { modal = modal || m.matches(':modal') } catch { /* an engine without :modal */ }
    if (modal && visible(m)) modals.push(m)
  }
  const overlayRoots = Array.from(document.querySelectorAll(OVERLAY)).filter(overlayRoot)
  // A list of the page's elements looked at in a bounded way: its first MAX_SCAN and its last SCAN_TAIL (a popup is
  // usually appended at the end of the page).
  const bounded = function* (list) {
    const n = list.length
    for (let i = 0; i < n && i < MAX_SCAN; i++) yield list[i]
    for (let i = Math.max(MAX_SCAN, n - SCAN_TAIL); i < n; i++) yield list[i]
  }

  const sel = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=switch],[role=radio],[role=option],[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only]'
  const controls = []
  const listed = new Set()
  // A file field (role \`file\`): listed even when the page hides it behind its own button (most do), only with a name
  // (what the write carries it under). It is never pressed or typed into (no file chooser of this computer ever opens): a
  // write run puts the person's file into it (browseFileFieldScript and the window's \`attach\`).
  const fileInput = el => el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'file'
  const isOff = el => el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true'
  const takeControl = el => {
    if (listed.has(el) || controls.length >= MAX_POOL) return
    if (fileInput(el) ? !el.getAttribute('name') || el.disabled : !visible(el)) return
    // Never a hidden input.
    if (el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'hidden') return
    listed.add(el)
    controls.push(el)
  }
  // An open overlay's controls first, so no bound of the page's size ever leaves them out.
  for (const root of overlayRoots) {
    if (root.matches(sel)) takeControl(root)
    for (const el of root.querySelectorAll(sel)) takeControl(el)
  }
  for (const el of bounded(document.querySelectorAll(sel))) takeControl(el)

  // Elements that act as controls without being one (a folder tree's rows, a card with a click handler): role \`item\`.
  // Signs: an onclick attribute, tabindex >= 0, an interactive role the list above does not take, or the top of a
  // cursor:pointer subtree (cursor is inherited: only the outermost element of each subtree is a candidate, so a row and
  // each of its children are never all listed). A pointer subtree holding two or more list / tree items (event
  // delegation on the list) gives its items instead. Never one inside a real control listed above, never the page itself
  // or a container covering most of the screen, never one without its own words; each named by its own text only (a
  // nested item's text is the nested item's). Bounded: the page's first MAX_SCAN and last SCAN_TAIL elements looked at,
  // and every open overlay's.
  const insideControl = el => { for (let p = el.parentElement; p; p = p.parentElement) if (listed.has(p)) return true; return false }
  const pointer = el => getComputedStyle(el).cursor === 'pointer'
  const ITEM = 'li, tr, [role=treeitem], [role=listitem], [role=row], [role=option], [role=menuitem]'
  // Its own words: the text under it, a nested item's, a script's or a field's left out — read in place (never a copy:
  // copying would run a custom element's constructor and start its images loading; independent review).
  const NOT_OWN = ITEM + ', script, style, template, input, select, textarea, option'
  const ownWords = el => {
    let out = ''
    const walk = node => {
      for (const c of node.childNodes) {
        if (out.length > MAX_NAME * 4) return
        if (c.nodeType === 3) out += c.nodeValue
        else if (c.nodeType === 1 && !c.matches(NOT_OWN)) walk(c)
      }
    }
    walk(el)
    return clean(out)
  }
  const MARKED = '[onclick], [tabindex]:not([tabindex^="-"]), [role=treeitem], [role=switch], [role=menuitemcheckbox], [role=menuitemradio]'
  const candidates = []
  const pointerTop = el => {
    const cs = getComputedStyle(el)
    if (positioned(cs) && cs.zIndex !== 'auto' && Number(cs.zIndex) > 0 && visible(el)) floatLayers.add(el)
    if (cs.cursor === 'pointer' && !(el.parentElement && pointer(el.parentElement))) {
      const items = Array.from(el.querySelectorAll(ITEM)).slice(0, MAX_CLICKABLE * 2).filter(visible)
      if (items.length >= 2) candidates.push(...items)
      else candidates.push(el)
    }
  }
  for (const root of overlayRoots) {
    if (root.matches(MARKED)) candidates.push(root)
    for (const el of bounded(root.querySelectorAll(MARKED))) candidates.push(el)
    pointerTop(root)
    for (const el of bounded(root.getElementsByTagName('*'))) pointerTop(el)
  }
  for (const el of bounded(document.querySelectorAll(MARKED))) candidates.push(el)
  for (const el of bounded(document.body ? document.body.getElementsByTagName('*') : [])) pointerTop(el)
  const before = (a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
  // In document order (an ancestor before what is inside it), each once.
  const ordered = Array.from(new Set(candidates)).sort(before)
  const picked = new Set()
  // Inside an element already picked: left out (its click is the picked one's), except an item inside an item (a tree's
  // folder inside its parent folder: each is its own target, named by its own words).
  const insidePicked = el => {
    for (let p = el.parentElement; p; p = p.parentElement) if (picked.has(p) && !(p.matches(ITEM) && el.matches(ITEM))) return true
    return false
  }
  const items = []
  for (const el of ordered) {
    if (items.length >= MAX_POOL) break
    if (listed.has(el) || el === document.body || el === document.documentElement) continue
    // A native control the list above left out on purpose (a file chooser, a hidden or disabled one) stays out.
    if (el.matches('input, select, textarea, button, option, a[href], [disabled]')) continue
    if (!visible(el) || insideControl(el) || insidePicked(el)) continue
    const r = el.getBoundingClientRect()
    if (r.width * r.height > 0.4 * vw * vh) continue
    const name = ownWords(el) || clean(el.getAttribute('aria-label') || el.getAttribute('title') || '')
    if (!name) continue
    picked.add(el)
    items.push({ el, name })
  }

  // The order, then the cap: tier 0 an open overlay's (or a layer new since the previous snapshot), 1 on the screen, 2
  // the rest, 3 behind an open modal; document order within a tier. At most MAX_EL, of them at most MAX_CLICKABLE items.
  const tierOf = el => {
    const fresh = newLayer(el)
    if (overlayOf(el) || fresh) return 0
    if (modals.length > 0 && !modals.some(m => m.contains(el))) return 3
    return boxOf(el) ? 1 : 2
  }
  const pool = controls.map(el => ({ el, item: null, tier: tierOf(el) })).concat(items.map(it => ({ el: it.el, item: it, tier: tierOf(it.el) })))
  pool.sort((a, b) => a.tier - b.tier || before(a.el, b.el))
  // What cannot be used now comes last, so it never takes the place of something that can.
  pool.sort((a, b) => Number(isOff(a.el)) - Number(isOff(b.el)))
  const itemSet = new Set(items.map(it => it.el))
  everyControl = Array.from(new Set(Array.from(document.querySelectorAll(sel)).filter(el => el.type !== 'hidden' && visible(el)).concat(pool.map(c => c.el))))
  // Past what is looked at, a control nobody saw could stand between a heading and a field: no heading is taken then.
  unsure = items.length >= MAX_POOL || (!!document.body && document.body.getElementsByTagName('*').length > MAX_SCAN + SCAN_TAIL)
  const chosen = []
  let clickables = 0
  for (const c of pool) {
    if (chosen.length >= MAX_EL) break
    if (c.item) { if (clickables >= MAX_CLICKABLE) continue; clickables++ }
    chosen.push(c)
  }
  // A mark only where the element can be seen: none behind an open modal, none where an open overlay covers its centre.
  const overlayOpen = pool.some(c => c.tier === 0)
  const shownBox = c => {
    const box = boxOf(c.el)
    if (!box || c.tier === 3) return null
    if (c.tier !== 0 && overlayOpen) {
      const x = Math.min(Math.max(box[0] + box[2] / 2, 0), vw - 1), y = Math.min(Math.max(box[1] + box[3] / 2, 0), vh - 1)
      const top = document.elementFromPoint(x, y)
      if (top && top !== c.el && !c.el.contains(top) && !top.contains(c.el) && (overlayOf(top) || (layerOf(top) && seenLayers !== null && !seenLayers.has(layerOf(top))))) return null
    }
    return box
  }
  // What has the focus (inside open shadow roots too): where a key goes.
  const focusedOf = () => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a === document.body || a === document.documentElement ? null : a }
  const focusNow = focusedOf()
  // Where a form's button sends what the form holds, as the page says it. Asked of the attributes by Element's own way: a
  // form's fields stand in for the form's own words of the same name ("action", "getAttribute"). A form that only reads (a
  // search) and a button that sends nothing have none.
  const attrOf = (el, name) => Element.prototype.getAttribute.call(el, name)
  const sendsOf = el => {
    const form = nativeButton(el) && (el.type === 'submit' || el.type === 'image') ? el.form : null
    if (!form) return undefined
    const said = (own, forms) => { const v = attrOf(el, own); return v === null ? attrOf(form, forms) : v }
    if ((said('formmethod', 'method') || '').trim().toLowerCase() !== 'post') return undefined
    const as = Array.from(document.querySelectorAll('input[name="_method"]')).filter(i => i.form === form && !i.matches(':disabled'))
    try { return { href: new URL(said('formaction', 'action') || location.href, document.baseURI).href, as: as.length === 1 ? as[0].value : '' } } catch { return undefined }
  }
  const elements = []
  for (const c of chosen) {
    const el = c.el
    let item
    if (c.item) item = { role: 'item', name: c.item.name, logLabel: controlLabel(el) }
    else {
      const role = roleOf(el)
      item = { role, name: nameOf(el, role), logLabel: logLabelOf(el, role) }
      if (role === 'link') item.href = el.href
      if (role === 'button') item.sends = sendsOf(el)
      if (role === 'textbox') item.value = clean(el.isContentEditable ? el.innerText : el.value)
      if (role === 'select') {
        item.options = Array.from(el.options).slice(0, MAX_OPTIONS).map(o => clean(o.label))
        item.optionsLeftOut = Math.max(0, el.options.length - MAX_OPTIONS)
      }
      if (role === 'checkbox' || role === 'radio') { const on = stateOf(el); if (on !== undefined) item.checked = on }
      if (role === 'option') { const on = stateOf(el); if (on !== undefined) item.selected = on }
    }
    const group = groupOf(el, item.role)
    if (group && group !== item.name) item.row = group
    if (isOff(el)) item.disabled = true
    if (el === focusNow) item.focused = true
    const box = shownBox(c)
    if (box) item.box = box
    elements.push(item)
  }
  for (const l of layersNow) floatLayers.add(l)
  window.__acbLayers = new WeakSet(floatLayers)

  // ── What each listed element was (agent-browser.md "What a press did"): its role, its name, and the words of the row or
  // container it sits in — checked again right before it is pressed, typed into or chosen, so a list that re-sorted or
  // re-used its rows (the same button now in another person's row), or a button whose words changed, is never acted on.
  const ROW = 'tr, li, [role=row], [role=listitem], [role=treeitem], [role=option]'
  const textCache = new Map()
  const textOf = el => {
    if (!textCache.has(el)) textCache.set(el, String(el.innerText || '').replace(/\\s+/g, ' ').trim())
    return textCache.get(el)
  }
  // The row it sits in, else the nearest of its next four ancestors with words beyond its own (what tells which one it is).
  const contextOf = el => {
    const row = el.parentElement ? el.parentElement.closest(ROW) : null
    if (row) return row
    const own = textOf(el)
    let p = el.parentElement
    for (let i = 0; p && i < 4 && p !== document.body && p !== document.documentElement; i++, p = p.parentElement) {
      const t = textOf(p)
      if (t && t !== own) return p
    }
    return null
  }
  // The context's words whole (never cut: a long row whose start stays the same after a re-sort must not pass), kept as a
  // short hash (FNV-1a, 32 bits); null when there is none.
  const hashOf = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
  // With a choice's group heading, which may stand further out than those words: what the operator was told is checked.
  const ctxKey = el => {
    const c = contextOf(el), group = groupOf(el, identityOf(el).role)
    if (!c && !group) return null
    return hashOf((c ? textOf(c) : '') + (group ? '\u0000' + group : ''))
  }
  // The field being typed into (set by the checks before typing; read again once the page settled).
  let typing = null
  const identityOf = el => {
    if (itemSet.has(el) && !listed.has(el)) return { role: 'item', name: ownWords(el) || clean(el.getAttribute('aria-label') || el.getAttribute('title') || '') }
    const role = roleOf(el)
    return { role, name: nameOf(el, role) }
  }
  const seen = new Map()
  // How many listed elements share a role and a name: one with no context words and a twin cannot be told apart from it.
  const twins = new Map()
  // Every shown element with the same name (whatever its role, and whether it can be used now): those are the ones the
  // operator needs a row's words for. An empty name is no name.
  const names = new Map()
  for (const e of elements) if (e.name) names.set(e.name, (names.get(e.name) || 0) + 1)
  for (let i = 0; i < chosen.length; i++) {
    const el = chosen[i].el, context = contextOf(el)
    const was = { role: elements[i].role, name: elements[i].name, ctx: ctxKey(el) }
    seen.set(el, was)
    // Names that repeat are told apart by the words around them, as ever; a group's heading those words lack goes before them.
    if ((names.get(elements[i].name) || 0) > 1 && context) {
      const words = clean(textOf(context)), group = elements[i].row
      const squash = v => v.replace(/\\s+/g, '')
      if (words && words !== elements[i].name) elements[i].row = group && !squash(words).includes(squash(group)) ? group + ' ' + words : words
    }
    was.bare = !context
    elements[i].ref = numberOf(el, was)
    refs[elements[i].ref] = el
    if (elements[i].disabled) continue
    const k = elements[i].role + '\u0000' + elements[i].name
    twins.set(k, (twins.get(k) || 0) + 1)
  }
  fresh()
  const sameAsSeen = el => {
    const was = seen.get(el)
    if (!was || !el.isConnected) return false
    if (was.bare && (twins.get(was.role + '\u0000' + was.name) || 0) > 1) return false
    fresh()
    const now = identityOf(el)
    return now.role === was.role && now.name === was.name && ctxKey(el) === was.ctx
  }
  // What changed in the page since this snapshot (a press by position on something that has no ref: its own words and its
  // row's are compared through what changed there). Bounded: past MAX_CHANGES, every press by position is refused as moved.
  const MAX_CHANGES = 20000
  if (window.__acbWatch) window.__acbWatch.disconnect()
  const changed = []
  const added = new WeakSet()
  let tooMany = false
  const note = list => {
    for (const m of list) {
      if (changed.length >= MAX_CHANGES) { tooMany = true; return }
      changed.push(m.type === 'characterData' ? m.target.parentNode : m.target)
      for (const n of m.addedNodes) if (n.nodeType === 1) added.add(n)
    }
  }
  const watch = new MutationObserver(note)
  watch.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['aria-label', 'aria-labelledby', 'title', 'alt', 'role', 'disabled', 'href', 'type', 'value', 'contenteditable', 'onclick'] })
  window.__acbWatch = watch
  const changedNear = el => {
    note(watch.takeRecords())
    if (tooMany) return true
    for (let p = el; p; p = p.parentElement) if (added.has(p)) return true
    const scope = contextOf(el) || el
    return changed.some(n => n && (scope === n || scope.contains(n)))
  }
  // The element a press's click reached, judged when the click comes (before the page's own handlers on the target run):
  // a trusted click, the isolated world's capturing listener on the window, set once per document. A page's own capturing
  // listener on the window added before it runs first and may stop the click there: then nothing is told and the result
  // says the click is unknown (click-unknown), never that nothing was pressed.
  if (!window.__acbClick) {
    window.__acbClick = { told: null, armed: false, judge: null }
    window.addEventListener('click', e => {
      const c = window.__acbClick
      if (!e.isTrusted || !c.armed) return
      c.armed = false
      try { c.told = c.judge ? c.judge(e.composedPath()[0] || e.target) : null } catch { c.told = null }
    }, true)
  }

  // ── The hit-test of a press by position and of typing without a ref (browseAimScript; agent-browser.md "Pressing by
  // position"): the same rules as this list, against the layout this snapshot — and the screen image made right after
  // it — showed. Kept in the isolated world (the page's script cannot see or replace it).
  const shownAt = { sx: window.scrollX, sy: window.scrollY, vw, vh, roots: overlayRoots.slice(), layers: floatLayers,
    boxes: new Map(chosen.filter(c => inViewport(c.el)).map(c => [c.el, c.el.getBoundingClientRect()])) }
  const near = (a, b) => Math.abs(a - b) <= 2
  // The page moved since: scrolled, resized, an overlay opened or closed, or an element shown on the screen moved or went.
  const moved = () => {
    if (window.scrollX !== shownAt.sx || window.scrollY !== shownAt.sy || window.innerWidth !== shownAt.vw || window.innerHeight !== shownAt.vh) return true
    for (const [el, r] of shownAt.boxes) {
      if (!el.isConnected) return true
      const n = el.getBoundingClientRect()
      if (!near(n.left, r.left) || !near(n.top, r.top) || !near(n.width, r.width) || !near(n.height, r.height)) return true
    }
    const roots = Array.from(document.querySelectorAll(OVERLAY)).filter(overlayRoot)
    return roots.length !== shownAt.roots.length || roots.some(r => !shownAt.roots.includes(r))
  }
  const FRAME = 'iframe, frame, object, embed'
  const fileField = el => el.matches('input') && (el.getAttribute('type') || '').toLowerCase() === 'file'
  const no = why => ({ ok: false, why })
  const aimAt = (x, y) => {
    if (!(x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight)) return no('outside')
    // Something on the screen moved: a press still goes on when what is at the point is a listed element that was there
    // in the snapshot (its box then held the point) and is still what it was; anything else is refused below.
    const layoutMoved = moved()
    // The page now, not the snapshot's cached ancestry: an element that became a floating layer since must be seen as one
    // (Codex review).
    layerCache.clear()
    overlayCache.clear()
    const top = document.elementFromPoint(x, y)
    if (!top || top === document.documentElement || top === document.body) return no(layoutMoved ? 'moved' : 'nothing')
    // A floating layer the screen image did not show (appeared since): the point may be on something else now.
    const layer = layerOf(top)
    if (layer && !shownAt.layers.has(layer)) return no('moved')
    if (top.closest(FRAME)) return no('frame')
    if (fileField(top) || top.closest('input[type=file i]')) return no('file')
    const label = top.closest('label')
    if (label && label.control && fileField(label.control)) return no('file')
    let target = null
    for (let p = top; p && !target; p = p.parentElement) if (listed.has(p) || itemSet.has(p)) target = p
    if (!target) target = top.closest(sel) || top
    if (fileField(target)) return no('file')
    if (target.matches(':disabled')) return no('disabled')
    if (seen.has(target)) {
      // A listed element: still what the snapshot showed (its role, its name, its row's words) — 保存 that became 削除 is
      // refused —, and when the page moved, it held this point in the snapshot too.
      if (!sameAsSeen(target)) return no('moved')
      if (layoutMoved) {
        const r = shownAt.boxes.get(target)
        if (!r || x < r.left || x >= r.right || y < r.top || y >= r.bottom) return no('moved')
      }
    } else if (layoutMoved || changedNear(target)) {
      // Not listed: nothing to compare its words with but what changed — anything added, or changed in it or in its row,
      // since the snapshot.
      return no('moved')
    }
    const role = listed.has(target) || target.matches(sel) ? roleOf(target) : 'item'
    arm()
    return { ok: true, role, logLabel: role === 'item' ? controlLabel(target) : logLabelOf(target, role) }
  }
  const aimFocus = () => {
    const a = document.activeElement
    if (!a || a === document.body || a === document.documentElement) return no('nothing')
    if (a.matches(FRAME)) return no('frame')
    if (fileField(a)) return no('file')
    const role = roleOf(a)
    if (role === 'password') return no('password')
    if (role !== 'textbox' || a.disabled || a.readOnly) return no('not-editable')
    typing = a
    return { ok: true, role, logLabel: logLabelOf(a, role) }
  }
  // A key goes to what the snapshot showed as having the focus, still what it was — never to what the page moved the focus to
  // since (a button that sends), nor where it would open something of this computer's or cannot be seen into.
  const aimKey = key => {
    const a = focusedOf()
    if (a !== focusNow) return no('moved')
    if (key === 'Enter') arm()
    if (!a) return { ok: true, role: 'other', logLabel: '' }
    if (a.matches(FRAME)) return no('frame')
    if (fileField(a)) return no('file')
    const role = roleOf(a)
    if (role === 'password') return no('password')
    if (role === 'select') return no('use-select')
    if (a.matches('input[type=color i]')) return no('not-editable')
    if (seen.has(a) ? !sameAsSeen(a) : changedNear(a)) return no('moved')
    return { ok: true, role, logLabel: logLabelOf(a, role) }
  }
  // ── A press by ref (browsePointScript): the element is still what the snapshot showed, and at the point pressed the
  // element on top is it (or inside it, or its label) — not a banner over it, not another listed element inside it. Its
  // centre first, then the middle of its first line of words (a tree's parent folder holds its children's rows).
  const parentOf = n => n.parentElement || (n.getRootNode && n.getRootNode() !== document && n.getRootNode().host) || null
  const deepAt = (x, y) => {
    let t = document.elementFromPoint(x, y)
    for (let i = 0; t && t.shadowRoot && i < 10; i++) { const inner = t.shadowRoot.elementFromPoint(x, y); if (!inner || inner === t) break; t = inner }
    return t
  }
  const takesPress = (el, x, y) => {
    const t = deepAt(x, y)
    if (!t) return false
    for (let p = t; p; p = parentOf(p)) {
      if (p === el) return true
      if (seen.has(p)) return false
    }
    const labels = el.labels ? Array.from(el.labels) : []
    for (let p = t; p; p = parentOf(p)) if (labels.includes(p)) return true
    return false
  }
  const pointsOf = el => {
    const r = el.getBoundingClientRect()
    const out = [[r.left + r.width / 2, r.top + r.height / 2]]
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(), i = 0; n && i < 50; n = walker.nextNode(), i++) {
      if (!n.nodeValue.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      const q = range.getClientRects()[0]
      if (q && q.width > 0 && q.height > 0) { out.push([q.left + Math.min(q.width, 40) / 2, q.top + q.height / 2]); break }
    }
    return out.filter(([x, y]) => x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight)
  }
  const pressRef = ref => {
    const el = refs[ref]
    if (!el || !sameAsSeen(el)) return no('moved')
    if (fileField(el)) return no('file')
    if (el.matches(':disabled')) return no('disabled')
    for (const [x, y] of pointsOf(el)) if (takesPress(el, x, y)) { arm(); return { ok: true, x, y } }
    return no('covered')
  }
  // What a press's click reached: the listed element it sits in (its role and name, and whether its row's words are still
  // the snapshot's: a row re-used between the check and the press), else the control, else the element's own words.
  const judgeClick = t => {
    for (let p = t; p && p !== document.body && p !== document.documentElement; p = parentOf(p)) {
      if (seen.has(p)) { fresh(); return { el: identityOf(p), row: ctxKey(p) === seen.get(p).ctx ? 'same' : 'changed' } }
      if (p.matches && p.matches(sel)) return { el: identityOf(p) }
    }
    return { el: { role: 'other', name: ownWords(t.nodeType === 1 ? t : t.parentElement || document.body) } }
  }
  const arm = () => { window.__acbClick.told = null; window.__acbClick.judge = judgeClick; window.__acbClick.armed = true }
  const clicked = () => window.__acbClick.told || { none: true }
  // The field typed into (by ref: its element after the check; without one: the focused text field the hit-test passed),
  // read again once the page settled. Never a password field's value.
  const typingRef = ref => { const el = refs[ref]; if (!el || !sameAsSeen(el)) return false; typing = el; return true }
  const typedValue = () => {
    const el = typing
    if (!el || !el.isConnected || roleOf(el) === 'password') return null
    return { value: String(el.isContentEditable ? el.innerText : el.value) }
  }
  // What fields of this snapshot hold now, whatever became of their rows since: null for one that is gone, never a password's.
  const fieldsNow = list => list.map(ref => {
    const el = refs[ref]
    if (!el || !el.isConnected || roleOf(el) === 'password') return null
    if (el.tagName.toLowerCase() === 'select') return el.selectedOptions.length === 1 ? String(el.selectedOptions[0].label).replace(/\\s+/g, ' ').trim() : ''
    return String(el.isContentEditable ? el.innerText : el.value)
  })
  // A listed tick box, radio or option's state now (after a press): its role and state, null when gone or the page does not say.
  const stateNow = ref => {
    const el = refs[ref]
    if (!el || !el.isConnected) return null
    const role = roleOf(el)
    if (role !== 'checkbox' && role !== 'radio' && role !== 'option') return null
    const on = stateOf(el)
    return on === undefined ? null : { role, on }
  }
  // A date field (date, month, time, datetime-local) takes no typing, only a value in its own form: which kind the field
  // being typed into is (null: not one), and the value put in as a person's choice is (the native setter, then input and
  // change, so a page that keeps its own copy of the value hears it).
  const DATE_KINDS = ['date', 'month', 'time', 'datetime-local']
  const dateKind = () => {
    const el = typing
    // A field the page made unchangeable (read-only, disabled) is never set: as typing would not change it (Codex review).
    if (!el || !el.isConnected || el.tagName.toLowerCase() !== 'input' || el.readOnly || el.disabled) return null
    const t = (el.getAttribute('type') || '').toLowerCase()
    return DATE_KINDS.includes(t) && el.type === t ? t : null
  }
  const putDate = value => {
    const el = typing
    if (!dateKind()) return false
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  }
  // ── The page's words in order, white space left out, one width and case (what a reader takes as the same words): where
  // words are (a scroll to them), and which part of a cut text the screen is at.
  const letter = c => { const n = c.normalize('NFKC').toLowerCase(); return n.length === c.length ? n : c }
  const letters = s => Array.from(s.replace(/\\s+/g, ''), letter).join('')
  const wordsNow = () => {
    const shownParents = new Map()
    const shownParent = p => {
      if (!shownParents.has(p)) shownParents.set(p, !p.closest('script, style, noscript, template, textarea, select, title') && visible(p))
      return shownParents.get(p)
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const parts = [], nodes = [], starts = []
    let length = 0
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = letters(n.nodeValue)
      if (!t || !n.parentElement || !shownParent(n.parentElement)) continue
      nodes.push(n); starts.push(length); parts.push(t); length += t.length
    }
    return { text: parts.join(''), nodes, starts }
  }
  // Where in a text its Nth letter is (white space not counted), and how many letters come before a place in it.
  const offsetOf = (s, letters) => { let i = 0; for (; i < s.length; i++) if (!/\\s/.test(s[i]) && letters-- <= 0) break; return i }
  // The last of the nodes that starts at or before a place.
  const nodeAt = (w, at) => { let lo = 0, hi = w.nodes.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (w.starts[mid] <= at) lo = mid; else hi = mid - 1 } return lo }
  // ── Scrolling: what scrolls at an element, a point or the middle of the screen — the nearest that can still go that way,
  // then the page itself, then the largest on the screen.
  const pageBox = document.scrollingElement || document.documentElement
  const room = (el, down) => (down ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop)
  const scrolls = el => el === pageBox || (el.scrollHeight > el.clientHeight + 4 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY))
  const goes = (el, down) => scrolls(el) && room(el, down) > 2
  const fromHere = (el, down) => { for (let p = el; p; p = parentOf(p)) if (p !== document.body && goes(p, down)) return p; return null }
  let lastScroll = null
  const scrollBy = (to, ref, x, y) => {
    const down = to === 'down'
    let box
    if (ref !== null) {
      const el = refs[ref]
      if (!el || !el.isConnected) return no('moved')
      box = fromHere(el, down)
    } else if (x !== null) box = fromHere(deepAt(x, y), down)
    else {
      box = fromHere(deepAt(window.innerWidth / 2, window.innerHeight / 2), down) || (goes(pageBox, down) ? pageBox : null)
      if (!box) {
        let most = 0
        for (const el of bounded(document.body.getElementsByTagName('*'))) {
          const b = goes(el, down) && visible(el) && boxOf(el)
          if (b && b[2] * b[3] > most) { most = b[2] * b[3]; box = el }
        }
      }
    }
    lastScroll = box ? { box, down } : { box: null }
    if (box) box.scrollBy({ top: (down ? 0.85 : -0.85) * box.clientHeight, behavior: 'instant' })
    return { ok: true }
  }
  // To the next place of the words after the one last gone to (the first again after the last one).
  const scrollToWords = said => {
    const want = letters(said)
    const w = wordsNow()
    const places = []
    for (let i = w.text.indexOf(want); want && i >= 0 && places.length < 1000; i = w.text.indexOf(want, i + want.length)) places.push(i)
    if (places.length === 0) return no('no-such-text')
    const was = window.__acbFound
    let k = was && was.want === want ? places.findIndex(i => i > was.at) : 0
    if (k < 0) k = 0
    window.__acbFound = { want, at: places[k] }
    // To the very words: their element may be far taller than the screen (a whole text in one).
    const i = nodeAt(w, places[k]), node = w.nodes[i]
    node.parentElement.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' })
    const range = document.createRange()
    range.setStart(node, Math.min(offsetOf(node.nodeValue, places[k] - w.starts[i]), node.nodeValue.length - 1))
    range.setEnd(node, range.startOffset + 1)
    for (let p = node.parentElement; p; p = p === pageBox ? null : parentOf(p) || pageBox) {
      if (p === document.body || !scrolls(p)) continue
      const top = p === pageBox ? 0 : p.getBoundingClientRect().top
      p.scrollBy({ top: range.getBoundingClientRect().top - top - p.clientHeight / 2, behavior: 'instant' })
    }
    lastScroll = { words: true, at: k + 1, of: places.length }
    return { ok: true }
  }
  const scrolled = () => {
    if (!lastScroll) return null
    if (lastScroll.words) return { result: 'moved', at: lastScroll.at, of: lastScroll.of }
    return { result: !lastScroll.box ? 'already-at-end' : room(lastScroll.box, lastScroll.down) > 2 ? 'moved' : 'moved-to-end' }
  }
  const hasWords = said => { const want = letters(said); return want !== '' && letters(document.body ? document.body.innerText || '' : '').includes(want) }
  window.__acbAim = { scrollBy, scrollToWords, scrolled, hasWords, at: aimAt, key: aimKey, focus: aimFocus, same: ref => !!refs[ref] && sameAsSeen(refs[ref]), press: pressRef, clicked, typing: typingRef, typedValue, fieldsNow, stateNow, dateKind, putDate }
  const text = document.body ? String(document.body.innerText || '') : ''
  // A text too long to give whole: the part around the middle of the screen (what a scroll moves), a third of it before.
  const cutFrom = (() => {
    if (text.length <= MAX_TEXT) return 0
    const w = wordsNow()
    const order = new Map(w.nodes.map((n, i) => [n, i]))
    for (const [fx, fy] of [[0.5, 0.5], [0.5, 0.35], [0.5, 0.65], [0.7, 0.5], [0.3, 0.5]]) {
      const caret = document.caretRangeFromPoint ? document.caretRangeFromPoint(vw * fx, vh * fy) : null
      const i = caret ? order.get(caret.startContainer) : undefined
      if (i === undefined) continue
      // The page's text also holds what the words leave out (a select's options, a text area's): the same words, the same
      // time they come, are the place in it.
      const here = w.starts[i] + letters(caret.startContainer.nodeValue.slice(0, caret.startOffset)).length
      const words = w.text.slice(here, here + 40), whole = letters(text)
      let nth = 0, place = -1
      for (let k = w.text.indexOf(words); k >= 0 && k < here; k = w.text.indexOf(words, k + 1)) nth++
      for (let k = whole.indexOf(words); words && k >= 0; k = whole.indexOf(words, k + 1)) { place = k; if (nth-- === 0) break }
      const at = offsetOf(text, place < 0 ? here : place)
      return Math.max(0, Math.min(at - Math.floor(MAX_TEXT / 3), text.length - MAX_TEXT))
    }
    return 0
  })()
  // The page's frames with room for a word: nothing in them is in the text or among the elements. Only how many: where one leads is never told.
  const framesUnread = Array.from(document.querySelectorAll('iframe, frame')).filter(el => { const r = el.getBoundingClientRect(); return r.width >= 40 && r.height >= 16 && visible(el) }).length
  // A sign-in page: any password field at all — uncapped, hidden or not, in an open shadow root or a same-origin frame (the
  // operator is stopped before the screen is taken: browserPageAsksSignIn). Bounded walk; a frame that cannot be read is skipped.
  // A one-time-code field (a sign-in's second step): marked as one, or a short numeric field named or labelled as a code.
  const OTP_WORD = ${BROWSER_ONE_TIME_CODE_WORDS}
  const oneTimeCode = root => {
    for (const el of root.querySelectorAll('input')) {
      // Visible only (a sign-in dialog kept hidden in every page is not a sign-in page).
      if (el.getClientRects().length === 0) continue
      if (/(^|\\s)one-time-code(\\s|$)/i.test(el.getAttribute('autocomplete') || '')) return true
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (!['text', 'tel', 'number'].includes(type)) continue
      const max = Number(el.getAttribute('maxlength') || '0')
      const digits = /\\d|0-9/.test(el.getAttribute('pattern') || '')
      const numeric = (el.getAttribute('inputmode') || '').toLowerCase() === 'numeric' || type === 'number' || type === 'tel' || (digits && max >= 4 && max <= 8)
      // Its name, label and placeholder only (never a generated id).
      const words = [el.getAttribute('name'), el.getAttribute('aria-label'), el.getAttribute('placeholder'), ...(el.labels ? Array.from(el.labels, l => l.textContent) : [])].filter(Boolean).join(' ')
      if (numeric && OTP_WORD.test(words)) return true
    }
    return false
  }
  const signIn = (() => {
    const seen = new Set()
    const roots = [document]
    let looked = 0
    while (roots.length > 0 && looked < 50000) {
      const root = roots.pop()
      if (!root || seen.has(root)) continue
      seen.add(root)
      try { if (root.querySelector('input[type=password i]') || oneTimeCode(root)) return true } catch (e) { /* a root that cannot be read */ }
      let all = []
      try { all = root.querySelectorAll('*') } catch (e) { all = [] }
      for (const el of all) {
        if (++looked >= 50000) break
        if (el.shadowRoot) roots.push(el.shadowRoot)
        const tag = el.tagName.toLowerCase()
        if (tag === 'iframe' || tag === 'frame') { try { if (el.contentDocument) roots.push(el.contentDocument) } catch (e) { /* another origin */ } }
      }
    }
    return false
  })()
  return JSON.stringify({ address: location.href, title: document.title, text: text.slice(cutFrom, cutFrom + MAX_TEXT), truncated: text.length > MAX_TEXT, textBefore: cutFrom, textAfter: Math.max(0, text.length - cutFrom - MAX_TEXT), elements, omitted: pool.length - chosen.length, viewport: [vw, vh], signIn, framesUnread })
})()`

/** The snapshot, with no number below `next`: what the documents before this one gave, their elements keep for good. */
export const browserSnapshotFrom = (next: number): string => `window.__acbNumbers = window.__acbNumbers || { next: 0, of: new WeakMap() };
window.__acbNumbers.next = Math.max(window.__acbNumbers.next, ${JSON.stringify(next)});
${BROWSER_SNAPSHOT_SCRIPT}`

/**
 * The hit-test of a press by position (a point of the viewport, CSS pixels) or of typing without a ref (the focused
 * element), run in the isolated world against the last snapshot (`window.__acbAim`, made by `BROWSER_SNAPSHOT_SCRIPT`);
 * answers `{ ok, role, logLabel }` or `{ ok: false, why }` as JSON. Null for an action that is neither.
 */
export function browseAimScript(action: { do: string; x?: number; y?: number; ref?: number; key?: string }): string | null {
  let call: string
  if (action.do === 'click' && action.ref === undefined && Number.isFinite(action.x) && Number.isFinite(action.y)) call = `a.at(${JSON.stringify(action.x)}, ${JSON.stringify(action.y)})`
  else if (action.do === 'type' && action.ref === undefined) call = 'a.focus()'
  else if (action.do === 'key') call = `a.key(${JSON.stringify(action.key)})`
  else return null
  return `(() => {
  const a = window.__acbAim
  if (!a) return JSON.stringify({ ok: false, why: 'nothing' })
  try { return JSON.stringify(${call}) } catch { return JSON.stringify({ ok: false, why: 'nothing' }) }
})()`
}

const element = (ref: number) => `(window.__acbBrowse || [])[${JSON.stringify(ref)}]`
/** The check before acting on a ref (agent-browser.md "What a press did"): the element is still what the snapshot showed. */
const stillSeen = (ref: number) => `const a = window.__acbAim
  if (!a || !a.same(${JSON.stringify(ref)})) return 'moved'`

/**
 * A press by ref, checked right before it: the element still what the snapshot showed (its role, its name, its row's
 * words), scrolled into view, and after two frames (the press lands on what is drawn) the point where the element itself
 * takes the press — `{ ok, x, y }` (viewport CSS pixels) as JSON, else `{ ok: false, why: 'moved' | 'covered' }`.
 */
export function browsePointScript(ref: number): string {
  return `(async () => {
  const el = ${element(ref)}
  const a = window.__acbAim
  if (!el || !a || !a.same(${JSON.stringify(ref)})) return JSON.stringify({ ok: false, why: 'moved' })
  el.scrollIntoView({ block: 'center', inline: 'center' })
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return JSON.stringify(a.press(${JSON.stringify(ref)}))
})()`
}

/**
 * Focuses a text field and selects what is in it (what is typed next replaces it): true; `'moved'` when the element is not
 * what the snapshot showed (nothing focused); `'not-editable'`, `'password'`… when it
 * is no text field once focused; null when it could not be focused.
 */
export function browseFocusScript(ref: number): string {
  return `(() => {
  const el = ${element(ref)}
  ${stillSeen(ref)}
  if (el.matches(':disabled')) return 'disabled'
  if (!a.typing(${JSON.stringify(ref)})) return 'moved'
  el.scrollIntoView({ block: 'center', inline: 'center' })
  el.focus()
  if (typeof el.select === 'function') el.select()
  else if (el.isContentEditable) { const range = document.createRange(); range.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(range) }
  if (document.activeElement !== el) return false
  // Still a text field now that it has the focus: only then is it typed into.
  const now = a.focus()
  return now.ok ? true : now.why
})()`
}

/**
 * Chooses the option with exactly this text in a select, as a person would (input and change events): true; `'moved'`
 * when the select is not what the snapshot showed; `'no-such-option'` when none has it; `'several-options'` when options
 * with different values share it (never the first one silently); null otherwise.
 */
export function browseSelectScript(ref: number, option: string): string {
  return `(() => {
  const el = ${element(ref)}
  ${stillSeen(ref)}
  if (el.tagName.toLowerCase() !== 'select') return null
  if (el.matches(':disabled')) return 'disabled'
  const want = ${JSON.stringify(option)}
  const found = Array.from(el.options).filter(o => String(o.label).replace(/\\s+/g, ' ').trim() === want)
  if (found.length === 0) return 'no-such-option'
  if (found.some(o => o.value !== found[0].value)) return 'several-options'
  el.value = found[0].value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return true
})()`
}

/**
 * A write run's file field, checked right before the person's file goes in (design 「ブラウザの添付」 12-23): still what the
 * snapshot showed, a file field that is not disabled, with a name — `{ ok, field, index, count }` as JSON (`index` among the
 * document's file fields, `count` of them: how the window finds the same element through DevTools), else
 * `{ ok: false, why: 'moved' | 'not-file' }`.
 */
export function browseFileFieldScript(ref: number): string {
  return `(() => {
  const el = ${element(ref)}
  const a = window.__acbAim
  if (!el || !a || !a.same(${JSON.stringify(ref)})) return JSON.stringify({ ok: false, why: 'moved' })
  if (!(el instanceof HTMLInputElement) || el.type !== 'file' || el.disabled || !el.getAttribute('name')) return JSON.stringify({ ok: false, why: 'not-file' })
  const all = Array.from(document.querySelectorAll('input[type=file i]'))
  return JSON.stringify({ ok: true, field: el.getAttribute('name'), index: all.indexOf(el), count: all.length })
})()`
}

/** Whether the file field `ref` now holds exactly one file of this name and size (the stand-in went where it was meant to). */
export function browseFileHeldScript(ref: number, name: string, size: number): string {
  return `(() => {
  const el = ${element(ref)}
  if (!el || !(el instanceof HTMLInputElement) || !el.files) return false
  return el.files.length === 1 && el.files[0].name === ${JSON.stringify(name)} && el.files[0].size === ${JSON.stringify(size)}
})()`
}

/**
 * Readings of the page made ready before one is needed (browser-window-pages.ts `whileHeld`): each is waited for with `on`, and
 * read the moment its name is called on the document, once. Kept with main's own globals, so the page sees neither the
 * readings, nor that anything listens, nor what was read. Made ready anew, or `over`: whatever still waits is let go of.
 */
export const BROWSER_HELD_READS_SCRIPT = `(() => {
  if (window.__acbHeld) window.__acbHeld.over()
  const waits = new Map()
  window.__acbHeld = {
    reads: [],
    on: (name, i) => new Promise(resolve => {
      const hear = () => { waits.delete(name); let read = null; try { read = window.__acbHeld.reads[i]() } catch { /* not read */ } resolve(read) }
      waits.set(name, () => { document.removeEventListener(name, hear, true); resolve(null) })
      document.addEventListener(name, hear, { once: true, capture: true })
    }),
    over: () => { for (const go of waits.values()) go(); waits.clear() },
  }
})()`
export const browserHeldReadScript = (code: string): string => `(() => { window.__acbHeld.reads.push(() => (${code})) })()`
export const browserHeldWaitScript = (name: string, read: number): string => `window.__acbHeld.on(${JSON.stringify(name)}, ${read})`
export const BROWSER_HELD_READS_OVER_SCRIPT = '(() => { if (window.__acbHeld) window.__acbHeld.over() })()'
/** Run by the page itself, which may keep it, delay it or do it over: nothing it answers is ever used. */
export const browserHeldCallScript = (name: string): string => `(() => { document.dispatchEvent(new Event(${JSON.stringify(name)})) })()`

/** What a press's click reached (`{ el: { role, name } }` or `{ none: true }` as JSON); null when the page went away. */
export const BROWSE_CLICKED_SCRIPT = `(() => {
  const a = window.__acbAim
  return a ? JSON.stringify(a.clicked()) : null
})()`

/** The kind of date field being typed into (`"date"` … as JSON), or null when it is not one. */
export const BROWSE_DATE_KIND_SCRIPT = `(() => {
  const a = window.__acbAim
  const k = a && a.dateKind ? a.dateKind() : null
  return k ? JSON.stringify(k) : null
})()`

/** Puts a date field's value (in its own form, from `dateFieldValue`): true when it went in. */
export function browsePutDateScript(value: string): string {
  return `(() => {
  const a = window.__acbAim
  return !!(a && a.putDate && a.putDate(${JSON.stringify(value)}))
})()`
}

/** A pressed tick box, radio or option's state now (`{ role, on }` as JSON), or null (gone, not one, the page does not say). */
export function browseStateScript(ref: number): string {
  return `(() => {
  const a = window.__acbAim
  const s = a && a.stateNow ? a.stateNow(${JSON.stringify(ref)}) : null
  return s ? JSON.stringify(s) : null
})()`
}

/**
 * One screenful down or up, or to the next place of some words, in the isolated world (`BROWSER_SNAPSHOT_SCRIPT`'s
 * `scrollBy` / `scrollToWords`): `{ ok }` or `{ ok: false, why }` as JSON, after two frames (what a scroll starts has begun).
 */
export function browseScrollScript(action: { to: 'down' | 'up'; ref?: number; x?: number; y?: number } | { text: string }): string {
  const arg = (v: unknown) => JSON.stringify(v ?? null)
  const call = 'text' in action ? `a.scrollToWords(${arg(action.text)})` : `a.scrollBy(${arg(action.to)}, ${arg(action.ref)}, ${arg(action.x)}, ${arg(action.y)})`
  return `(async () => {
  const a = window.__acbAim
  if (!a) return null
  const done = ${call}
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return JSON.stringify(done)
})()`
}

/** How far the last scroll went, asked once the page settled (more may have loaded): `readBrowserScrolled` reads it. */
export const BROWSE_SCROLLED_SCRIPT = `(() => {
  const a = window.__acbAim
  return a ? JSON.stringify(a.scrolled()) : null
})()`

/** Whether these words are on the page now (white space, width and case aside). */
export const browseHasWordsScript = (text: string): string => `(() => {
  const a = window.__acbAim
  return !!a && a.hasWords(${JSON.stringify(text)})
})()`

/** The value of the field just typed into (`{ value }` as JSON); null when it is gone (or a password field: never read). */
export const BROWSE_TYPED_VALUE_SCRIPT = `(() => {
  const a = window.__acbAim
  const v = a ? a.typedValue() : null
  return v ? JSON.stringify(v) : null
})()`

/** What these fields of the last snapshot hold now (a list as JSON: `readBrowserFieldsNow`); null when the page is another one. */
export const browseFieldsNowScript = (refs: readonly number[]): string => `(() => {
  const a = window.__acbAim
  return a ? JSON.stringify(a.fieldsNow(${JSON.stringify(refs)})) : null
})()`

/** The text of the box a page's print becomes (`BROWSER_AI_PAGE_SCRIPT`): the shell's sign, never shown. */
export const BROWSER_PRINT_SIGN = 'acb:print'
/**
 * In the page's own world, before its scripts: printing asks the shell with a box of its own (`BROWSER_PRINT_SIGN`), never
 * the computer's print panel, which comes over the person's work and takes their keyboard. A window the page opens is made
 * so at once (its own gate comes a moment later). The page sees a print that was called off.
 * `WebTransport` is not there, as in a browser without it: the page goes by its requests, the ones the gate is asked about.
 */
export const BROWSER_AI_PAGE_SCRIPT = `(() => {
  const quiet = w => {
    const box = w.alert.bind(w), exec = w.Document.prototype.execCommand, open = w.open
    const print = () => {
      w.dispatchEvent(new w.Event('beforeprint'))
      box(${JSON.stringify(BROWSER_PRINT_SIGN)})
      w.dispatchEvent(new w.Event('afterprint'))
    }
    w.print = print
    delete w.WebTransport
    w.Document.prototype.execCommand = function (command, ...rest) {
      if (String(command).toLowerCase() !== 'print') return exec.call(this, command, ...rest)
      print()
      return true
    }
    w.open = function (...args) {
      const made = open.apply(this === undefined ? w : this, args)
      try { if (made && made !== w) quiet(made) } catch (e) { /* another site's */ }
      return made
    }
  }
  quiet(window)
})()`

/**
 * What the page calls each named field of its forms, for the person's card alone (never the operator or a log): JSON of
 * `[name, heading, secret]`, no value read. A field's own aria-label or label, else the cell or term it stands beside (a form
 * laid out as a table), else its placeholder or title; a tick box or radio by its group's heading, never by a choice's words.
 */
export const BROWSER_FIELD_HEADINGS_SCRIPT = `(() => {
  const clean = s => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim()
  const words = el => {
    if (!el) return ''
    const c = el.cloneNode(true)
    c.querySelectorAll('input, select, textarea, button, option, datalist, script, style').forEach(n => n.remove())
    return clean(c.textContent)
  }
  const named = el => clean(el.getAttribute('aria-label')) || clean((el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map(id => words(document.getElementById(id))).join(' '))
  const beside = el => {
    const dd = el.closest('dd')
    if (dd) { let t = dd.previousElementSibling; while (t && t.tagName === 'DD') t = t.previousElementSibling; return t && t.tagName === 'DT' ? words(t) : '' }
    const cell = el.closest('td')
    let t = cell ? cell.previousElementSibling : null
    while (t && t.tagName !== 'TH') t = t.previousElementSibling
    return words(t)
  }
  const out = []
  for (const el of Array.from(document.querySelectorAll('input, select, textarea')).slice(0, 500)) {
    const type = (el.getAttribute('type') || '').toLowerCase()
    const name = el.getAttribute('name') || el.id
    if (!name || ['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue
    const choice = type === 'radio' || type === 'checkbox'
    const group = choice ? el.closest('[role=radiogroup], [role=group], fieldset') : null
    const heading = choice
      ? (group && (named(group) || words(group.querySelector('legend')))) || beside(el)
      : named(el) || (el.labels && words(el.labels[0])) || beside(el) || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title'))
    if (heading || type === 'password') out.push([name, heading || '', type === 'password'])
  }
  return JSON.stringify(out)
})()`
